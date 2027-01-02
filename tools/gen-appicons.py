#!/usr/bin/env python3
"""The icons of applications: cortex/appicons.svg, one symbol for each key "i" of
cortex/applications.json (the only list of applications).

  tools/gen-appicons.py SIMPLE_ICONS BOOTSTRAP_ICONS   (two unpacked npm packages,
  the versions below; https://registry.npmjs.org/<name>/-/<name>-<version>.tgz)

A key is a Simple Icons slug, in its brand's colour. What Simple Icons does not
have comes from Bootstrap Icons under the name and colour in BOOTSTRAP. An
application without a key gets a tile with its first letter (cortex/apps.js).
Each icon is a tile in the brand's colour with the mark in white, or in black on
a bright one, so that it can be read on a light and on a dark page.
"""
import json, os, re, sys

SIMPLE, BOOTSTRAP_V = '16.42.0', '1.13.2'
BOOTSTRAP = {'microsoft': '0067b8', 'windows': '0078d4', 'microsoft-teams': '5059c9', 'amazon': 'ff9900', 'alexa': '00a7ce', 'linkedin': '0a66c2',
             'slack': '4a154b', 'openai': '0d0d0d', 'bing': '0c8484', 'xbox': '107c10', 'nintendo-switch': 'e60012'}
HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RES = f'{HERE}/packages/luci-app-cortex/htdocs/luci-static/resources/cortex'


def version(top, want):
    have = json.load(open(f'{top}/package.json'))['version']
    if have != want:
        sys.exit(f'{top}: version {have}, not {want}')


def light(colour):
    r, g, b = (int(colour[i:i + 2], 16) / 255 for i in (0, 2, 4))
    return .299 * r + .587 * g + .114 * b


def main(simple, bootstrap):
    version(simple, SIMPLE)
    version(bootstrap, BOOTSTRAP_V)
    data = json.load(open(f'{simple}/data/simple-icons.json'))
    colours = {x.get('slug') or re.sub('[^a-z0-9]', '', x['title'].lower()): x['hex'] for x in (data if isinstance(data, list) else data['icons'])}
    out = []
    for key in sorted({x['i'] for x in json.load(open(f'{RES}/applications.json')) if 'i' in x}):
        boot = key in BOOTSTRAP
        file = f'{bootstrap}/icons/{key}.svg' if boot else f'{simple}/icons/{key}.svg'
        if not os.path.exists(file):
            sys.exit(f'no icon "{key}"')
        text = open(file).read()
        size, colour = (16, BOOTSTRAP[key]) if boot else (24, colours[key].lower())
        box = re.search(r'viewBox="0 0 (\d+) (\d+)"', text)
        if not box or {int(box[1]), int(box[2])} != {size}:
            sys.exit(f'{file}: another size')
        paths = re.findall(r'<path[^>]*?\sd="([^"]+)"', text)
        lum, rule = light(colour), ' fill-rule="evenodd"' if 'evenodd' in text else ''
        edge = ' stroke="#fff" stroke-opacity=".2"' if lum < .22 else ' stroke="#000" stroke-opacity=".2"' if lum > .9 else ''
        out.append(f'<symbol id="a-{key}" viewBox="0 0 32 32"><rect x=".5" y=".5" width="31" height="31" rx="7" fill="#{colour}"{edge}/>'
                   f'<path fill="#{"111" if lum > .72 else "fff"}"{rule} transform="translate(6.4 6.4)scale({19.2 / size:g})" d="{"".join(paths)}"/></symbol>')
    with open(f'{RES}/appicons.svg', 'w') as f:
        f.write('<svg xmlns="http://www.w3.org/2000/svg">\n<!-- made by tools/gen-appicons.py from the list of applications. '
                f'Simple Icons {SIMPLE} (https://simpleicons.org), CC0 1.0; {", ".join(sorted(k for k in BOOTSTRAP if f"a-{k}" + chr(34) in "".join(out)))}: '
                f'Bootstrap Icons {BOOTSTRAP_V} (https://icons.getbootstrap.com), MIT License, Copyright (c) 2019-2024 The Bootstrap Authors. '
                'The marks belong to their owners and only name what a connection goes to. -->\n' + '\n'.join(out) + '\n</svg>\n')
    print(len(out), 'icons,', os.path.getsize(f'{RES}/appicons.svg'), 'bytes')


main(*sys.argv[1:])
