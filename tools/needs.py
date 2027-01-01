#!/usr/bin/env python3
"""What Cortex needs of the firmware, as one level.

usage: needs.py [--list]

Reads the sources of every package here that installs without a restart (all
but the kernel modules) for what they use from outside: packages (DEPENDS),
ucode modules (import, require) and rpcd objects (rpc.declare, rpcObject).
Each has to be in packages/cortex-update/needs.tsv with the level of the
firmware that has it (LEVEL in /lib/cortex/base of DTTOS-wrt-main). Prints the
highest level in use; fails on a name the list does not have, so nobody has
to remember it. --list prints what is used, for the list.
"""
import os, re, sys

TOP = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LIST = os.path.join(TOP, 'packages/cortex-update/needs.tsv')


def sources():
    for d, dirs, files in os.walk(os.path.join(TOP, 'packages')):
        dirs[:] = [x for x in dirs if x not in ('tests', 'kmod-amneziawg', 'amneziawg-tools', 'cortex-amneziawg', 'cortex-tailscale')]
        for f in files:
            p = os.path.join(d, f)
            if f == 'Makefile' or re.search(r'\.(uc|ut|js|init|sh)$', f) or ('.' not in f and '/sbin/' in p):
                yield p, open(p, encoding='utf-8', errors='replace').read()


used, own = {}, {'package': set(), 'module': set(), 'object': set()}
for path, text in sources():
    rel = os.path.relpath(path, TOP)

    def use(kind, name):
        used.setdefault((kind, name), rel)

    if path.endswith('Makefile'):
        for m in re.finditer(r'^define Package/([a-z0-9-]+)\n(.*?)^endef', text, re.M | re.S):
            own['package'].add(m[1])
            if not m[1].startswith('kmod-'):
                for dep in re.findall(r'[+]([a-zA-Z0-9._-]+)', m[2]):
                    use('package', dep)
        for dep in re.findall(r'[+]([a-zA-Z0-9._-]+)', ' '.join(re.findall(r'^LUCI_DEPENDS:=((?:.*\\\n)*.*)', text, re.M))):
            use('package', dep)
        # a ucode module in C
        own['module'] |= {m.replace('/', '.') for m in re.findall(r'/(cortex/[a-z0-9_]+)\.so\b', text)}
    elif path.endswith('.js'):
        for name in re.findall(r"\bobject:\s*'([^']+)'", text):
            use('object', name)
    else:
        for name in re.findall(r"^\s*import\s[^;]*?\sfrom\s+'([^']+)'", text, re.M) + re.findall(r"\brequire\('([^']+)'\)", text):
            if not path.endswith('.ut') or '.' in name:  # a template's scripts are the browser's
                use('module', name)
        for name in re.findall(r"^return \{\s*'([a-z0-9._-]+)'\s*:", text, re.M):
            own['object'].add(name)
        for name in re.findall(r"\.publish\(\s*'([^']+)'", text):
            own['object'].add(name)
    m = re.search(r'/(?:files/lib|ucode)/(cortex/[a-z0-9_/]+)\.uc$', path)
    if m:
        own['module'].add(m[1].replace('/', '.'))

used = {k: v for k, v in used.items() if k[1] not in own[k[0]] and not (k[0] == 'package' and os.path.isdir(os.path.join(TOP, 'packages', k[1])))}
if '--list' in sys.argv:
    for (kind, name), rel in sorted(used.items()):
        print(kind, name, rel, sep='\t')
    sys.exit()

levels, bad = {}, 0
for line in open(LIST):
    if line.strip() and not line.startswith('#'):
        level, kind, name = line.rstrip('\n').split('\t')[:3]
        levels[kind, name] = int(level)
for (kind, name), rel in sorted(used.items()):
    if (kind, name) not in levels:
        bad = 1
        print(f'{rel} uses the {kind} {name}, which packages/cortex-update/needs.tsv does not have: '
              'add it with the level of the firmware that has it', file=sys.stderr)
if bad:
    sys.exit(1)
print(max([1] + [levels[k] for k in used]))
