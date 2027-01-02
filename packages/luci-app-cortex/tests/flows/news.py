#!/usr/bin/env python3
"""news.py <work dir> [seconds] [seed]: what the recorder tells the open pages,
against what it answers.

Pages with filters of all kinds follow made-up connections, in History and in
Live. Each asks once and then only takes the news. After every message its
rows, its total and its counts must be those of a fresh question with the same
filters: no gap, nothing twice, and the filters mean the same for both.
Connections open and close while the kernel's list is read, messages get lost,
records run out of the memory, several pages are open at once. The recorder
is the real one (bench/recorder.c serve)."""
import json, os, random, subprocess, sys, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

work, bench = Path(sys.argv[1]), Path(__file__).resolve().parent / 'bench'
SECONDS, SEED = float(sys.argv[2]) if len(sys.argv) > 2 else 8, int(sys.argv[3]) if len(sys.argv) > 3 else 1
SRC = ['192.0.2.10', '192.0.2.11', '192.0.2.14', '2001:db8:1::10', '198.51.100.77', '203.0.113.99', '203.0.113.5']
DST = ['198.51.100.10', '198.51.100.11', '198.51.100.17', '203.0.113.34', '203.0.113.82', '192.0.2.10', '192.0.2.1', '198.51.100.77']
DST6 = ['2001:db8:f00::11', '2001:db8:f01::22', '2001:db8:1::10']
NAMES = ['www.example.net', 'store.ui.com', 'bbc.co.uk', 'a.example.org', 'www.youtube.com']
FILTERS = {'direction': ['incoming', 'outgoing', 'internal', 'incoming,outgoing'], 'country': ['US', 'SE', 'GB,US', 'unknown'], 'proto': ['tcp', 'udp', 'icmp'],
           'ports': ['443', '53,80', '22'], 'src': ['192.0.2.10', '192.0.2.11,2001:db8:1::10'], 'dst': ['=www.youtube.com', 'example', '198.51.100.11,ui.com', '203.0.113'],
           'hosts': ['.example.net', '.ui.com,.co.uk'], 'search': ['example', '443', '192.0.2.1', 'udp', 'Forw'], 'policy': ['Block IoT'], 'filter': ['blocked', 'allowed'],
           'src_device': ['02:00:5e:00:00:10', '02:00:5e:00:00:11,192.0.2.1'], 'dst_mac': ['02:00:5e:00:00:10'], 'dst_ip': ['198.51.100.11,192.0.2.10'],
           'src_country': ['US'], 'dst_country': ['GB,unknown'], 'in': ['br-lan', 'pppoe-wan\n-'], 'out': ['pppoe-wan'], 'app': ['YouTube', 'YouTube\nBBC'],
           'not': ['proto,ports', 'src_device,in,app', 'dst,country,direction,dst_country', 'search,policy,src']}
COLS = ['source', 'country', 'protocol', 'port', 'result', 'policy', 'direction', 'hostname', 'site',
        'src_device', 'dst_device', 'src_mac', 'dst_mac', 'dst_ip', 'src_country', 'dst_country', 'in', 'out', 'app', 'client']


class Recorder:
    def __init__(self, mode, ring):
        self.p = subprocess.Popen([work / 'recorder', bench / 'connections.tsv', 'serve'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
                                  env=dict(os.environ, FLOWS_MODE=mode, FLOWS_RING=str(ring), ASAN_OPTIONS='detect_leaks=0'))

    def do(self, **o):
        self.p.stdin.write(json.dumps(o) + '\n')
        self.p.stdin.flush()

    def call(self, method, **args):
        self.do(call=[method, args])
        return json.loads(self.p.stdout.readline())['reply']

    def wait(self, ms):
        """time goes by: -> the news"""
        self.do(ms=ms)
        out = []
        while 'now' not in (o := json.loads(self.p.stdout.readline())):
            out.append(o['flows'])
        return out


class Page:
    def __init__(self, r, name, live, filters):
        self.r, self.name, self.live, self.filters = r, name, live, filters
        self.ask()

    def question(self, **more):
        return self.r.call('live' if self.live else 'query', **self.filters, counts=250, **more)

    def ask(self):
        a = self.question(watch=self.name)
        self.ver, self.total, self.stale, self.missed = a['ver'], a['total'], False, False
        self.rows = {f['i']: f for f in a['flows']}
        self.more = a['has_more']
        self.counts = {c: dict(a['counts'][c]) for c in COLS}

    def next(self):
        """a further page of the list"""
        for f in self.r.call('query', **self.filters, watch=self.name, offset=len(self.rows))['flows']:
            self.rows.setdefault(f['i'], f)

    def take(self, e):
        """-> False: a gap, or the recorder says to ask again"""
        if e['from'] != self.ver or e.get('again') or e.get('more'):
            return False
        self.ver = e['ver']
        self.stale |= e.get('stale', False)
        low = min(self.rows, default=0) if self.more else 0
        for i in e.get('gone', []):
            self.rows.pop(i, None)
        for f in e['flows']:
            if self.live or f['i'] >= low:
                self.rows[f['i']] = f
        ends = e.get('ends', [])
        for i, dur in zip(ends[::2], ends[1::2]):
            if i in self.rows:
                f = self.rows[i]
                f.update({'dur': dur, 'end': f['start'] + dur} if 'start' in f else {'end': f['before'] + dur})
        if not self.live:
            self.rows = {i: f for i, f in self.rows.items() if i >= e['first']}
        self.total += e.get('total', 0)
        for c, d in ((c, d) for c, d in e.get('counts', {}).items() if c in COLS):
            for k, n in d.items():
                self.counts[c][k] = self.counts[c].get(k, 0) + n
        return True

    def wrong(self):
        a = self.question()
        if self.total != a['total']:
            return f'total {self.total}, asked {a["total"]}'
        for c in COLS:
            mine = {k: n for k, n in self.counts[c].items() if n}
            if mine != a['counts'][c]:
                return f'{c}: {sorted(mine.items() ^ a["counts"][c].items())}'
        want = {f['i']: f for f in a['flows']}
        mine = self.rows
        if self.live and (self.more or a['has_more']):      # more than one answer holds: what both have
            want, mine = ({i: f for i, f in x.items() if i in y} for x, y in ((want, mine), (mine, want)))
        elif a['has_more']:
            low = min(want)
            mine = {i: f for i, f in mine.items() if i >= low}
        if mine != want:
            i = next(i for i in mine.keys() | want.keys() if mine.get(i) != want.get(i))
            return f'row {i}: {mine.get(i)}, asked {want.get(i)}'
        return None


def run(job):
    seed, mode, ring, names = job
    rnd, r = random.Random(seed), Recorder(mode, ring)
    port, open_, pages, seen = 1024, [], [], {'messages': 0, 'asked again': 0, 'compared': 0}

    def what():
        nonlocal port
        x = rnd.random()
        if x < .45:
            port = port + 1 if port < 65000 else 1024
            src = rnd.choice(SRC)
            dst = rnd.choice(DST6 if ':' in src else DST)
            c = [rnd.choice(['tcp', 'tcp', 'udp', 'icmp']), src, str(port), dst, rnd.choice(['443', '443', '80', '22', '51820'])]
            open_.append(c)
            return [{'open': c}] + ([{'read': True}] * (rnd.random() < .5) + [{'hello': [c[1], c[2], c[3], name()]}] if c[0] == 'tcp' and c[4] == '443' and rnd.random() < .6 else [])
        if x < .8 and open_:
            return [{'close': open_.pop(rnd.randrange(len(open_)))[2]}]
        if x < .9:
            return [{'blocked': f'{rnd.choice(["flows drop Block IoT", "reject wan forward", "drop wan in"])}: IN={rnd.choice(["br-lan", "pppoe-wan"])} OUT= SRC={rnd.choice(SRC[:3])} DST={rnd.choice(DST)} PROTO=TCP SPT={rnd.randrange(1024, 9999)} DPT=443'}]
        if x < .93:
            return [{'dns': [rnd.choice(DST + DST6), name()]}]
        return [{'read': True}]

    def name():
        return f'h{rnd.randrange(names)}.example.net' if names and rnd.random() < .5 else rnd.choice(NAMES)

    def page(k):
        f = {a: rnd.choice(FILTERS[a]) for a in rnd.sample(list(FILTERS), rnd.choice([0, 0, 1, 1, 2, 3]))}
        live = rnd.random() < .5
        if live:            # the list changes while it is read
            r.do(meanwhile=[c for _ in range(rnd.randrange(8)) for c in what() if c.keys() & {'open', 'close'}])
        p = Page(r, str(k), live, f)
        for _ in range(rnd.randrange(3) if not live and p.more else 0):
            p.next()
        return p

    for k in range(rnd.randrange(1, 5)):
        r.call('watch', id=str(k), on=True)
        pages.append(page(k))
    end = time.time() + SECONDS
    while time.time() < end:
        for _ in range(rnd.choice([0, 1, 3, 20, 20, 60])):
            for c in what():
                r.do(**c)
        r.do(read=True)
        if rnd.random() < .01:
            r.do(lose=True)
            r.do(read=True)
        lost = rnd.random() < .02

        def news():
            for e in r.wait(1000):
                p = pages[int(e['watch'])]
                seen['messages'] += 1
                if lost:
                    p.missed = True     # it sees that with the next one
                elif p.take(e):
                    if p.missed:
                        sys.exit(f'seed {seed}: a gap was not seen')
                else:
                    p.ask()
                    seen['asked again'] += 1
        news()
        if lost:
            continue
        # a name that became known for an old connection shows when somebody asks
        for p in pages:
            if p.live:
                p.question()
        news()
        for p in pages:
            if p.missed:
                continue
            if bad := p.wrong():
                # a forgotten name: the next message says so
                if not p.stale and not names:
                    return f'seed {seed} {mode} {"live" if p.live else "history"} {p.filters}: {bad}', seen
                p.ask()
                seen['asked again'] += 1
            seen['compared'] += 1
        if rnd.random() < .05:
            k = rnd.randrange(len(pages))
            pages[k] = page(k)
    for k in range(len(pages)):
        r.call('watch', id=str(k), on=False)
    if r.call('status')['following']:
        return f'seed {seed}: still follows the connections without a page', seen
    r.p.stdin.close()
    return (None if r.p.wait() == 0 else f'seed {seed}: the recorder ended with {r.p.returncode}'), seen


jobs = [(SEED * 1000 + i, mode, ring, names) for i, (mode, ring, names) in
        enumerate([('all', 4096, 0), ('all', 256, 0), ('blocked', 4096, 0), ('all', 512, 5000)] * 3)]
with ThreadPoolExecutor(min(len(jobs), os.cpu_count())) as pool:
    done = list(pool.map(run, jobs))
bad = [b for b, _ in done if b]
sums = {k: sum(s[k] for _, s in done) for k in done[0][1]}
print('\n'.join(['FAILED ' + b for b in bad] + [f'recorder news: {sums["compared"]} comparisons, {len(bad)} failed ({sums["messages"]} messages, asked again {sums["asked again"]} times)']))
sys.exit(1 if bad or sums['compared'] < 1000 or sums['asked again'] * 4 > sums['messages'] else 0)
