#!/usr/bin/env python3
"""Generate the linklink constellation icon and its size-specific variants.

Usage:
  python3 assets/generate_icons.py --svg-only
  RESVG=/path/to/resvg python3 assets/generate_icons.py
Requires Pillow when packing the ICO. The generated files are committed, so
normal application builds do not need this script.
"""
import argparse
import io
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256]


def f(n):
    return f"{n:.2f}".rstrip("0").rstrip(".")


def base_defs(margin, radius):
    w = 256 - 2 * margin
    return f"""    <linearGradient id="tile" gradientUnits="userSpaceOnUse" x1="{margin}" y1="{margin}" x2="{256-margin}" y2="{256-margin}">
      <stop offset="0" stop-color="#343CC0"/>
      <stop offset="0.45" stop-color="#493BBF"/>
      <stop offset="1" stop-color="#753BCB"/>
    </linearGradient>
    <clipPath id="clip">
      <rect x="{margin}" y="{margin}" width="{w}" height="{w}" rx="{radius}"/>
    </clipPath>"""


def wrap(defs, body, size=256):
    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {size} {size}" width="{size}" height="{size}">
  <defs>
{defs}
  </defs>
{body}
</svg>
"""


def full():
    m, rad = 6, 50
    a, b, c, d = (56, 149), (121, 105), (166, 156), (204, 113)
    path = "M" + " L".join(f"{x} {y}" for x, y in (a, b, c, d))
    defs = base_defs(m, rad) + """
    <radialGradient id="sheen" gradientUnits="userSpaceOnUse" cx="28" cy="12" r="190">
      <stop offset="0" stop-color="#FFFFFF" stop-opacity="0.13"/>
      <stop offset="0.55" stop-color="#FFFFFF" stop-opacity="0.035"/>
      <stop offset="1" stop-color="#FFFFFF" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="halo">
      <stop offset="0" stop-color="#D7BDFF" stop-opacity="0.90"/>
      <stop offset="0.25" stop-color="#B99AFF" stop-opacity="0.72"/>
      <stop offset="0.46" stop-color="#9C7BF5" stop-opacity="0.34"/>
      <stop offset="0.72" stop-color="#8B6BED" stop-opacity="0.10"/>
      <stop offset="1" stop-color="#8B6BED" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="nodeGlow">
      <stop offset="0.45" stop-color="#C9B4FF" stop-opacity="0.42"/>
      <stop offset="0.7" stop-color="#BCA4FF" stop-opacity="0.16"/>
      <stop offset="1" stop-color="#BCA4FF" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="node" cx="35%" cy="30%" r="75%">
      <stop offset="0" stop-color="#FFFFFF"/>
      <stop offset="0.45" stop-color="#F3EDFF"/>
      <stop offset="1" stop-color="#D9CCFF"/>
    </radialGradient>
    <radialGradient id="core" cx="38%" cy="34%" r="70%">
      <stop offset="0" stop-color="#FFFFFF"/>
      <stop offset="0.65" stop-color="#FFFFFF"/>
      <stop offset="1" stop-color="#F0E5FF"/>
    </radialGradient>
    <linearGradient id="rim" x1="0" y1="0" x2="0.7" y2="1">
      <stop offset="0" stop-color="#FFFFFF" stop-opacity="0.30"/>
      <stop offset="0.45" stop-color="#FFFFFF" stop-opacity="0.06"/>
      <stop offset="1" stop-color="#E5D5FF" stop-opacity="0.13"/>
    </linearGradient>
    <radialGradient id="spark" gradientUnits="userSpaceOnUse" cx="121" cy="105" r="32">
      <stop offset="0" stop-color="#FFFFFF" stop-opacity="0.95"/>
      <stop offset="0.45" stop-color="#F2E8FF" stop-opacity="0.70"/>
      <stop offset="1" stop-color="#D8C5FF" stop-opacity="0"/>
    </radialGradient>
    <filter id="lineGlow" x="-20%" y="-40%" width="140%" height="180%">
      <feGaussianBlur stdDeviation="2.6"/>
    </filter>"""
    # Each connector brightens as it approaches the highlighted memory.
    defs += """
    <linearGradient id="linkA" gradientUnits="userSpaceOnUse" x1="121" y1="105" x2="56" y2="149">
      <stop offset="0" stop-color="#FFFFFF"/>
      <stop offset="0.55" stop-color="#E2D6FF"/>
      <stop offset="1" stop-color="#B6A4F3"/>
    </linearGradient>
    <linearGradient id="linkB" gradientUnits="userSpaceOnUse" x1="121" y1="105" x2="166" y2="156">
      <stop offset="0" stop-color="#FFFFFF"/>
      <stop offset="0.55" stop-color="#D9CBFF"/>
      <stop offset="1" stop-color="#B29EEF"/>
    </linearGradient>
    <linearGradient id="linkC" gradientUnits="userSpaceOnUse" x1="166" y1="156" x2="204" y2="113">
      <stop offset="0" stop-color="#B6A3F2"/>
      <stop offset="1" stop-color="#F1EAFF"/>
    </linearGradient>"""
    lines = "\n".join(
        f'    <path d="M{p[0]} {p[1]} L{q[0]} {q[1]}" stroke="url(#{g})" stroke-width="3.2" stroke-linecap="round"/>'
        for p, q, g in ((b, a, "linkA"), (b, c, "linkB"), (c, d, "linkC"))
    )
    nodes = "\n".join(
        f'  <circle cx="{x}" cy="{y}" r="16" fill="url(#nodeGlow)"/>\n'
        f'  <circle cx="{x}" cy="{y}" r="7.6" fill="url(#node)" stroke="#FFFFFF" stroke-width="1.2"/>'
        for x, y in (a, c, d)
    )
    body = f"""  <rect x="6" y="6" width="244" height="244" rx="50" fill="url(#tile)"/>
  <g clip-path="url(#clip)">
    <rect x="6" y="6" width="244" height="244" fill="url(#sheen)"/>
    <circle cx="121" cy="105" r="45" fill="url(#halo)"/>
    <path d="{path}" fill="none" stroke="#C8B3FF" stroke-opacity="0.65" stroke-width="6.5" stroke-linecap="round" stroke-linejoin="round" filter="url(#lineGlow)"/>
{lines}
    <path d="M121 73 C122.1 96 123 103 127 104 C131 104.2 140 104.5 153 105 C140 105.5 131 105.8 127 106 C123 107 122.1 114 121 137 C119.9 114 119 107 115 106 C111 105.8 102 105.5 89 105 C102 104.5 111 104.2 115 104 C119 103 119.9 96 121 73Z" fill="url(#spark)"/>
  </g>
  <rect x="6.75" y="6.75" width="242.5" height="242.5" rx="49.25" fill="none" stroke="url(#rim)" stroke-width="1.5"/>
{nodes}
  <circle cx="121" cy="105" r="11.5" fill="url(#core)"/>"""
    return wrap(defs, body)


def medium(size):
    # Four-node constellation, with stronger strokes and restrained glow.
    defs = base_defs(4, 50) + """
    <radialGradient id="halo">
      <stop offset="0.25" stop-color="#BBA0FF" stop-opacity="0.72"/>
      <stop offset="0.60" stop-color="#987AF0" stop-opacity="0.28"/>
      <stop offset="1" stop-color="#987AF0" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="link" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#F1EAFF"/>
      <stop offset="1" stop-color="#D5C7FF"/>
    </linearGradient>"""
    sw = 7.0 if size == 32 else (6.2 if size == 40 else 5.6)
    r = 12.0 if size == 32 else (11.2 if size == 40 else 10.5)
    core = 17.5 if size == 32 else (16.5 if size == 40 else 15.5)
    sparkle = "" if size == 32 else """
    <path d="M118 82 Q119 104 119.5 104 Q120 105 141 106 Q120 107 119.5 108 Q119 108 118 130 Q117 108 116.5 108 Q116 107 95 106 Q116 105 116.5 104 Q117 104 118 82Z" fill="#E9DCFF" opacity="0.8"/>"""
    body = f"""  <rect x="4" y="4" width="248" height="248" rx="50" fill="url(#tile)"/>
  <g clip-path="url(#clip)">
    <circle cx="118" cy="106" r="46" fill="url(#halo)"/>{sparkle}
    <path d="M48 149 L118 106 L166 158 L208 112" fill="none" stroke="url(#link)" stroke-width="{f(sw)}" stroke-linecap="round" stroke-linejoin="round"/>
  </g>
  <g fill="#F5F0FF" stroke="#FFFFFF" stroke-width="1.5">
    <circle cx="48" cy="149" r="{f(r)}"/>
    <circle cx="166" cy="158" r="{f(r)}"/>
    <circle cx="208" cy="112" r="{f(r)}"/>
  </g>
  <circle cx="118" cy="106" r="{f(core)}" fill="#FFFFFF"/>"""
    return wrap(defs, body)


def small(size):
    # Pixel-aligned inverted V preserves the left-low -> bright peak -> right-low shape.
    specs = {
        16: dict(a=(3, 11.5), b=(8, 4.5), c=(13, 11), r=1.65, core=2.5, sw=1.35),
        20: dict(a=(3.5, 14), b=(10, 5.5), c=(16.5, 13.5), r=2.0, core=3.05, sw=1.6),
        24: dict(a=(4.5, 17), b=(11.5, 6.5), c=(19.5, 16), r=2.4, core=3.65, sw=1.85),
        32: dict(a=(6, 22.5), b=(15.5, 8.5), c=(26, 21), r=3.2, core=4.85, sw=2.45),
    }
    s = specs[size]
    m = 0 if size <= 20 else 0.5
    w = size - 2 * m
    rad = size * 0.20
    a, b, c = s["a"], s["b"], s["c"]
    pt = lambda p: f"{f(p[0])} {f(p[1])}"
    defs = f"""    <linearGradient id="tile" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#3B3FC4"/>
      <stop offset="1" stop-color="#7540CD"/>
    </linearGradient>"""
    body = f"""  <rect x="{f(m)}" y="{f(m)}" width="{f(w)}" height="{f(w)}" rx="{f(rad)}" fill="url(#tile)"/>
  <path d="M{pt(a)} L{pt(b)} L{pt(c)}" fill="none" stroke="#E5DBFF" stroke-width="{f(s['sw'])}" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="{f(a[0])}" cy="{f(a[1])}" r="{f(s['r'])}" fill="#FFFFFF"/>
  <circle cx="{f(c[0])}" cy="{f(c[1])}" r="{f(s['r'])}" fill="#FFFFFF"/>
  <circle cx="{f(b[0])}" cy="{f(b[1])}" r="{f(s['core'])}" fill="#FFFFFF"/>"""
    return wrap(defs, body, size)


def svg_for(size):
    if size <= 24:
        return small(size)
    if size <= 48:
        return medium(size)
    return full()


def dib(im):
    from PIL import Image
    im = im.convert("RGBA")
    w, h = im.size
    header = struct.pack("<IiiHHIIiiII", 40, w, h * 2, 1, 32, 0, w * h * 4, 0, 0, 0, 0)
    pixels = bytearray()
    mask = bytearray()
    stride = ((w + 31) // 32) * 4
    for y in range(h - 1, -1, -1):
        row = bytearray(stride)
        for x in range(w):
            r, g, b, a = im.getpixel((x, y))
            pixels += bytes((b, g, r, a))
            if a == 0:
                row[x // 8] |= 0x80 >> (x % 8)
        mask += row
    return header + pixels + mask


def pack(images):
    entries = []
    offset = 6 + 16 * len(images)
    payloads = []
    for size, im in images.items():
        if size == 256:
            buf = io.BytesIO()
            im.save(buf, format="PNG", optimize=True)
            data = buf.getvalue()
        else:
            data = dib(im)
        entries.append(struct.pack("<BBBBHHII", size % 256, size % 256, 0, 0, 1, 32, len(data), offset))
        payloads.append(data)
        offset += len(data)
    return struct.pack("<HHH", 0, 1, len(images)) + b"".join(entries) + b"".join(payloads)


def favicon():
    import re

    def contents(svg, prefix):
        inner = svg.split(">", 1)[1].rsplit("</svg>", 1)[0]
        ids = re.findall(r'id="([^"]+)"', inner)
        for ident in ids:
            inner = inner.replace(f'id="{ident}"', f'id="{prefix}-{ident}"')
            inner = inner.replace(f"url(#{ident})", f"url(#{prefix}-{ident})")
        vb = re.search(r'viewBox="0 0 (\d+)', svg).group(1)
        scale = 256 / int(vb)
        return f'<g transform="scale({f(scale)})">{inner}</g>' if scale != 1 else inner

    nl = "\n"
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256">' + nl
        + "<style>.small,.medium{display:none}"
        + "@media (max-width:48px){.full,.small{display:none}.medium{display:inline}}"
        + "@media (max-width:24px){.full,.medium{display:none}.small{display:inline}}"
        + "</style>" + nl
        + '<g class="full">' + contents(full(), "full") + "</g>" + nl
        + '<g class="medium">' + contents(medium(48), "medium") + "</g>" + nl
        + '<g class="small">' + contents(small(24), "small") + "</g>" + nl
        + "</svg>" + nl
    )


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--svg-only", action="store_true")
    ap.add_argument("--render-dir", type=Path)
    args = ap.parse_args()

    (ASSETS / "linklink.svg").write_text(full(), encoding="utf-8")
    (ASSETS / "linklink-medium.svg").write_text(medium(48), encoding="utf-8")
    (ASSETS / "linklink-small.svg").write_text(small(24), encoding="utf-8")
    (ROOT / "web/public/favicon.svg").write_text(favicon(), encoding="utf-8")
    if args.svg_only:
        return

    from PIL import Image
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        outdir = args.render_dir or tmp
        outdir.mkdir(parents=True, exist_ok=True)
        jobs = []
        for size in SIZES + ["tray-32"]:
            is_tray = size == "tray-32"
            px = 32 if is_tray else size
            svg = tmp / f"{size}.svg"
            svg.write_text(small(32) if is_tray else svg_for(size), encoding="utf-8")
            jobs.append(dict(svg=str(svg), out=str(outdir / f"icon-{size}.png"), size=px))
        renderer = os.environ.get("ICON_RENDER_SCRIPT")
        if renderer:
            manifest = tmp / "jobs.json"
            manifest.write_text(json.dumps(jobs), encoding="utf-8")
            subprocess.run(["bun", renderer, str(manifest)], check=True)
        else:
            resvg = os.environ.get("RESVG", "resvg")
            for j in jobs:
                subprocess.run([resvg, "--width", str(j["size"]), j["svg"], j["out"]], check=True)
        images = {}
        for size in SIZES:
            with Image.open(outdir / f"icon-{size}.png") as im:
                images[size] = im.convert("RGBA")
        ico = pack(images)
        (ASSETS / "linklink.ico").write_bytes(ico)
        (ROOT / "web/public/favicon.ico").write_bytes(ico)
        shutil.copyfile(outdir / "icon-256.png", ROOT / "web/public/favicon.png")
        with Image.open(outdir / "icon-tray-32.png") as im:
            tray = {size: images[size] for size in (16, 20, 24)}
            tray[32] = im.convert("RGBA")
        (ASSETS / "linklink-tray.ico").write_bytes(pack(tray))


if __name__ == "__main__":
    main()
