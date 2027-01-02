/*
 * A busy home for the dashboard, on top of a router of routers.mjs: many
 * devices, a day, a week and a month of traffic, two Internet connections where
 * the model has them, latency with a bad quarter of an hour. Made up, and the
 * same numbers each time.
 */
const NOW = () => Math.floor(Date.now() / 1000);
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

const APPS = [ [ 'TCP', 443, 'HTTPS', 41 ], [ 'UDP', 443, 'QUIC', 32 ], [ 'TCP', 80, 'HTTP', 9 ], [ 'TCP', 993, 'IMAPS', 3 ], [ 'UDP', 3478, 'STUN', 2.5 ], [ 'TCP', 22, 'SSH', 2 ], [ 'UDP', 51820, 'WireGuard', 1.8 ],
	[ 'TCP', 5223, 'Apple Push', 1.1 ], [ 'UDP', 53, 'DNS', .6 ], [ 'TCP', 8883, 'MQTT', .5 ], [ 'UDP', 123, 'NTP', .1 ], [ 'TCP', 853, 'DNS over TLS', .1 ] ];

export function busy(r) {
	const a = r.answers, exec = a['file.exec'], read = a['file.read'];
	const wifi = HOME.map((h, i) => [ h, i ]).filter(([ h ]) => !h[2]);
	const ap = (i) => i % 7 == 0 ? 'phy0-ap1' : i % 3 == 0 ? 'phy0-ap0' : 'phy1-ap0';
	const ip = (i) => `192.0.2.${10 + i}`;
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
