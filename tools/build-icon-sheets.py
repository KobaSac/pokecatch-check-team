"""Download the game's Pokémon box icons and pack them into two sprite sheets.

Usage: python3 tools/build-icon-sheets.py ids.json /path/to/cache-dir

ids.json lists every Pokémon id the page shows (CheckEngine.catalog().pokemon).
Icons come from the public game assets (same URL and ?i= revision as the game),
are cut to their visible pixels and packed into icons/normal.png and icons/shiny.png,
with their positions in icons/sheet.js. A shiny id with no shiny icon uses the
normal one. Downloads are cached; delete the cache to fetch a new revision.
"""
import concurrent.futures
import hashlib
import json
import struct
import subprocess
import sys
import zlib
from pathlib import Path

ASSETS = 'https://pokecatch-online.app/assets/pokemon/'
REVISION = '?i=2012'  # a.ICON_REV in app.6a18c941ea.js (v0.6.311)
SHEET_WIDTH = 1024
GAP = 2  # transparent pixels between icons so scaled neighbours never bleed in
OUTPUT = Path(__file__).resolve().parent.parent / 'icons'


# ---------- minimal PNG codec (8-bit and palette images, no interlace) ----------
def read_png(data):
    assert data[:8] == b'\x89PNG\r\n\x1a\n', 'not a PNG'
    pos, idat, palette, alpha = 8, b'', None, None
    while pos < len(data):
        length, kind = struct.unpack('>I4s', data[pos:pos + 8])
        chunk = data[pos + 8:pos + 8 + length]
        pos += 12 + length
        if kind == b'IHDR':
            width, height, depth, color, _, _, interlace = struct.unpack('>IIBBBBB', chunk)
            assert interlace == 0, 'interlaced PNG'
        elif kind == b'PLTE':
            palette = [tuple(chunk[i:i + 3]) for i in range(0, len(chunk), 3)]
        elif kind == b'tRNS':
            alpha = chunk
        elif kind == b'IDAT':
            idat += chunk
    channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[color]
    assert depth == 8 or (color in (0, 3) and depth in (1, 2, 4)), f'unsupported depth {depth}'
    bits = channels * depth
    stride, step = (width * bits + 7) // 8, max(1, bits // 8)
    raw, rows, previous = zlib.decompress(idat), [], bytearray(stride)
    for y in range(height):
        kind, line = raw[y * (stride + 1)], bytearray(raw[y * (stride + 1) + 1:(y + 1) * (stride + 1)])
        for i in range(stride):
            left = line[i - step] if i >= step else 0
            up, corner = previous[i], previous[i - step] if i >= step else 0
            if kind == 1: line[i] = (line[i] + left) & 255
            elif kind == 2: line[i] = (line[i] + up) & 255
            elif kind == 3: line[i] = (line[i] + (left + up) // 2) & 255
            elif kind == 4:
                p = left + up - corner
                pa, pb, pc = abs(p - left), abs(p - up), abs(p - corner)
                line[i] = (line[i] + (left if pa <= pb and pa <= pc else up if pb <= pc else corner)) & 255
        rows.append(line)
        previous = line
    pixels = []
    for line in rows:
        row = []
        for x in range(width):
            if depth < 8:
                per = 8 // depth
                value = (line[x // per] >> (8 - depth * (x % per + 1))) & ((1 << depth) - 1)
            else:
                value = None
            if color == 6: row.append(tuple(line[x * 4:x * 4 + 4]))
            elif color == 2:
                rgb = tuple(line[x * 3:x * 3 + 3])
                row.append(rgb + (0 if alpha and rgb == struct.unpack('>HHH', alpha)[0:3] else 255,))
            elif color == 3:
                index = line[x] if value is None else value
                row.append(palette[index] + (alpha[index] if alpha and index < len(alpha) else 255,))
            elif color == 4: row.append((line[x * 2],) * 3 + (line[x * 2 + 1],))
            else:
                g = line[x] if value is None else value * 255 // ((1 << depth) - 1)
                row.append((g, g, g, 255))
        pixels.append(row)
    return width, height, pixels


def write_png(width, height, pixels):
    # Filter 0 on every row: on these pixel-art sheets it compresses better than Up or adaptive filters.
    raw = b''.join(b'\x00' + bytes(channel for pixel in row for channel in pixel) for row in pixels)
    def chunk(kind, body):
        return struct.pack('>I', len(body)) + kind + body + struct.pack('>I', zlib.crc32(kind + body))
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 6, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b''))


# ---------- download ----------
def fetch(cache, mon_id, shiny):
    path = cache / f'{"shiny-" if shiny else ""}{mon_id}.png'
    if path.exists():
        return path if path.stat().st_size else None
    url = f'{ASSETS}{"shiny/" if shiny else ""}{mon_id}.png{REVISION}'
    result = subprocess.run(['curl', '-LfsS', '--retry', '2', '--connect-timeout', '8', '--max-time', '20', url],
                            capture_output=True)
    ok = result.returncode == 0 and result.stdout.startswith(b'\x89PNG\r\n\x1a\n')
    path.write_bytes(result.stdout if ok else b'')  # an empty file marks a missing icon
    return path if ok else None


def trim(image):
    width, height, pixels = image
    cells = [(x, y) for y in range(height) for x in range(width) if pixels[y][x][3]]
    if not cells:
        return 1, 1, [[(0, 0, 0, 0)]]
    left, right = min(x for x, _ in cells), max(x for x, _ in cells)
    top, bottom = min(y for _, y in cells), max(y for _, y in cells)
    return right - left + 1, bottom - top + 1, [row[left:right + 1] for row in pixels[top:bottom + 1]]


def pack(icons):
    """Shelf packing, tallest first. icons: {id: (w, h, pixels)} -> (width, height, pixels, {id: [x, y, w, h]})."""
    order = sorted(icons, key=lambda mon_id: (-icons[mon_id][1], -icons[mon_id][0], mon_id))
    at, x, y, shelf = {}, GAP, GAP, 0
    for mon_id in order:
        w, h, _ = icons[mon_id]
        if x + w + GAP > SHEET_WIDTH:
            x, y, shelf = GAP, y + shelf + GAP, 0
        at[mon_id] = [x, y, w, h]
        x, shelf = x + w + GAP, max(shelf, h)
    height = y + shelf + GAP
    sheet = [[(0, 0, 0, 0)] * SHEET_WIDTH for _ in range(height)]
    for mon_id, (x, y, w, h) in at.items():
        for row in range(h):
            sheet[y + row][x:x + w] = icons[mon_id][2][row]
    return SHEET_WIDTH, height, sheet, at


def main():
    ids = sorted(set(json.loads(Path(sys.argv[1]).read_text())))
    cache = Path(sys.argv[2])
    cache.mkdir(parents=True, exist_ok=True)
    jobs = [(mon_id, shiny) for mon_id in ids for shiny in (False, True)]
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as executor:
        files = dict(zip(jobs, executor.map(lambda job: fetch(cache, *job), jobs)))
    missing = [mon_id for mon_id in ids if not files[(mon_id, False)]]
    no_shiny = [mon_id for mon_id in ids if files[(mon_id, False)] and not files[(mon_id, True)]]
    sheets = {}
    for key, shiny in (('n', False), ('s', True)):
        icons = {mon_id: trim(read_png(files[(mon_id, shiny)].read_bytes())) for mon_id in ids if files[(mon_id, shiny)]}
        width, height, pixels, at = pack(icons)
        data = write_png(width, height, pixels)
        name = 'shiny.png' if shiny else 'normal.png'
        (OUTPUT / name).write_bytes(data)
        sheets[key] = {'src': f'icons/{name}?v={hashlib.sha256(data).hexdigest()[:10]}', 'w': width, 'h': height,
                       'at': {str(mon_id): box for mon_id, box in sorted(at.items())}}
        print(f'{name}: {len(at)} icons, {width}x{height}, {len(data)} bytes')
    (OUTPUT / 'sheet.js').write_text(
        '// Generated by tools/build-icon-sheets.py: icon boxes [x, y, w, h] in icons/normal.png (n) and icons/shiny.png (s).\n'
        f'globalThis.ICON_SHEET = {json.dumps(sheets, separators=(",", ":"))};\n')
    print(json.dumps({'missing': missing, 'shinyFallback': no_shiny}))


if __name__ == '__main__':
    main()
