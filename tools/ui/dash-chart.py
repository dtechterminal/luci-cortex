#!/usr/bin/env python3
"""The dashboard's Internet history chart, offline: screenshots and checks.

Nothing here talks to a router. Every request the browser makes is
answered inside Playwright (page.route) from this checkout and the demo
data of screenshots.py:
  - http://127.0.0.1:8765/luci-static/... from the package htdocs of this
    repo and luci-base's from an OpenWrt tree (luci.js, ui.js, ...);
  - /cgi-bin/luci/admin/dashboard: a minimal page shell (the theme's
    header is a ucode template and needs a router);
  - /ubus/: screenshots.fixture(), with the chart's own scenario below
    (rrdtool history, latency history, the hourly health check);
  - every other host, and anything not listed, is aborted. Nothing is
    ever forwarded, so a faked call cannot reach a real router.

The scenario is the one the owner reported: a quiet hour with one burst,
latency history that starts late and ends early, a gap in the counters,
WAN measured only in the previous hour and a WAN2 whose checks are all
older than the chart.

  python tools/ui/dash-chart.py shots --out DIR [--sizes desktop,phone] [--modes light,dark]
  python tools/ui/dash-chart.py check            # assertions on the chart, exit 1 on a failure

LUCI_BASE: luci-base's htdocs/luci-static/resources (default: found from
the OpenWrt tree next to this checkout, feeds/luci/modules/luci-base).
Needs Python with Playwright and Chromium.
"""
import argparse
import json
import math
import mimetypes
import os
from pathlib import Path
import re
import shlex
import sys
import time
import urllib.parse

HERE = Path(__file__).resolve().parent
TOP = HERE.parent.parent
sys.path.insert(0, str(HERE))
import screenshots as demo  # noqa: E402  (demo data only; its router code is not used)

BASE = 'http://127.0.0.1:8765'
PKG = TOP / 'packages'
ROOTS = {
    '/luci-static/resources/': [PKG / 'luci-app-cortex/htdocs/luci-static/resources',
                                PKG / 'luci-theme-cortex/htdocs/luci-static/resources'],
    '/luci-static/cortex/': [PKG / 'luci-theme-cortex/htdocs/luci-static/cortex'],
}
NOW = int(time.time())
HOUR = NOW - NOW % 3600


def luci_base():
    env = os.environ.get('LUCI_BASE')
    if env:
        return Path(env)
    d = TOP
    while d != d.parent:
        p = d / 'openwrt/feeds/luci/modules/luci-base/htdocs/luci-static/resources'
        if (p / 'luci.js').is_file():
            return p
        d = d.parent
    raise SystemExit('luci-base not found: set LUCI_BASE to its htdocs/luci-static/resources')


ROOTS['/luci-static/resources/'].append(luci_base())

SHELL = """<!DOCTYPE html>
<html lang="en" data-theme-default="">
<head>
<meta charset="utf-8"><title>G-2425G | Dashboard</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<script>
(function() {
	var root = document.documentElement, mq = window.matchMedia('(prefers-color-scheme: dark)');
	root.setAttribute('data-cx-mode', 'auto');
	root.setAttribute('data-darkmode', mq.matches ? 'true' : 'false');
})();
</script>
<link rel="stylesheet" href="/luci-static/cortex/cascade.css?v=dev">
<script>window.TR={};</script>
<script src="/luci-static/resources/cbi.js?v=dev"></script>
</head>
<body class="lang_en u-k-app u-frame-classic" data-page="admin-dashboard" data-media="/luci-static/cortex">
<script src="/luci-static/resources/luci.js?v=dev"></script>
<script>L = new LuCI(%(env)s);</script>
<main id="u-main"><div id="maincontent" class="container">
<div id="view"><div class="spinning">Loading view…</div>
<script>L.require('ui').then(function(ui) { ui.instantiateView('cortex/dashboard'); });</script>
</div></div></main>
</body>
</html>
"""
ENV = {'media': '/luci-static/cortex', 'resource': '/luci-static/resources', 'scriptname': '/cgi-bin/luci',
       'pathinfo': '/admin/dashboard', 'documentroot': '/www', 'requestpath': ['admin', 'dashboard'],
       'dispatchpath': ['admin', 'dashboard'], 'pollinterval': 5, 'ubuspath': '/ubus/',
       'sessionid': '0' * 32, 'token': '0' * 32,
       'nodespec': {'satisfied': True, 'action': {'type': 'view', 'path': 'cortex/dashboard'}},
       'apply_rollback': 90, 'apply_holdoff': 4, 'apply_timeout': 5, 'apply_display': 1.5, 'rollback_token': None}

# ---------------------------------------------------------------------------
# The scenario
# ---------------------------------------------------------------------------

SPANS = {'-1h': 3600, '-1d': 86400, '-1w': 7 * 86400, '-30d': 30 * 86400}


def rate(t, span):
    """(down, up) bytes/s: a quiet line, one burst at 70 %, and a gap at 25 % (None)."""
    x = (t - (NOW - span)) / span
    if 0.24 <= x < 0.29:
        return None
    r = demo.rnd(f'r{t}')
    down, up = 4000 + 3000 * r.random(), 1200 + 800 * r.random()
    burst = math.exp(-((x - 0.7) / 0.012) ** 2)
    return down + 1.15e6 * burst, up + 1.6e5 * burst


def rrd_fetch(argv):
    cf, start, res = argv[2], argv[argv.index('-s') + 1], int(argv[argv.index('-r') + 1])
    span = SPANS.get(start, 3600)
    lines = ['                     rx                tx', '']
    t0 = (NOW - span) // res * res
    for t in range(t0 + res, NOW // res * res + 1, res):
        v = rate(t, span)
        if v is None:
            lines.append(f'{t}: -nan -nan')
            continue
        d, u = v
        k = 1.6 if cf == 'MAX' else 1.0
        # the demo network's source is the LAN bridge: its rx is upload
        lines.append(f'{t}: {u * k:.10e} {d * k:.10e}')
    return {'code': 0, 'stdout': '\n'.join(lines) + '\n'}


def latency_history(args):
    tid = args.get('target')
    t = next((x for x in demo.LAT if x[0] == tid), demo.LAT[0])
    r = demo.rnd('h' + t[0])
    if args.get('range') == '1h':
        # a probe every 61 s, from 50 to 3 minutes ago
        pts, s = [], NOW - 3000
        while s < NOW - 180:
            pts.append([s, round(t[3] + r.gauss(0, 1.5), 1), round(t[3] - 2, 1), round(t[3] + 3, 1), 0])
            s += 61
        return {'target': t[0], 'range': '1h', 'step': 60, 'points': pts}
    return {'target': t[0], 'range': '24h', 'step': 300,
            'points': [[NOW - (288 - i) * 300, round(t[3] + r.gauss(0, 1.2), 1), None, None, 0] for i in range(288)]}


def health():
    wan = [[HOUR - h * 3600, None if h == 7 else round(14 + 3 * math.sin(h), 1)] for h in range(1, 24) if h not in (11, 12)]
    return {'wans': {'wan': wan, 'wan2': [[HOUR - 30 * 3600, None], [HOUR - 29 * 3600, 18.5]]}, 'now': NOW, 'target': 'Cloudflare'}


LOCAL = {('luci', 'getFeatures'): lambda a: {}, ('session', 'access'): lambda a: {'access': True},
         ('cortex.latency', 'icons'): lambda a: {}, ('iwinfo', 'countrylist'): lambda a: {'results': []},
         ('luci', 'getTimezones'): lambda a: {}, ('cortex.health', 'status'): lambda a: health(),
         ('cortex.latency', 'history'): latency_history,
         # the live point: the same quiet line as the history
         ('network.device', 'status'): lambda a: {'type': 'bridge', 'up': True, 'carrier': True, 'speed': '1000F',
                                                  'statistics': demo.stats(a.get('name', 'x'), 0.04, 0.012)}}


def answer(obj, method, args):
    if (obj, method) in LOCAL:
        return LOCAL[(obj, method)](args)
    if obj == 'file' and method == 'exec' and str(args.get('command', '')).endswith('/rrdtool'):
        return rrd_fetch(args.get('params') or [])
    if obj == 'uci' and method == 'get' and args.get('config') in demo.PASS_UCI:
        return {'values': {}}
    if obj == 'file' and method == 'read' and args.get('path') in demo.PASS_FILES:
        return {'data': ''}
    r = demo.fixture(obj, method, args)
    if r is demo.PASS:
        raise demo.Deny(f'{obj}.{method} (not answered offline)')
    return r


# ---------------------------------------------------------------------------
# Browser
# ---------------------------------------------------------------------------

def page(browser, size, mode, log, store=None):
    ctx = browser.new_context(viewport=demo.SIZES[size], device_scale_factor=2, color_scheme=mode,
                              is_mobile=size == 'phone', has_touch=size == 'phone')
    ctx.add_init_script('try { localStorage.clear(); sessionStorage.clear(); %s } catch (e) {}' %
                        ''.join(f'localStorage.setItem({json.dumps(k)}, {json.dumps(json.dumps(v))});'
                                for k, v in (store or {}).items()))

    def route(rt):
        req = rt.request
        u = urllib.parse.urlsplit(req.url)
        if f'{u.scheme}://{u.netloc}' != BASE:
            log['blocked'].add(u.hostname)
            return rt.abort()
        if u.path == '/cgi-bin/luci/admin/dashboard':
            return rt.fulfill(status=200, content_type='text/html', body=SHELL % {'env': json.dumps(ENV)})
        if u.path == '/ubus/' and req.method == 'POST':
            body = json.loads(req.post_data or 'null')
            calls = body if isinstance(body, list) else [body]
            out = []
            for c in calls:
                p = c.get('params') or []
                if c.get('method') == 'list':
                    out.append({'jsonrpc': '2.0', 'id': c.get('id'), 'result': {}})
                    continue
                try:
                    out.append({'jsonrpc': '2.0', 'id': c.get('id'), 'result': [0, answer(p[1], p[2], p[3] or {})]})
                except (demo.Deny, IndexError) as e:
                    log['denied'].add(str(e))
                    out.append({'jsonrpc': '2.0', 'id': c.get('id'), 'result': [6]})
            return rt.fulfill(status=200, content_type='application/json',
                              body=json.dumps(out if isinstance(body, list) else out[0]))
        if re.match(r'/cgi-bin/cgi-[a-z]+', u.path) and req.method == 'POST':
            form = urllib.parse.parse_qs(req.post_data or '')
            try:
                text, ctype = demo.cgi_exec(shlex.split(form.get('command', [''])[0]))
            except (demo.Deny, IndexError) as e:
                log['denied'].add(str(e))
                return rt.fulfill(status=403, body='denied')
            return rt.fulfill(status=200, content_type=ctype, body=text)
        if req.method == 'GET':
            for prefix, dirs in ROOTS.items():
                if u.path.startswith(prefix):
                    rel = u.path[len(prefix):]
                    for d in dirs:
                        f = (d / rel).resolve()
                        if f.is_file() and str(f).startswith(str(d.resolve())):
                            ct = mimetypes.guess_type(f.name)[0] or 'application/octet-stream'
                            return rt.fulfill(status=200, content_type=ct, body=f.read_bytes())
        log['missing'].add(f'{req.method} {u.path}')
        return rt.fulfill(status=404, body='not found')

    ctx.route('**/*', route)
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: log['errors'].append(str(e)))
    pg.goto(f'{BASE}/cgi-bin/luci/admin/dashboard', wait_until='domcontentloaded')
    pg.wait_for_selector('.u-chart-card .u-chart-wrap', timeout=30000)
    pg.wait_for_timeout(1500)
    return ctx, pg


def new_log():
    return {'blocked': set(), 'denied': set(), 'missing': set(), 'errors': []}


def report(log):
    print('blocked hosts:', sorted(h for h in log['blocked'] if h))
    print('denied calls:', sorted(log['denied']))
    print('page errors:', log['errors'][:5])


def shots(a):
    from playwright.sync_api import sync_playwright
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    log = new_log()
    with sync_playwright() as p:
        b = p.chromium.launch()
        try:
            for size in a.sizes.split(','):
                for mode in a.modes.split(','):
                    for rng in a.ranges.split(','):
                        ctx, pg = page(b, size, mode, log, {'cortex.dash.range': rng})
                        card = pg.locator('.u-chart-card')
                        name = f'{a.prefix}chart-{rng}-{size}-{mode}'
                        card.screenshot(path=str(out / f'{name}.png'))
                        if rng == '1h':
                            box = pg.locator('.u-chart-card .u-chart-wrap').bounding_box()
                            pg.mouse.move(box['x'] + box['width'] * 0.7, box['y'] + box['height'] * 0.4)
                            pg.wait_for_timeout(400)
                            card.screenshot(path=str(out / f'{name}-hover.png'))
                        print(name, 'ok', flush=True)
                        ctx.close()
        finally:
            b.close()
    report(log)


# the chart, read in the page
READ = """() => {
  const card = document.querySelector('.u-chart-card');
  const q = (s) => [...card.querySelectorAll(s)];
  const shown = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
  return {
    chips: q('.u-cx-legend .u-cx-chip').filter(shown).map((b) => b.innerText.replace(/\\s+/g, ' ').trim()),
    ticks: q('.u-chart-y:not(.u-chart-y2) > span').map((s) => s.textContent),
    strip: q('.u-chart-y2 > span').map((s) => s.textContent),
    curves: q('path.u-line').filter((p) => /C/.test(p.getAttribute('d'))).length,
    down: q('path.u-line.down').length,
    rows: q('.u-dhrow .u-dhlbl').filter(shown).map((s) => s.textContent),
    cells: q('.u-dhealth > i').map((i) => i.className),
    blank: q('.u-dhealth > i').filter((i) => { const c = getComputedStyle(i); return c.backgroundImage == 'none' && c.backgroundColor == 'rgba(0, 0, 0, 0)'; }).length,
    key: q('.u-dhkey').filter(shown).map((e) => e.innerText.replace(/\\s+/g, ' ').trim()),
  };
}"""


def check(a):
    from playwright.sync_api import sync_playwright
    log = new_log()
    bad = []

    def expect(ok, what):
        print(('ok   ' if ok else 'FAIL ') + what)
        if not ok:
            bad.append(what)

    with sync_playwright() as p:
        b = p.chromium.launch()
        try:
            for size in ('desktop', 'phone'):
                ctx, pg = page(b, size, 'light', log)
                r = pg.evaluate(READ)
                print(size, json.dumps(r))
                expect([c.split(' ')[0] for c in r['chips']] == ['Download', 'Upload', 'Latency'], f'{size}: labelled legend chips')
                expect(all(re.search(r'\d', c) for c in r['chips']), f'{size}: each legend chip has its value')
                expect(r['curves'] == 0, f'{size}: straight lines, no curves')
                nice = re.compile(r'^(0|(10|20|25|50|[1-9]|1\.5|2\.5|7\.5|[1-9]00|250|750|[1-9]0)( [KMG]?bps| ms))$')
                expect(r['ticks'] and all(nice.match(t) for t in r['ticks']), f'{size}: round axis ticks {r["ticks"]}')
                expect(len(r['strip']) == 2 and r['strip'][0].endswith(' ms') and r['strip'][1] == '0', f'{size}: latency strip with its own scale')
                expect(r['down'] >= 2, f'{size}: the counter gap breaks the download line')
                expect(r['rows'] == ['WAN'], f'{size}: only the WAN with checks in range is listed {r["rows"]}')
                expect(r['cells'] and not r['blank'], f'{size}: every health cell is drawn (no blank cell)')
                expect(bool(r['key']), f'{size}: the health line has a key')
                # toggling a legend chip hides its series
                pg.locator('.u-cx-legend .u-cx-chip').nth(2).click()
                pg.wait_for_timeout(200)
                expect(pg.evaluate("document.querySelectorAll('.u-chart-card path.u-line.lat').length") == 0, f'{size}: Latency chip hides the strip')
                ctx.close()
            # WiFi: no latency there, so no Latency chip
            ctx, pg = page(b, 'desktop', 'dark', log, {'cortex.dash.source-view': 'wifi'})
            r = pg.evaluate(READ)
            expect('Latency' not in ' '.join(r['chips']), 'wifi: no Latency chip without latency data')
            ctx.close()
        finally:
            b.close()
    report(log)
    # aborted in the browser: only the device and ISP pictures the live UI loads from ui.com
    expect(not [h for h in log['blocked'] if h and h not in demo.IMAGE_HOSTS], 'nothing but 127.0.0.1 and ui.com pictures was asked for (all aborted)')
    expect(not log['errors'], 'no page errors')
    if bad:
        raise SystemExit(f'{len(bad)} check(s) failed')


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    sub = ap.add_subparsers(dest='cmd', required=True)
    s = sub.add_parser('shots')
    s.add_argument('--out', required=True)
    s.add_argument('--prefix', default='')
    s.add_argument('--sizes', default='desktop,phone')
    s.add_argument('--modes', default='light,dark')
    s.add_argument('--ranges', default='1h,1d')
    sub.add_parser('check')
    a = ap.parse_args()
    (shots if a.cmd == 'shots' else check)(a)


if __name__ == '__main__':
    main()
