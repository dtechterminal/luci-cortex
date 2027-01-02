// Host test of cortex/apps.js: every icon of the list of applications is there,
// none is left over, and what has none gets a tile; which traffic is an application.
// node apps.js path/to/cortex
'use strict';
const fs = require('fs'), dir = process.argv[2], file = (n) => fs.readFileSync(`${dir}/${n}`, 'utf8');
const ok = (c, w, x) => { if (!c) { console.log('FAIL', w, x ?? ''); process.exitCode = 1; } };
const list = JSON.parse(file('applications.json')), svg = file('appicons.svg');
const keys = new Set(list.map((x) => x.i).filter(Boolean)), have = new Set([ ...svg.matchAll(/<symbol id="a-([^"]+)"/g) ].map((m) => m[1]));

ok([ ...keys ].every((k) => have.has(k)), 'an icon is missing: run tools/gen-appicons.py', [ ...keys ].filter((k) => !have.has(k)));
ok([ ...have ].every((k) => keys.has(k)), 'an icon that nobody uses', [ ...have ].filter((k) => !keys.has(k)));
ok(svg.length < 130000, 'the icons stay small', svg.length);
ok(!/<(script|image|foreignObject)|href=|url\(/i.test(svg), 'only shapes');

const E = (tag, a, kids) => ({ tag, a, kids }), made = (tag, a) => ({ tag, a, kids: [], appendChild(k) { this.kids.push(k); } });
const load = (name, args) => new Function(...Object.keys(args), file(name))(...Object.values(args));
const apps = load('apps.js', { baseclass: { extend: (o) => o }, data: { icon: (n) => n, svgEl: made }, E, _: (s) => s,
	L: { resource: (p) => `/r/${p}`, env: { resource_version: '1' }, Request: { get: async () => ({ ok: true, json: () => list }) } } });
apps.load().then(() => {
	ok(apps.of('rr1.googlevideo.com') == 'YouTube' && apps.of('www.example.net') == null && apps.of('notnetflix.com') == null, 'the application of a name');
	ok(apps.icon('YouTube', 24).kids[0].a.href.endsWith('#a-youtube'), 'its icon');
	ok(apps.icon('Zee5').a.class == 'u-appi letter' && apps.icon('Zee5').kids[0] == 'Z' && apps.icon('Zee5').a.style == apps.icon('Zee5').a.style, 'a tile with a letter, always the same');
	ok(apps.icon('Never heard of').kids[0] == 'N' && apps.icon('').kids[0] == '?' && apps.icon(apps.OTHER).a.class == 'u-appi line', 'names outside the list');
	ok([ [ 'HTTPS', 'lock' ], [ 'HTTP', 'globe' ], [ 'SSH', 'square-terminal' ], [ 'WireGuard', 'shield' ], [ 'SIP', 'phone' ], [ 'what', 'box' ] ].every(([ n, i ]) => apps.kind(n).kids[0] == i), 'kinds of traffic');
});
const nlbw = load('nlbw.js', { baseclass: { extend: (o) => o }, fs: {}, L: {} });
ok(nlbw.isApp('TCP', 443) && nlbw.isApp('UDP', 443) && nlbw.isApp(6, 22), 'an application has a port');
ok(![ [ 'ICMP', 0 ], [ 'IP', 0 ], [ 'ICMPV6', 0 ], [ 'IGMP', 0 ], [ 'UDP', 5353 ], [ 'UDP', 53 ], [ 'UDP', 1900 ], [ 'TCP', 0 ] ].some((x) => nlbw.isApp(...x)), 'ping, names and addresses being asked for are none');
