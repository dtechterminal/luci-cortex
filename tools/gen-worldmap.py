#!/usr/bin/env python3
"""The world map of Insights > Flows: cortex/map.json from Natural Earth.

    python3 -I gen-worldmap.py ne_110m_admin_0_countries.geojson \\
        ne_50m_admin_0_countries.geojson ../packages/luci-app-cortex/htdocs/luci-static/resources/cortex/map.json

Input: https://github.com/nvkelso/natural-earth-vector (geojson/), public
domain (https://www.naturalearthdata.com/about/terms-of-use/).

Output: { size: [width, height], land: { CC: SVG path }, dot: { CC: [x, y] } }
- land: every country of the 1:110m set but Antarctica, in the Miller
  projection (as wide for its height as the usual wall map). A ring that
  crosses the 180th meridian is cut there, so nothing runs across the map.
- dot: countries that set leaves out (Singapore, Hong Kong, Malta, ...), from
  the 1:50m one: too small to draw, the page shows a dot where flows go there.
"""
import json, math, sys

W = 720
NORTH, SOUTH = 83.7, -56.0
# land without a code of its own
PART_OF = {'N. Cyprus': 'CY', 'Somaliland': 'SO'}


def miller(lat):
    return 1.25 * math.log(math.tan(math.pi / 4 + 0.4 * math.radians(lat)))


SCALE = W / (2 * math.pi)
TOP = miller(NORTH)
H = math.ceil((TOP - miller(SOUTH)) * SCALE)


def point(lon, lat):
    return round((math.radians(lon) + math.pi) * SCALE), round((TOP - miller(max(SOUTH, min(NORTH, lat)))) * SCALE)


def clip(ring, edge, keep_below):
    """The part of a ring on one side of a meridian (Sutherland-Hodgman)."""
    inside = (lambda p: p[0] <= edge) if keep_below else (lambda p: p[0] >= edge)
    out = []
    for a, b in zip(ring, ring[1:] + ring[:1]):
        if inside(a):
            out.append(a)
        if inside(a) != inside(b):
            out.append((edge, a[1] + (b[1] - a[1]) * (edge - a[0]) / (b[0] - a[0])))
    return out


def cut(ring):
    """A ring as one or more rings within -180..180."""
    pts = [tuple(p[:2]) for p in ring[:-1]]
    flat = [pts[0]]
    for lon, lat in pts[1:]:
        while lon - flat[-1][0] > 180: lon -= 360
        while lon - flat[-1][0] < -180: lon += 360
        flat.append((lon, lat))
    parts = []
    for turn in (-360, 0, 360):
        part = clip(clip([(x + turn, y) for x, y in flat], 180, True), -180, False)
        if len(part) > 2:
            parts.append(part)
    return parts


def path(rings):
    out = ''
    for ring in rings:
        pts = []
        for p in (point(*q) for q in ring):
            if not pts or pts[-1] != p:
                pts.append(p)
        if len(pts) > 1 and pts[0] == pts[-1]:
            pts.pop()
        # points in the middle of a straight line
        pts = [p for i, p in enumerate(pts) if (p[0] - pts[i - 1][0]) * (pts[(i + 1) % len(pts)][1] - p[1])
               != (p[1] - pts[i - 1][1]) * (pts[(i + 1) % len(pts)][0] - p[0])] if len(pts) > 2 else pts
        if len(pts) < 3:
            continue
        out += 'M%d %dl' % pts[0]
        nums = [n for a, b in zip(pts, pts[1:]) for n in (b[0] - a[0], b[1] - a[1])]
        out += ''.join(('' if i == 0 or n < 0 else ' ') + str(n) for i, n in enumerate(nums)) + 'z'
    return out


def countries(file):
    for f in json.load(open(file, encoding='utf-8'))['features']:
        p, g = f['properties'], f['geometry']
        cc = PART_OF.get(p['NAME'], p['ISO_A2_EH'])
        if len(cc) == 2 and cc.isalpha() and cc != 'AQ':
            yield cc, [g['coordinates']] if g['type'] == 'Polygon' else g['coordinates']


rings = {}
for cc, polys in countries(sys.argv[1]):
    rings.setdefault(cc, []).extend(part for poly in polys for ring in poly for part in cut(ring))
land = {cc: path(r) for cc, r in sorted(rings.items())}
land = {cc: d for cc, d in land.items() if d}

size = lambda ring: abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:])))
dot = {}
for cc, polys in countries(sys.argv[2]):
    if cc not in land:
        ring = max((poly[0] for poly in polys), key=size)
        xs, ys = [p[0] for p in ring], [p[1] for p in ring]
        dot[cc] = list(point((min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2))

with open(sys.argv[3], 'w') as f:
    json.dump({'size': [W, H], 'land': land, 'dot': dict(sorted(dot.items()))}, f, separators=(',', ':'))
    f.write('\n')
print(f'{len(land)} countries, {len(dot)} dots, {W} x {H}')
