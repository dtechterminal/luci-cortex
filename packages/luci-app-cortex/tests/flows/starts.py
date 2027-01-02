#!/usr/bin/env python3
"""starts.py <work dir>: when a connection began, as the real recorder says it
(bench/recorder.c): "start" when it saw that, else "before", the time it was
first seen; never neither, never a time of its own making. Then what goes by
that time: the time filter, the chart, the oldest record."""
import importlib.util, os, sys
from pathlib import Path

here = Path(__file__).resolve().parent
lines = [l.split('\t') for l in (here / 'bench/connections.tsv').read_text().splitlines() if l[:1] in 'LHD' and '\t' in l]
OPEN = {l[5] for l in lines if l[0] in 'LD'}        # by their source ports
FOUND = {l[5] for l in lines if l[0] == 'D'}
checks = failed = 0


def recorder(mode, ring=4096, **env):
    os.environ.update(env)
    spec = importlib.util.spec_from_file_location('news', here / 'news.py')
    text = spec.loader.get_data(spec.origin).decode().split('\njobs = ')[0]     # its Recorder, not its run
    names = {'__file__': str(here / 'news.py')}
    exec(compile(text, spec.origin, 'exec'), names)
    r = names['Recorder'](mode, ring)
    for k in env:
        del os.environ[k]
    return r


def ok(good, what, got=None):
    global checks, failed
    checks += 1
    if not good:
        failed += 1
        print(f'FAILED {what}: {got}')


def port(f): return str(f['sport'])
def split(flows): return {port(f) for f in flows if 'start' in f}, {port(f) for f in flows if 'before' in f}
def one(flows, p): return next(f for f in flows if port(f) == p)


def sane(flows, what):
    bad = [f for f in flows if ('start' in f) == ('before' in f) or ('dur' in f and 'before' in f)]
    ok(not bad, f'{what}: a start or a "before", and no duration of an unknown start', bad[:1])


def live(r, **more): return r.call('live', limit=500, **more)['flows']


# only what is blocked is recorded: the open connections are known from the first look on
r = recorder('blocked')
r.call('watch', id='0', on=True)
a = live(r, watch='0')
sane(a, 'Live')
ok(split(a) == (set(), OPEN), 'Live, blocked only: all were open before', split(a))
r.wait(60000)
r.do(open=['tcp', '192.0.2.10', '45001', '198.51.100.11', '443'])
r.do(read=True)
b = live(r)
ok(split(b) == ({'45001'}, OPEN), 'then a new one has its start', split(b))
ok(all(one(b, p)['before'] == one(a, p)['before'] for p in OPEN), 'a minute later the others say the same')
r.call('watch', id='1', on=True)
ok(one(live(r, watch='1'), '40001')['before'] == one(a, '40001')['before'], 'a second page too')
# all traffic from now on: the history knows what the pages knew
r.call('set_mode', mode='all')
h = r.call('query')['flows']
sane(h, 'History')
h = [f for f in h if f['result'] == 'allowed']
ok(split(h) == ({'45001'}, OPEN) and one(h, '40001')['before'] == one(a, '40001')['before'], 'recording goes on with it', split(h))
r.do(close='40001')
r.do(close='45001')
r.do(read=True)
h = r.call('query')['flows']
x, y = one(h, '40001'), one(h, '45001')
ok('end' in x and 'dur' not in x and y['dur'] == y['end'] - y['start'], 'they end', [x, y])
# the clock is set: the page is told to ask again, once
r.call('query', watch='1')
r.do(day=86400)
r.do(close='40002')
r.do(read=True)
e = [e for e in r.wait(2000) if e['watch'] == '1']
ok(e and e[-1].get('again'), 'the clock was set: the page asks again', e)
n = r.call('query', watch='1')['flows']
ok(one(n, '40001')['before'] - x['before'] == 86400, 'and every time is right')
r.do(close='40003')
r.do(read=True)
ok(not any(e.get('again') for e in r.wait(2000) if e['watch'] == '1'), 'only once')

# those that the recorder finds as it starts
r = recorder('all', FLOWS_FOUND='1')
s = r.call('status')
q = r.call('query')['flows']
sane(q, 'History')
ok(split(q)[1] == FOUND and all(one(q, p)['before'] == s['since'] for p in FOUND), 'found at the start: before then', split(q)[1] ^ FOUND)
ok(s['oldest'] == s['since'], 'the oldest record', s)
t = r.call('query', since=s['since'], before=s['since'] + 1)['flows']
ok(split(t)[1] == FOUND, 'the time filter takes them where they are shown', len(t))
ok(not split(r.call('query', since=s['since'] + 1)['flows'])[1], 'and not later')
c = r.call('counts', since=s['since'] - 60, step=60)
if 'bars' in c:     # a recorder that counts by time
    ok(sum(c['bars']['allowed'] + c['bars']['blocked']) == c['total'] - len(FOUND) and not c['bars']['allowed'][1], 'the chart has no peak of them', c['bars']['allowed'][:3])

# a long one whose record is gone from a full memory: its start is still known
r = recorder('all', ring=256)
first = r.call('status')['now']
r.do(open=['tcp', '192.0.2.10', '46000', '198.51.100.11', '443'])
r.do(read=True)
r.wait(600000)
for i in range(300):
    r.do(open=['tcp', '192.0.2.10', str(47000 + i), '198.51.100.11', '80'])
r.do(read=True)
r.do(close='46000')
r.do(read=True)
f = one(r.call('query')['flows'], '46000')
ok(abs(f.get('start', 0) - first) < 3 and f['dur'] >= 599, 'a long one that outlived its record', f)
for i in range(255):
    r.do(open=['tcp', '192.0.2.10', str(48000 + i), '198.51.100.11', '80'])
r.do(read=True)
ok(r.call('status')['oldest'] - first > 590, 'it does not make the memory look longer', r.call('status')['oldest'] - first)
# ended without anybody having heard of its start
r.do(open=['tcp', '192.0.2.10', '49000', '198.51.100.11', '443'])
r.do(lose=True)
r.do(read=True)
r.do(close='49000')
r.do(read=True)
f = one(r.call('query')['flows'], '49000')
ok('before' in f and f['end'] == f['before'] and 'dur' not in f, 'only its end was heard of', f)

print(f'recorder starts: {checks - failed} passed, {failed} failed')
sys.exit(1 if failed else 0)
