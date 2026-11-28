#!/usr/bin/env python3
"""
Generate crisp anti-aliased PNG icons (16, 32, 48, 128px) using only the Python stdlib.
Renders an indigo rounded square with a clean white folder and downward routing arrow.
"""

import math
import os
import struct
import zlib

OUT_DIR = os.path.join(os.path.dirname(__file__), "..", "src", "assets", "icons")
SIZES = [16, 32, 48, 128]


def write_png(path, width, height, rgba_bytes):
    def chunk(chunk_type, data):
        crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)

    raw = bytearray()
    stride = width * 4
    for y in range(height):
        raw.append(0)  # Filter type 0 (None)
        raw.extend(rgba_bytes[y * stride : (y + 1) * stride])

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    png = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(bytes(raw), level=9))
        + chunk(b"IEND", b"")
    )
    with open(path, "wb") as f:
        f.write(png)


def sd_rounded_rect(px, py, cx, cy, hw, hh, r):
    qx = abs(px - cx) - hw + r
    qy = abs(py - cy) - hh + r
    return math.hypot(max(qx, 0.0), max(qy, 0.0)) + min(max(qx, qy), 0.0) - r


def sd_segment(px, py, ax, ay, bx, by):
    pax, pay = px - ax, py - ay
    bax, bay = bx - ax, by - ay
    h = max(0.0, min(1.0, (pax * bax + pay * bay) / (bax * bax + bay * bay)))
    return math.hypot(pax - bax * h, pay - bay * h)


def blend(dst, src, alpha):
    if alpha <= 0.0:
        return dst
    if alpha >= 1.0:
        return (src[0], src[1], src[2], 1.0)
    out_a = alpha + dst[3] * (1.0 - alpha)
    if out_a <= 1e-6:
        return (0.0, 0.0, 0.0, 0.0)
    r = (src[0] * alpha + dst[0] * dst[3] * (1.0 - alpha)) / out_a
    g = (src[1] * alpha + dst[1] * dst[3] * (1.0 - alpha)) / out_a
    b = (src[2] * alpha + dst[2] * dst[3] * (1.0 - alpha)) / out_a
    return (r, g, b, out_a)


def sample_pixel(u, v):
    """Evaluate normalized [0, 1] x [0, 1] icon coordinates."""
    color = (0.0, 0.0, 0.0, 0.0)

    # 1. Indigo rounded background badge
    d_bg = sd_rounded_rect(u, v, 0.5, 0.5, 0.455, 0.455, 0.22)
    if d_bg <= 0.0:
        t = max(0.0, min(1.0, (u + v) * 0.5))
        bg_rgb = (
            99 * (1 - t) + 67 * t,
            102 * (1 - t) + 56 * t,
            241 * (1 - t) + 202 * t,
        )
        color = blend(color, bg_rgb, 1.0)

    # 2. White folder body + tab
    d_body = sd_rounded_rect(u, v, 0.5, 0.545, 0.30, 0.215, 0.065)
    d_tab = sd_rounded_rect(u, v, 0.34, 0.34, 0.14, 0.075, 0.05)
    d_folder = min(d_body, d_tab)
    if d_folder <= 0.0:
        color = blend(color, (255.0, 255.0, 255.0), 0.96)

    # 3. Indigo downward arrow + base tray inside folder
    arrow_rgb = (67.0, 56.0, 202.0)
    stroke_r = 0.036
    d_shaft = sd_segment(u, v, 0.5, 0.415, 0.5, 0.615) - stroke_r
    d_left = sd_segment(u, v, 0.5, 0.615, 0.405, 0.525) - stroke_r
    d_right = sd_segment(u, v, 0.5, 0.615, 0.595, 0.525) - stroke_r
    d_tray = sd_rounded_rect(u, v, 0.5, 0.695, 0.145, 0.025, 0.022)
    if min(d_shaft, d_left, d_right, d_tray) <= 0.0:
        color = blend(color, arrow_rgb, 1.0)

    return color


def render_icon(size):
    buf = bytearray(size * size * 4)
    # 4x4 supersampling for smooth anti-aliasing at all sizes
    ss = 4
    inv_ss = 1.0 / ss
    inv_samples = 1.0 / (ss * ss)

    for y in range(size):
        for x in range(size):
            r_acc = g_acc = b_acc = a_acc = 0.0
            for sy in range(ss):
                v = (y + (sy + 0.5) * inv_ss) / size
                for sx in range(ss):
                    u = (x + (sx + 0.5) * inv_ss) / size
                    r, g, b, a = sample_pixel(u, v)
                    r_acc += r * a
                    g_acc += g * a
                    b_acc += b * a
                    a_acc += a

            a_avg = a_acc * inv_samples
            idx = (y * size + x) * 4
            if a_avg > 1e-6:
                buf[idx] = max(0, min(255, int(round(r_acc / a_acc))))
                buf[idx + 1] = max(0, min(255, int(round(g_acc / a_acc))))
                buf[idx + 2] = max(0, min(255, int(round(b_acc / a_acc))))
                buf[idx + 3] = max(0, min(255, int(round(a_avg * 255))))
            else:
                buf[idx : idx + 4] = b"\x00\x00\x00\x00"

    return bytes(buf)


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    for size in SIZES:
        out_path = os.path.join(OUT_DIR, f"icon-{size}.png")
        write_png(out_path, size, size, render_icon(size))
        print(f"Generated {out_path}")


if __name__ == "__main__":
    main()
