#!/usr/bin/env python3
"""Build the SVG icon sprite from a lucide-static checkout (ISC licence).

usage: mksprite.py <lucide-static>/icons <out.svg> [<out2.svg> ...]

Each icon becomes <symbol id="i-NAME">; pages draw it with
<svg class="cx-icon"><use href="icons.svg#i-NAME"/></svg>, and the stroke
attributes come from the sprite so CSS only has to set the size and colour.
"""
import re
import sys
from pathlib import Path

ICONS = """
layout-dashboard users network activity settings layers blocks ethernet-port
cable shield shield-check chart-line chart-spline log-out puzzle sun moon
monitor menu x chevron-right chevron-down chevron-left search wifi wifi-off
router globe cpu memory-stick hard-drive clock arrow-down arrow-up laptop
smartphone monitor-smartphone server circle-check triangle-alert info user
lock refresh-cw external-link filter plug gauge box package circle-help house
earth ellipsis-vertical circle-x radio signal thermometer hourglass zap
plug-zap unplug tablet-smartphone circle
""".split()

src = Path(sys.argv[1])
out = ['<svg xmlns="http://www.w3.org/2000/svg">',
       '<!-- Icons: Lucide (https://lucide.dev), ISC License, '
       'Copyright (c) Lucide Icons and Contributors -->']
for name in ICONS:
    text = (src / f'{name}.svg').read_text()
    body = re.search(r'<svg[^>]*>(.*)</svg>', text, re.S).group(1)
    body = re.sub(r'<!--.*?-->', '', body, flags=re.S)
    body = re.sub(r'\s+', ' ', body).replace('> <', '><').strip()
    out.append(f'<symbol id="i-{name}" viewBox="0 0 24 24" fill="none" '
               f'stroke="currentColor" stroke-width="2" stroke-linecap="round" '
               f'stroke-linejoin="round">{body}</symbol>')
out.append('</svg>')
for dst in sys.argv[2:]:
    Path(dst).write_text('\n'.join(out) + '\n')
