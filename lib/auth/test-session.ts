import { hmacSign, hmacVerify } from "@/lib/crypto";

export function signTestSession(email: string, secret: string, ttlSeconds = 60 * 60 * 12) {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payload = `${email.toLowerCase()}|${exp}`;
  return `${payload}|${hmacSign(secret, payload)}`;
}

export function readTestSession(raw: string | undefined, secret: string) {
  if (!raw) return null;
  const parts = raw.split("|");
  if (parts.length !== 3) return null;
  const [email, expRaw, signature] = parts;
  if (!hmacVerify(secret, `${email}|${expRaw}`, signature)) return null;
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp * 1000 < Date.now()) return null;
  return {
    id: `test:${email}`,
    email,
    name: email.split("@")[0] ?? email,
  };
}
