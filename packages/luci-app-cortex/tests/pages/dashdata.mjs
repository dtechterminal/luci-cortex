/*
 * A busy home for the dashboard, on top of a router of routers.mjs: many
 * devices, a day, a week and a month of traffic, two Internet connections where
 * the model has them, latency with a bad quarter of an hour. Made up, and the
 * same numbers each time.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname } from 'node:path';

const NOW = () => Math.floor(Date.now() / 1000);
/* the day of each application, mostly in the evening */
const appHours = (d) => { const first = NOW() - 23 * 3600 - 1400; return { first, hours: Object.fromEntries(Object.entries(d.apps).map(([ name, n ]) => { const w = Array.from({ length: 24 }, (x, i) => first + (i + 1) * 3600 < d.since ? 0 : Math.max(0, rnd(name, i) - .35) * (.15 + Math.max(0, Math.sin((new Date((first + i * 3600) * 1000).getHours() - 9) / 15 * Math.PI)))), all = w.reduce((a, b) => a + b, 0) || 1; return [ name, w.map((v) => Math.round(v / all * n)) ]; })) }; };
/* a number of 0 to 1 that depends on its arguments alone */
const rnd = (...k) => { let h = 2166136261; for (const c of k.join('/')) h = Math.imul(h ^ c.charCodeAt(0), 16777619); h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); return ((h ^ h >>> 15) >>> 0) / 2 ** 32; };
const HOME = [ [ 'Desk PC', 'desktop', 'lan1' ], [ 'Living Room TV', 'tv', 'lan2' ], [ 'NAS', 'server', 'lan2' ], [ 'Anna\'s Phone', 'phone' ], [ 'Tablet', 'tablet' ], [ 'Work Laptop', 'laptop' ], [ 'Kitchen Speaker', 'speaker' ],
	[ 'Hall Camera', 'camera' ], [ 'Printer', 'printer', 'lan1' ], [ 'Ben\'s Phone', 'phone' ], [ 'Watch', 'watch' ], [ 'Games Console', 'console' ], [ 'Thermostat', 'iot' ], [ 'Bedroom TV', 'tv' ], [ 'Guest Phone', 'phone' ],
	[ 'Robot Cleaner', 'iot' ], [ 'Doorbell', 'camera' ], [ 'Old Laptop', 'laptop' ] ];
const mac = (i) => `02:00:5E:00:00:${(16 + i).toString(16).toUpperCase().padStart(2, '0')}`;
const STEP = { '1h': 60, '1d': 300, '1w': 2100, '30d': 9300 };
const SPAN = { '1h': 3600, '1d': 86400, '1w': 604800, '30d': 2592000 };
/* seconds ago since when the router has recorded: its last restart */
export const KEPT = { days: 3.4 };

/* bytes/s of a device at a time: quiet nights, and now and then something big */
function rate(dev, t, k) {
	const hour = (t / 3600 + 5.5) % 24, day = hour < 6 ? .08 : hour < 9 ? .4 : hour < 18 ? .5 : 1;
	const slot = Math.floor(t / 300), big = rnd(dev, slot >> 1, 'big') > .965 ? 9e6 * rnd(dev, slot, 'size') : 0;

	return ((rnd(dev, slot, k) ** 3 * 2.4e6 + 3e4) * day + big * (k ? .18 : 1)) * (k ? .22 : 1) * (.85 + .3 * rnd(dev, t, k));
}
const clients = (dev, t) => Math.round((/phy0-ap1/.test(dev) ? 1 : /phy0/.test(dev) ? 5 : 8) + 1.6 * Math.sin(t / 9000) + (rnd(dev, Math.floor(t / 1800), 'n') > .6 ? 1 : 0));

function rrd(file, af, from) {
	const range = from.slice(1), step = STEP[range], end = Math.floor(NOW() / step) * step, dev = /(?:interface|iwinfo)-([^/]+)\//.exec(file)?.[1];
	const one = /stations/.test(file), rows = [];

	for (let t = end - SPAN[range] + step; t <= end; t += step) {
		const known = t > NOW() - KEPT.days * 86400;
		rows.push(`${t}: ${!known ? (one ? 'nan' : 'nan nan') : one ? clients(dev, t).toExponential(3) : [ 0, 1 ].map((k) => (rate(dev, t, k) * (af == 'MAX' ? 2.2 + rnd(t, k) : 1)).toExponential(6)).join(' ')}`);
	}
	return `                 ${one ? 'value' : 'rx                  tx'}\n\n${rows.join('\n')}\n`;
}

/* latency: bad for a quarter of an hour, three hours ago */
function probes(id, span, step) {
	const out = [], base = { t1: 8, t2: 19, t3: 4 }[id] ?? 11;

	for (let t = Math.floor((NOW() - span) / step) * step; t < NOW(); t += step) {
		const ago = NOW() - t, bad = ago < 11700 && ago > 10800, v = base + 3 * rnd(id, t) + (bad ? 60 : 0), down = ago < 11100 && bad;
		out.push(down ? [ t, null, null, null, 100 ] : [ t, +v.toFixed(1), +(v - 2).toFixed(1), +(v + 4 + 20 * rnd(id, t, 'x') ** 4).toFixed(1), rnd(id, t, 'loss') > .985 ? 3 : 0 ]);
	}
	return out;
}

export const APPS = [ [ 'TCP', 443, 'HTTPS', 41 ], [ 'UDP', 443, 'QUIC', 32 ], [ 'TCP', 80, 'HTTP', 9 ], [ 'TCP', 993, 'IMAPS', 3 ], [ 'UDP', 3478, 'STUN', 2.5 ], [ 'TCP', 22, 'SSH', 2 ], [ 'UDP', 51820, 'WireGuard', 1.8 ],
	[ 'TCP', 5223, 'Apple Push', 1.1 ], [ 'UDP', 53, 'DNS', .6 ], [ 'TCP', 8883, 'MQTT', .5 ], [ 'UDP', 123, 'NTP', .1 ], [ 'TCP', 853, 'DNS over TLS', .1 ] ];

export function busy(r) {
	const a = r.answers, exec = a['file.exec'], read = a['file.read'];
	const wifi = HOME.map((h, i) => [ h, i ]).filter(([ h ]) => !h[2]);
	const ap = (i) => i % 7 == 0 ? 'phy0-ap1' : i % 3 == 0 ? 'phy0-ap0' : 'phy1-ap0';
	/* the guests have a network of their own */
	const ip = (i) => !HOME[i][2] && ap(i) == 'phy0-ap1' ? `198.51.100.${138 + i}` : `192.0.2.${10 + i}`;
	const use = HOME.map((h, i) => 9e10 / (i + 1) ** 1.6);
	const sta = (i) => { const sig = -46 - Math.round(36 * rnd(i, 'sig')), p = 1e6; return { mac: mac(i), signal: sig, noise: -92, inactive: 10, connected_time: 4000, rx: { rate: 520000, bytes: use[i] / 9, mhz: 80, he: i % 2 == 0, vht: true },
		tx: { rate: 720000, bytes: use[i], mhz: 80, he: i % 2 == 0, vht: true, packets: p, retries: p * (sig < -75 ? .22 : .03 + .09 * rnd(i, 'retry')), failed: 0 }, authorized: true, authenticated: true }; };

	Object.assign(a, {
		'luci-rpc.getHostHints': Object.fromEntries(HOME.map(([ name ], i) => [ mac(i), { name, ipaddrs: [ ip(i) ], ip6addrs: [ `2001:db8:1::${10 + i}` ] } ])),
		'luci-rpc.getDHCPLeases': { dhcp_leases: HOME.map(([ name ], i) => ({ expires: 40000, macaddr: mac(i), ipaddr: ip(i), hostname: name.replace(/[^A-Za-z]/g, '-') })), dhcp6_leases: [] },
		'cortex.clientid.list': { ...a['cortex.clientid.list'], clients: Object.fromEntries(HOME.map(([ name, c ], i) => [ mac(i), { name, class: c, vendor: 'Example', os: null, model: null } ])),
			rates: Object.fromEntries(HOME.map((h, i) => [ mac(i), { conns: 10 + i, rx: use[i], tx: use[i] / 9, down: 1e5 * i, up: 1e4 * i } ])) },
		'iwinfo.assoclist': (q) => ({ results: wifi.filter(([ , i ]) => ap(i) == q.device).map(([ , i ]) => sta(i)) }),
		'cortex.latency.status': { ...a['cortex.latency.status'], targets: [ [ 't1', 'Cloudflare' ], [ 't2', 'Google' ], [ 't3', 'Example' ] ].map(([ id, name ], i) => ({ ...a['cortex.latency.status'].targets[0], id, name, host: `${id}.example.net`, current: [ 8, 21, 4 ][i], avg: [ 9, 20, 5 ][i] })) },
		'cortex.latency.history': (q) => ({ target: q.target, range: q.range, points: (a['cortex.latency.status'].longer ?? []).includes(q.range) ? probes(q.target, q.range == '1m' ? 2592000 : 604800, q.range == '1m' ? 9000 : 1800) : [] }),
		'cortex.latency.histories': () => { const all = (span, step) => Object.fromEntries([ 't1', 't2', 't3' ].map((id) => [ id, probes(id, span, step).map((p) => p.map((v) => v ?? '-').join(' ')).join('\n') ])); return { '1h': all(3600, 60), '24h': all(86400, 300) }; },
		'cortex.flows.kept': {},
		'cortex.flows.app_hours': () => appHours(a['cortex.flows.apps']),
		'cortex.flows.apps': { since: NOW() - 86400, other: 2100, apps: { YouTube: 3400, WhatsApp: 1800, Instagram: 1500, Google: 1200, Netflix: 960, Spotify: 700, GitHub: 440, 'Microsoft Teams': 300, Cloudflare: 220, 'Prime Video': 180, X: 90, Reddit: 50, TikTok: 20 } },
		'cortex.flows.status': { mode: 'all', running: true, oldest: NOW() - 15 * 3600, entries: 8000 },
		'cortex.flows.counts': (q) => {
			const step = q.step, n = Math.ceil((NOW() - q.since) / step), allowed = [], blocked = [];
			for (let i = 0; i < n; i++) { const t = q.since + i * step, on = t > NOW() - 15 * 3600; allowed.push(on ? Math.round(step / 300 * (700 + 900 * rnd(t, 'f') ** 2)) : 0); blocked.push(on ? Math.round(step / 300 * (40 + 60 * rnd(t, 'b'))) : 0); }
			const sum = (l) => l.reduce((x, y) => x + y, 0);
			return { total: sum(allowed) + sum(blocked), result: { allowed: sum(allowed), blocked: sum(blocked) }, bars: { from: q.since, step, allowed, blocked } };
		},
		'file.read': (q) => q.path == '/usr/share/nlbwmon/protocols' ? { data: APPS.map(([ p, port, name ]) => `${p == 'TCP' ? 6 : 17} ${port} ${name}\n`).join('') } : read(q),
		'file.exec': (q) => {
			const c = [ q.command, ...q.params ?? [] ];

			if (/rrdtool/.test(c[0])) return { code: 0, stdout: rrd(c[2], c[3], c[5]) };
			if (/nlbw/.test(c[0]) && c.includes('download')) return { code: 0, stdout: JSON.stringify({ columns: [ 'proto', 'port', 'conns', 'rx_bytes', 'rx_pkts', 'tx_bytes', 'tx_pkts' ], data: APPS.map(([ p, port, , n ]) => [ p, port, 100, n * 2.4e9, 1e6, n * 2e8, 1e5 ]) }) };
			return exec(q);
		}
	});
	const h = a['cortex.health.status'], at = Math.floor(NOW() / 3600) * 3600;
	Object.keys(h.wans).forEach((w, k) => h.wans[w] = Array.from({ length: 31 * 24 }, (x, i) => [ at - (31 * 24 - i) * 3600, rnd(w, i, 'h') > .985 ? null : rnd(w, i, 'slow') > .97 ? 80 : 9 + k * 14 ]));
	/* counters that move: the page reads them as live throughput */
	const ports = a['luci-rpc.getNetworkDevices'], t0 = Date.now(), sum = {};
	a['cortex.live.sample'] = () => ({ t: Date.now() - t0 + 1000, period: 250, d: Object.fromEntries(Object.entries(ports).map(([ n, p ]) => { const s = sum[n] ??= [ 4e9, 9e9 ], b = Math.floor(Date.now() / 2000); s[0] += 1e5 + 4e5 * rnd(n, b) ** 3; s[1] += 1e4 + 5e4 * rnd(n, b, 'u') ** 3; return [ n, [ Math.round(s[0]), Math.round(s[1]) ] ]; })) });
}

/* The first half hour behind another router, on a router whose line is passed
   on (rh821): it goes online through its LAN, WiFi has no network, no phone
   account, nothing recorded yet but what was blocked (and that is nothing). */
export function firstDay(r) {
	const a = r.answers, up = 1800, exec = a['file.exec'], rand = (k) => rnd(k, Math.floor(NOW() / 60));
	const gone = (o) => Object.fromEntries(Object.entries(o).filter(([ , v ]) => v['.name'] != 'wanb'));
	const uci = a['uci.get'], gate = '192.0.2.254', GW = '02:00:5E:00:00:50';
	const dump = a['network.interface.dump'].interface.filter((i) => i.interface != 'wanb').map((i) => ({ ...i, uptime: up - 60, ...(i.interface != 'lan' ? {} :
		{ route: [ { target: '0.0.0.0', mask: 0, nexthop: gate, source: '0.0.0.0/0' } ], 'dns-server': [ gate ] }) }));
	const radios = Object.fromEntries(Object.entries(a['luci-rpc.getWirelessDevices']).map(([ n, x ]) => [ n, { ...x, interfaces: [] } ]));
	const ports = a['luci-rpc.getNetworkDevices'], t0 = Date.now(), sum = {};

	for (const n of Object.keys(ports)) if (/^(phy|br-guest)/.test(n)) delete ports[n];
	for (const n of [ 'lan2', 'lan3', 'lan4' ]) if (ports[n]) ports[n] = { ...ports[n], link: { carrier: false, speed: -1 } };
	const points = (span, step) => Array.from({ length: Math.floor(Math.min(span, up - 120) / step) }, (x, i, l) => { const t = NOW() - (Math.floor(Math.min(span, up - 120) / step) - i) * step; return `${t} ${(9 + 3 * rnd(t)).toFixed(1)} 8.1 13.0 0`; });

	Object.assign(a, {
		'uci.get': (q) => { const v = typeof uci == 'function' ? uci(q) : uci; return q.config == 'network' && v?.values ? { values: gone(v.values) } : v; },
		'system.info': { ...a['system.info'], uptime: up },
		'system.board': { ...a['system.board'], release: { ...a['system.board'].release, revision: 'r0-0000000', builddate: String(NOW() - 7200) } },
		'network.interface.dump': { interface: dump },
		'network.wireless.status': radios, 'luci-rpc.getWirelessDevices': radios,
		'luci-rpc.getHostHints': { [GW]: { ipaddrs: [ gate, '203.0.113.20' ], ip6addrs: [] } }, 'luci-rpc.getDHCPLeases': { dhcp_leases: [], dhcp6_leases: [] },
		'cortex.passthrough.status': { ...a['cortex.passthrough.status'], lease: { mac: GW.toLowerCase(), address: '203.0.113.20', expires: 90 }, dns: [ '203.0.113.53', '203.0.113.54' ], uptime: up - 300 },
		'cortex.clientid.list': { ...a['cortex.clientid.list'], clients: {}, rates: {} },
		'cortex.voice.status': { ...a['cortex.voice.status'], voice: { installed: true, enabled: true }, accounts: [], lines: [] },
		'cortex.voice.call_log': { ok: true, enabled: true, available: true, seen: 0, missed: 0, calls: [] },
		'cortex.health.status': { now: NOW(), target: 'Cloudflare', wans: {} },
		'cortex.isp.wans': { enabled: true, wans: { '@passed': { asn: 64511, name: 'Example Fibre', error: null, pending: false } } },
		'cortex.latency.status': { ...a['cortex.latency.status'], targets: [ [ 't1', 'Cloudflare' ], [ 't2', 'Google' ], [ 't3', 'Example' ] ].map(([ id, name ], i) => ({ ...a['cortex.latency.status'].targets[0], id, name, host: `${id}.example.net`, current: [ 9, 11, 10 ][i] })) },
		/* the targets are asked some seconds apart */
		'cortex.latency.histories': () => { const all = (span, step) => Object.fromEntries([ 't1', 't2', 't3' ].map((id, k) => [ id, points(span, step).map((l) => l.replace(/^\d+/, (t) => +t + k * 7)).join('\n') ])); return { '1h': all(3600, 60), '24h': all(86400, 300) }; },
		'cortex.flows.status': { mode: 'blocked', running: true, entries: 0, oldest: 0, oldest_memory: 0, list_max: 64, since: NOW() - up },
		'cortex.flows.counts': (q) => { const n = q.step ? Math.ceil((NOW() - q.since) / q.step) : 0; return { total: 0, result: {}, bars: { from: q.since, step: q.step, allowed: Array(n).fill(0), blocked: Array(n).fill(0) } }; },
		'cortex.flows.app_hours': () => appHours(a['cortex.flows.apps']),
		'cortex.flows.apps': { since: NOW() - up, other: 210, apps: { YouTube: 340, WhatsApp: 180, Instagram: 150, Google: 120, Netflix: 96, Spotify: 70, GitHub: 44, 'Microsoft Teams': 30, Cloudflare: 22, Hotstar: 18, X: 9, Reddit: 5, TikTok: 2 } },
		'cortex.update.status': { ...a['cortex.update.status'], installed: { release: 'test-1', flavour: 'release' }, compare: 'unknown', available: false },
		'file.exec': (q) => {
			const c = [ q.command, ...q.params ?? [] ];

			if (/rrdtool/.test(c[0])) {
				const range = c[5].slice(1), step = STEP[range], end = Math.floor(NOW() / step) * step, dev = /interface-([^/]+)\//.exec(c[2])?.[1], rows = [];

				if (!dev) return { code: 1, stdout: '' };
				/* the LAN port has the passed line once more, the other way round; most of it is not on the line's own VLAN (the hardware) */
				const k = { 'pon0': [ 3e5, 3e4 ], 'lan1': [ 3.1e4, 3.02e5 ], 'br-lan': [ 2e3, 1e3 ] }[dev] ?? [ 900, 300 ];
				for (let t = end - SPAN[range] + step; t <= end; t += step) rows.push(`${t}: ${t < NOW() - up + 90 ? 'nan nan' : k.map((v, i) => (v * (.2 + rnd(dev, t, i) ** 3 * 4)).toExponential(6)).join(' ')}`);
				return { code: 0, stdout: `                 rx                  tx\n\n${rows.join('\n')}\n` };
			}
			if (/nlbw/.test(c[0]) && c.includes('download') && !c.includes('mac,proto,port')) return { code: 0, stdout: JSON.stringify({ columns: [ 'proto', 'port', 'conns', 'rx_bytes', 'rx_pkts', 'tx_bytes', 'tx_pkts' ], data: [ [ 'ICMP', 0, 3, 9e4, 1, 9e4, 1 ], [ 'IP', 0, 3, 8e4, 1, 9e4, 1 ], [ 'UDP', 53, 9, 9e4, 1, 9e4, 1 ], [ 'TCP', 443, 9, 7e4, 1, 9e4, 1 ] ] }) };
			return /nlbw/.test(c[0]) ? { code: 0, stdout: JSON.stringify({ columns: [ 'mac', 'proto', 'port', 'conns', 'rx_bytes', 'rx_pkts', 'tx_bytes', 'tx_pkts' ], data: [] }) } : exec(q);
		},
		'cortex.live.sample': () => ({ t: Date.now() - t0 + 1000, period: 250, d: Object.fromEntries(Object.keys(ports).map((n) => { const s = sum[n] ??= [ 4e7, 9e6 ]; s[0] += n == 'pon0' ? 4e5 * rand('d') : 2e3; s[1] += n == 'pon0' ? 3e4 * rand('u') : 1e3; return [ n, [ Math.round(s[0]), Math.round(s[1]) ] ]; })) })
	});
}

/* a made-up provider's logo, for the address that the page asks with its number */
export const logo = (u) => /_101x101\.png$/.test(u.pathname) ? { type: 'image/svg+xml', body: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 101 101"><rect width="101" height="101" rx="18" fill="${/(\d+)_101/.exec(u.pathname)?.[1] % 2 ? '#c2185b' : '#00695c'}"/><circle cx="50" cy="50" r="24" fill="none" stroke="#fff" stroke-width="12"/></svg>`).toString('base64') } : null;

/* The router of firstDay() after two planned restarts within the hour. What the
   chart reads went through the router's own script each time: written at the
   stop, gone from the memory, brought back at the start. */
export function restarted(r) {
	firstDay(r);
	const a = r.answers, exec = a['file.exec'], root = mkdtempSync(`${tmpdir()}/restarted.`), keep = `${process.env.CORTEX_PACKAGES}/luci-app-cortex/root/usr/libexec/cortex-keep/charts`;
	const now = Math.floor(NOW() / 60) * 60, file = (dev) => `${root}/tmp/rrd/Router/interface-${dev}/if_octets.rrd`, K = { pon0: [ 3e5, 3e4 ], 'br-lan': [ 2e3, 1e3 ] };
	const sh = (...args) => execFileSync('sh', [ keep, ...args ], { env: { ...process.env, ROOT: root, PATH: `${root}/bin:${process.env.PATH}` } });
	const tool = (n, s) => writeFileSync(`${root}/bin/${n}`, `#!/bin/sh\n${s}\n`, { mode: 0o755 });

	[ 'bin', 'etc/cortex', 'proc/sys/kernel', 'tmp' ].forEach((d) => mkdirSync(`${root}/${d}`, { recursive: true }));
	writeFileSync(`${root}/proc/sys/kernel/hostname`, 'Router\n');
	tool('uci', 'case "$*" in *Interval) echo 60 ;; esac'); tool('rrdtool', 'head -1 "$2"'); tool('ucode', 'exit 0');	/* room on the flash */
	/* minutes ago: on from .. to */
	[ [ 58, 36 ], [ 34, 14 ], [ 12, 0 ] ].forEach(([ from, to ], i) => {
		if (i) { sh(); rmSync(`${root}/tmp`, { recursive: true }); mkdirSync(`${root}/tmp`); sh('restore'); }
		Object.entries(K).forEach(([ dev, k ]) => {
			mkdirSync(dirname(file(dev)), { recursive: true });
			if (!existsSync(file(dev))) writeFileSync(file(dev), 'step = 60\n');
			for (let m = from; m >= to; m--) appendFileSync(file(dev), `${now - m * 60}: ${k.map((v, c) => (v * (.2 + rnd(dev, m, c) ** 3 * 4)).toExponential(6)).join(' ')}\n`);
		});
	});
	const have = Object.fromEntries(Object.keys(K).map((d) => [ d, new Map(readFileSync(file(d), 'utf8').split('\n').slice(1).filter(Boolean).map((l) => [ +l.split(':')[0], l ])) ]));
	rmSync(root, { recursive: true });
	a['system.info'] = { ...a['system.info'], uptime: 740 };
	a['cortex.passthrough.status'] = { ...a['cortex.passthrough.status'], uptime: 690 };
	a['cortex.health.status'] = { now: NOW(), target: 'Cloudflare', wans: { [Object.keys(a['uci.get']({ config: 'network' }).values).find((n) => a['uci.get']({ config: 'network' }).values[n].proto == 'pppoept')]: [ [ now - 3900, 0 ] ] } };
	a['file.exec'] = (q) => {
		const c = [ q.command, ...q.params ?? [] ], dev = /rrdtool/.test(c[0]) && /interface-([^/]+)\//.exec(c[2])?.[1];

		if (!have[dev] || c[5] != '-1h') return exec(q);
		const rows = []; for (let t = now - 3540; t <= now; t += 60) rows.push(have[dev].get(t) ?? `${t}: nan nan`);
		return { code: 0, stdout: `                 rx                  tx\n\n${rows.join('\n')}\n` };
	};
}
