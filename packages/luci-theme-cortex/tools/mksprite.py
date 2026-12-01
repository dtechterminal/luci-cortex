#!/usr/bin/env python3
"""Build the SVG icon sprite: a Lucide subset (ISC licence) plus our own
device glyphs.

usage: mksprite.py <lucide-static>/icons <out.svg>

Each icon becomes <symbol id="i-NAME">, each device glyph <symbol id="d-NAME">.
Pages draw one with <svg class="cx-icon"><use href="icons.svg#i-NAME"/></svg>.
The symbols carry no stroke attributes: stroke colour, width and caps come
from CSS (`.cx-icon` in cascade.css), so the rail can draw them at 1.25 px
and buttons at 1.5 px from the same sprite.
"""
import re
import sys
from pathlib import Path

ICONS = """
gauge waypoints router monitor-smartphone ethernet-port chart-column settings
scroll-text layout-grid wifi wifi-off network globe lock shield chart-line
layers server-cog activity puzzle circle-user-round sun moon monitor x
chevron-right chevron-down chevron-left chevron-up panel-left-close
panel-left-open search info triangle-alert circle-check circle-x arrow-down
arrow-up plug ellipsis refresh-cw power log-out list-filter columns-3 zoom-in
zoom-out scan chart-no-axes-column users cable clock cpu memory-stick ban
unplug pin external-link check plus menu hard-drive
""".split()

# Our own device glyphs, drawn on the same 24 px grid with the same stroke
# conventions as Lucide so they sit next to it. Not derived from any vendor
# artwork.
GLYPHS = {
    # this box: a low horizontal ONT/router with a status LED row
    'gateway': '<rect x="2" y="8" width="20" height="9" rx="2"/>'
               '<path d="M6 12.5h.01M9 12.5h.01M12 12.5h.01"/><path d="M15 12.5h3"/>'
               '<path d="M5 17v2M19 17v2"/>',
    # any other router (the upstream gateway)
    'router': '<rect x="3" y="12" width="18" height="8" rx="2"/>'
              '<path d="M7 12 5.5 5M17 12l1.5-7"/><path d="M7 16h.01M10 16h.01M14 16h3"/>',
    'switch': '<rect x="2" y="7" width="20" height="10" rx="1.5"/>'
              '<path d="M5.5 11h2v2h-2zM9.5 11h2v2h-2zM13.5 11h2v2h-2z"/><path d="M18 12h.01"/>',
    'ap': '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5.5"/><path d="M12 12h.01"/>',
    'laptop': '<rect x="5" y="5" width="14" height="10" rx="1"/><path d="M2.5 18.5h19"/><path d="M5 15l-2.5 3.5M19 15l2.5 3.5"/>',
    'phone': '<rect x="7" y="2.5" width="10" height="19" rx="2"/><path d="M11 18.5h2"/>',
    'tablet': '<rect x="4.5" y="3" width="15" height="18" rx="2"/><path d="M11 18h2"/>',
    'tv': '<rect x="2" y="4" width="20" height="13" rx="1.5"/><path d="M8 21h8M12 17v4"/>',
    'server': '<rect x="4" y="3" width="16" height="8" rx="1.5"/><rect x="4" y="13" width="16" height="8" rx="1.5"/>'
              '<path d="M8 7h.01M8 17h.01"/>',
    'generic': '<rect x="4" y="4" width="16" height="16" rx="3"/><circle cx="12" cy="12" r="3"/>',
    'cloud': '<path d="M7 18.5a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 17.8 9.1 4.5 4.5 0 0 1 17.5 18.5z"/>',
}

src = Path(sys.argv[1])
out = ['<svg xmlns="http://www.w3.org/2000/svg">',
       '<!-- i-*: Lucide (https://lucide.dev), ISC License, '
       'Copyright (c) Lucide Icons and Contributors. d-*: Cortex, Apache-2.0 -->']
for name in ICONS:
    text = (src / f'{name}.svg').read_text()
    body = re.search(r'<svg[^>]*>(.*)</svg>', text, re.S).group(1)
    body = re.sub(r'<!--.*?-->', '', body, flags=re.S)
    body = re.sub(r'\s+', ' ', body).replace('> <', '><').replace(' />', '/>').strip()
    out.append(f'<symbol id="i-{name}" viewBox="0 0 24 24">{body}</symbol>')
for name, body in GLYPHS.items():
    out.append(f'<symbol id="d-{name}" viewBox="0 0 24 24">{body}</symbol>')
out.append('</svg>')
for dst in sys.argv[2:]:
    Path(dst).write_text('\n'.join(out) + '\n')
