/**
 * SMS segment estimator aligned with Twilio Programmable Messaging:
 * GSM-7 160/153, UCS-2 70/67.
 * Canadian long-code uses these standard limits. The 152/66 toll-free
 * exception does not apply to +19025550101.
 */

const GSM7_BASIC = new Set(
  [
    "@",
    "£",
    "$",
    "¥",
    "è",
    "é",
    "ù",
    "ì",
    "ò",
    "Ç",
    "\n",
    "Ø",
    "ø",
    "\r",
    "Å",
    "å",
    "Δ",
    "_",
    "Φ",
    "Γ",
    "Λ",
    "Ω",
    "Π",
    "Ψ",
    "Σ",
    "Θ",
    "Ξ",
    "Æ",
    "æ",
    "ß",
    "É",
    " ",
    "!",
    '"',
    "#",
    "¤",
    "%",
    "&",
    "'",
    "(",
    ")",
    "*",
    "+",
    ",",
    "-",
    ".",
    "/",
    "0",
    "1",
    "2",
    "3",
    "4",
    "5",
    "6",
    "7",
    "8",
    "9",
    ":",
    ";",
    "<",
    "=",
    ">",
    "?",
    "¡",
    "A",
    "B",
    "C",
    "D",
    "E",
    "F",
    "G",
    "H",
    "I",
    "J",
    "K",
    "L",
    "M",
    "N",
    "O",
    "P",
    "Q",
    "R",
    "S",
    "T",
    "U",
    "V",
    "W",
    "X",
    "Y",
    "Z",
    "Ä",
    "Ö",
    "Ñ",
    "Ü",
    "§",
    "¿",
    "a",
    "b",
    "c",
    "d",
    "e",
    "f",
    "g",
    "h",
    "i",
    "j",
    "k",
    "l",
    "m",
    "n",
    "o",
    "p",
    "q",
    "r",
    "s",
    "t",
    "u",
    "v",
    "w",
    "x",
    "y",
    "z",
    "ä",
    "ö",
    "ñ",
    "ü",
    "à",
  ].join(""),
);

const GSM7_EXTENDED = new Set(["^", "{", "}", "\\", "[", "~", "]", "|", "€"]);

const SMART_ENCODE_MAP: Record<string, string> = {
  "\u2018": "'",
  "\u2019": "'",
  "\u201C": '"',
  "\u201D": '"',
  "\u2013": "-",
  "\u2014": "-",
  "\u2026": "...",
  "\u00A0": " ",
  "\u200B": "",
  "\u200C": "",
  "\u200D": "",
  "\uFEFF": "",
};

export type SmsEncoding = "GSM-7" | "UCS-2";

export type SegmentEstimate = {
  encoding: SmsEncoding;
  units: number;
  segments: number;
  remainingInSegment: number;
  smartEncoded: boolean;
  unicodeTriggered: boolean;
};

function gsmUnits(text: string): number | null {
  let units = 0;
  for (const char of text) {
    if (GSM7_BASIC.has(char)) {
      units += 1;
    } else if (GSM7_EXTENDED.has(char)) {
      units += 2;
    } else {
      return null;
    }
  }
  return units;
}

function segmentCount(units: number, singleLimit: number, multiLimit: number) {
  if (units === 0) return 1;
  if (units <= singleLimit) return 1;
  return Math.ceil(units / multiLimit);
}

export function applySmartEncode(text: string): { text: string; changed: boolean } {
  let changed = false;
  let out = "";
  for (const char of text) {
    if (char in SMART_ENCODE_MAP) {
      out += SMART_ENCODE_MAP[char];
      changed = true;
    } else {
      out += char;
    }
  }
  return { text: out, changed };
}

export function estimateSegments(raw: string, options?: { smartEncode?: boolean }): SegmentEstimate {
  const smart = options?.smartEncode !== false;
  const encoded = smart ? applySmartEncode(raw) : { text: raw, changed: false };
  const gsm = gsmUnits(encoded.text);
  if (gsm != null) {
    const segments = segmentCount(gsm, 160, 153);
    const limit = segments === 1 ? 160 : 153;
    return {
      encoding: "GSM-7",
      units: gsm,
      segments,
      remainingInSegment: segments * limit - gsm,
      smartEncoded: encoded.changed,
      unicodeTriggered: false,
    };
  }
  const units = [...encoded.text].length;
  const segments = segmentCount(units, 70, 67);
  const limit = segments === 1 ? 70 : 67;
  return {
    encoding: "UCS-2",
    units,
    segments,
    remainingInSegment: segments * limit - units,
    smartEncoded: encoded.changed,
    unicodeTriggered: true,
  };
}

export function segmentLabel(estimate: SegmentEstimate): string | null {
  if (estimate.segments <= 1 && !estimate.unicodeTriggered) return null;
  if (estimate.segments === 1 && estimate.unicodeTriggered) return "Unicode · 1 SMS";
  if (estimate.unicodeTriggered) return `Unicode · ${estimate.segments} SMS segments`;
  return `${estimate.segments} SMS segments`;
}
