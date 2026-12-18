#!/usr/bin/env python3
"""Render Business Phone Inbox PNG icons and multi-size favicon.ico from the
approved original Refined v2 vector geometry.

Pure-stdlib rasterizer (no Pillow): exact cubic Bezier polygon flattening,
rounded-square SDFs, and 3x supersampling. Run from repo root:
    python3 scripts/render-brand-icons.py
"""
import math
import struct
import zlib
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "public"

CRADLE_PATH = (
    "M 13 8 L 18.4 8 C 20.83 8 22.8 9.97 22.8 12.4 L 22.8 17.4 "
    "C 22.8 20.34 21.78 21.5 21.2 23.8 C 20.41 26.98 20.7 35.43 24.76 39.62 "
    "C 28.8 43.8 37.12 44.27 40.4 43.65 C 42.78 43.2 43.96 42.4 47 42.4 "
    "L 51.7 42.4 C 54.07 42.4 56 44.33 56 46.7 L 56 51 "
    "C 56 53.76 53.76 56 51 56 L 36.5 56 C 20.76 56 8 43.24 8 27.5 "
    "L 8 13 C 8 10.24 10.24 8 13 8 Z"
)

BUBBLE_PATH = (
    "M 39.4 8 L 44.6 8 C 50.9 8 56 13.1 56 19.4 L 56 21.2 "
    "C 56 27.5 50.9 32.6 44.6 32.6 L 37.2 32.6 C 34.1 32.6 32.2 33.6 30.35 35.12 "
    "C 29.35 35.94 28 35.24 28 33.95 L 28 19.4 C 28 13.1 33.1 8 39.4 8 Z"
)


def tokenize(path: str):
    tokens = []
    i = 0
    while i < len(path):
        ch = path[i]
        if ch in "MLHVCZmlhvcz":
            tokens.append(ch)
            i += 1
        elif ch in " \t\r\n,":
            i += 1
        else:
            j = i
            if path[j] in "+-":
                j += 1
            seen_dot = False
            while j < len(path) and (path[j].isdigit() or (path[j] == "." and not seen_dot)):
                seen_dot = seen_dot or path[j] == "."
                j += 1
            tokens.append(float(path[i:j]))
            i = j
    return tokens


def flatten(path: str):
    toks = tokenize(path)
    pts = []
    cmd = None
    cur = (0.0, 0.0)
    start = (0.0, 0.0)
    i = 0

    def num():
        nonlocal i
        v = toks[i]
        i += 1
        return v

    while i < len(toks):
        if isinstance(toks[i], str):
            cmd = toks[i]
            i += 1
            if cmd in "Zz":
                pts.append(start)
                cur = start
                continue
        rel = cmd.islower()
        c = cmd.upper()
        if c == "M":
            x, y = num(), num()
            cur = (cur[0] + x, cur[1] + y) if rel else (x, y)
            start = cur
            pts.append(cur)
            cmd = "l" if rel else "L"
        elif c == "L":
            x, y = num(), num()
            cur = (cur[0] + x, cur[1] + y) if rel else (x, y)
            pts.append(cur)
        elif c == "C":
            x1, y1, x2, y2, x3, y3 = num(), num(), num(), num(), num(), num()
            p0 = cur
            p1 = (cur[0] + x1, cur[1] + y1) if rel else (x1, y1)
            p2 = (cur[0] + x2, cur[1] + y2) if rel else (x2, y2)
            p3 = (cur[0] + x3, cur[1] + y3) if rel else (x3, y3)
            for k in range(1, 21):
                t = k / 20
                mt = 1 - t
                x = mt**3 * p0[0] + 3 * mt * mt * t * p1[0] + 3 * mt * t * t * p2[0] + t**3 * p3[0]
                y = mt**3 * p0[1] + 3 * mt * mt * t * p1[1] + 3 * mt * t * t * p2[1] + t**3 * p3[1]
                pts.append((x, y))
            cur = p3
        else:
            raise ValueError(cmd)
    return pts


CRADLE_PTS = flatten(CRADLE_PATH)
BUBBLE_PTS = flatten(BUBBLE_PATH)


def in_polygon(pts, x, y):
    inside = False
    j = len(pts) - 1
    for i in range(len(pts)):
        xi, yi = pts[i]
        xj, yj = pts[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def rounded_rect_sdf(x, y, cx, cy, hw, hh, r):
    qx = abs(x - cx) - (hw - r)
    qy = abs(y - cy) - (hh - r)
    return math.hypot(max(qx, 0.0), max(qy, 0.0)) + min(max(qx, qy), 0.0) - r


def lerp(a, b, t):
    return tuple(a[k] + (b[k] - a[k]) * t for k in range(3))


BG_TOP = (17.0, 142.0, 104.0)      # #118E68
BG_BOTTOM = (8.0, 78.0, 57.0)      # #084E39
WHITE = (255.0, 255.0, 255.0)


def render(size: int, mode: str) -> bytes:
    """mode: 'standard' | 'maskable' | 'opaque' | 'badge'"""
    ss = 3
    raw = bytearray()
    if mode == "maskable":
        tx, ty, sc = 106.5, 109.0, 4.65
    else:
        tx, ty, sc = 72.0, 74.5, 5.75

    for row in range(size):
        raw.append(0)
        for col in range(size):
            r_acc = g_acc = b_acc = a_acc = 0.0
            for sy in range(ss):
                for sx in range(ss):
                    px = col + (sx + 0.5) / ss
                    py = row + (sy + 0.5) / ss
                    dx = px / size * 512.0
                    dy = py / size * 512.0

                    mx = (dx - tx) / sc
                    my = (dy - ty) / sc
                    in_cradle = 0 <= mx <= 64 and 0 <= my <= 64 and in_polygon(CRADLE_PTS, mx, my)
                    in_bubble = 0 <= mx <= 64 and 0 <= my <= 64 and in_polygon(BUBBLE_PTS, mx, my)

                    if mode == "badge":
                        if in_cradle or in_bubble:
                            r_acc += 255.0
                            g_acc += 255.0
                            b_acc += 255.0
                            a_acc += 255.0
                        continue

                    if mode == "standard":
                        sdf = rounded_rect_sdf(dx, dy, 256.0, 256.0, 256.0, 256.0, 116.0)
                        if sdf > 0.0:
                            continue
                        cov = min(1.0, max(0.0, -sdf / (512.0 / size))) if sdf > -1.0 else 1.0
                    else:
                        cov = 1.0

                    t = max(0.0, min(1.0, (dx * 0.28 + dy) / (512.0 * 1.28)))
                    rgb = lerp(BG_TOP, BG_BOTTOM, t)
                    if in_cradle:
                        rgb = WHITE
                    elif in_bubble:
                        rgb = lerp(rgb, WHITE, 0.82)

                    r_acc += rgb[0] * cov
                    g_acc += rgb[1] * cov
                    b_acc += rgb[2] * cov
                    a_acc += 255.0 * cov

            n = ss * ss
            if mode in ("opaque", "maskable"):
                raw += bytes([
                    min(255, int(round(r_acc / n))),
                    min(255, int(round(g_acc / n))),
                    min(255, int(round(b_acc / n))),
                ])
                continue
            a_avg = a_acc / n
            if a_avg > 0.0:
                # Unpremultiply blended edges cleanly
                raw += bytes([
                    min(255, int(round(r_acc / a_acc * 255.0))),
                    min(255, int(round(g_acc / a_acc * 255.0))),
                    min(255, int(round(b_acc / a_acc * 255.0))),
                    min(255, int(round(a_avg))),
                ])
            else:
                raw += b"\x00\x00\x00\x00"

    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    color_type = 2 if mode in ("opaque", "maskable") else 6
    ihdr = struct.pack(">IIBBBBB", size, size, 8, color_type, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + chunk(b"IEND", b"")


def pack_ico(entries: list[tuple[int, bytes]]) -> bytes:
    header = struct.pack("<HHH", 0, 1, len(entries))
    offset = 6 + 16 * len(entries)
    dir_bytes = bytearray()
    payload = bytearray()
    for sz, png_data in entries:
        w = 0 if sz >= 256 else sz
        dir_bytes += struct.pack("<BBBBHHII", w, w, 0, 0, 1, 32, len(png_data), offset)
        offset += len(png_data)
        payload += png_data
    return header + bytes(dir_bytes) + bytes(payload)


def main():
    targets = [
        (OUT / "icons" / "icon-512.png", 512, "standard"),
        (OUT / "icons" / "icon-192.png", 192, "standard"),
        (OUT / "icons" / "icon-maskable-512.png", 512, "maskable"),
        (OUT / "icons" / "icon-maskable-192.png", 192, "maskable"),
        (OUT / "icons" / "badge-96.png", 96, "badge"),
        (OUT / "apple-touch-icon.png", 180, "opaque"),
        (OUT / "favicon.png", 32, "standard"),
    ]
    for path, size, mode in targets:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(render(size, mode))
        print(f"wrote {path} ({size}px {mode})")

    ico_entries = [(sz, render(sz, "standard")) for sz in (16, 32, 48)]
    ico_path = OUT / "favicon.ico"
    ico_path.write_bytes(pack_ico(ico_entries))
    print(f"wrote {ico_path} (16/32/48px multi-entry ICO)")


if __name__ == "__main__":
    main()
