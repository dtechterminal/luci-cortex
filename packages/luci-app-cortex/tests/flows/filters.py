#!/usr/bin/env python3
"""filters.py <work dir>: the recorder's filters against its counts.

What a filter offers must be what it gives: for each value in the answer of
counts, a query for that value has as many flows as was counted, and a query
for all but that value ("not") has the others, in Live and in History, alone
and with another filter on. The recorder is the real one
(bench/recorder.c)."""
import json, os, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

work, bench = Path(sys.argv[1]), Path(__file__).resolve().parent / 'bench'
ARG = {'source': 'src', 'destination': 'dst', 'site': 'dst', 'country': 'country', 'protocol': 'proto', 'port': 'ports',
       'result': 'filter', 'policy': 'policy', 'direction': 'direction', 'hostname': 'hosts',
       'src_device': 'src_device', 'dst_device': 'dst_device', 'src_mac': 'src_mac', 'dst_mac': 'dst_mac', 'dst_ip': 'dst_ip', 'src_port': 'src_ports',
       'src_country': 'src_country', 'dst_country': 'dst_country', 'in': 'in', 'out': 'out', 'app': 'app'}


def ask(method, args):
    r = subprocess.run([work / 'recorder', bench / 'connections.tsv', method, json.dumps(args)], capture_output=True, text=True,
                       env=dict(os.environ, FLOWS_MODE='all'), check=True)
    return json.loads(r.stdout)


def one(job):
    live, base, col, value, n, total = job
    v = '=' + value if col == 'site' and not value.replace('.', '').isdigit() and ':' not in value else value
    got = ask('live' if live else 'query', {**base, ARG[col]: v, 'limit': 1})['total']
    if got == n and n % 3 == 1:     # a third of them: the same the other way round
        rest = ask('live' if live else 'query', {**base, ARG[col]: v, 'not': ARG[col], 'limit': 1})['total']
        if rest != total - n:
            return f'{"live" if live else "query"} {base} all but {col}={value}: {total} without {n}, got {rest}'
    return None if got == n else f'{"live" if live else "query"} {base} {col}={value}: counted {n}, got {got}'


jobs = []
for live in (False, True):
    for base in ({}, {'direction': 'incoming'}, {'country': 'US'}, {'proto': 'udp'}):
        counts = ask('counts', {**base, 'live': live, 'limit': 250})
        for col, arg in ARG.items():
            # hosts asks for endings: a name that ends another one counts there too
            if arg in base or col == 'hostname':
                continue
            values = {k: n for k, n in counts.get(col, {}).items() if k != '_rest'}
            if not base and not values and not (live and col in ('policy',)):
                sys.exit(f'FAILED nothing counted for {col}')
            jobs += [(live, base, col, k, n, counts['total']) for k, n in values.items()]
with ThreadPoolExecutor(os.cpu_count()) as pool:
    bad = [b for b in pool.map(one, jobs) if b]
print('\n'.join(['FAILED ' + b for b in bad] + [f'recorder filters: {len(jobs) - len(bad)} passed, {len(bad)} failed']))
sys.exit(1 if bad or len(jobs) < 200 else 0)
