#!/usr/bin/env python3
"""Generate icon.ico (gold "N" on a dark rounded square) using only the stdlib.

Usage: python3 tools/gen_icon.py [output.ico]

The result is committed as icon.ico and embedded into the executable, so this
only needs to be re-run when the artwork changes.
"""
import struct
import sys

SIZES = (16, 20, 24, 32, 48)
GOLD = (0xFF, 0xD1, 0x00)
DARK = (0x17, 0x14, 0x1C)
SS = 8  # supersampling factor per axis


def in_background(x, y, r=0.22):
    """Rounded square covering the unit square."""
    cx = min(max(x, r), 1 - r)
    cy = min(max(y, r), 1 - r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r


def in_glyph(x, y):
    """A bold letter N."""
    top, bottom, left, right, stroke = 0.21, 0.79, 0.22, 0.78, 0.16
    if not (top <= y <= bottom):
        return False
    if left <= x <= left + stroke or right - stroke <= x <= right:
        return True
    t = (y - top) / (bottom - top)
    start = left + t * (right - stroke - left)
    return start <= x <= start + stroke


def render(size):
    """Return rows (top to bottom) of (r, g, b, a) tuples."""
    rows = []
    n = SS * SS
    for py in range(size):
        row = []
        for px in range(size):
            bg = fg = 0
            for sy in range(SS):
                for sx in range(SS):
                    x = (px + (sx + 0.5) / SS) / size
                    y = (py + (sy + 0.5) / SS) / size
                    if in_background(x, y):
                        bg += 1
                        if in_glyph(x, y):
                            fg += 1
            if bg == 0:
                row.append((0, 0, 0, 0))
                continue
            mix = fg / bg
            rgb = tuple(round(GOLD[i] * mix + DARK[i] * (1 - mix)) for i in range(3))
            row.append(rgb + (round(255 * bg / n),))
        rows.append(row)
    return rows


def dib(size):
    """32-bit BGRA DIB as stored in .ico files (XOR bitmap + 1-bit AND mask)."""
    rows = render(size)
    xor = bytearray()
    for row in reversed(rows):  # bottom-up
        for r, g, b, a in row:
            xor += bytes((b, g, r, a))
    mask_stride = ((size + 31) // 32) * 4
    mask = bytes(mask_stride * size)  # alpha channel does the work
    header = struct.pack("<IiiHHIIiiII", 40, size, size * 2, 1, 32, 0,
                         len(xor) + len(mask), 0, 0, 0, 0)
    return header + bytes(xor) + mask


def main():
    out = sys.argv[1] if len(sys.argv) > 1 else "icon.ico"
    images = [(s, dib(s)) for s in SIZES]
    offset = 6 + 16 * len(images)
    blob = struct.pack("<HHH", 0, 1, len(images))
    for size, data in images:
        blob += struct.pack("<BBBBHHII", size, size, 0, 0, 1, 32, len(data), offset)
        offset += len(data)
    for _, data in images:
        blob += data
    with open(out, "wb") as f:
        f.write(blob)
    print("wrote %s (%d bytes, sizes %s)" % (out, len(blob), ", ".join(map(str, SIZES))))


if __name__ == "__main__":
    main()
