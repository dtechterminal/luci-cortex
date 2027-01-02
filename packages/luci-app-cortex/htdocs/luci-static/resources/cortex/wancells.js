'use strict';
'require baseclass';
'require cortex.dom as dom';
'require uci';
'require rpc';
'require cortex.data as data';
'require cortex.rrd as rrd';
'require cortex.e as E';

/*
 * What the tables of Internet connections (Settings > Overview and Internet)
 * say about one of them. k is the page: { live: interface -> netifd's answer,
 * snap, lat: cortex.latency status, mwan: cortex.multiwan status, hist: speed
 * tests, peaks: its own cache }, n the connection's interface.
 * Licensed to the public under the Apache License 2.0.
 */

const callLatency = rpc.declare({ object: 'cortex.latency', method: 'status', expect: { '': {} } });
const callTests = rpc.declare({ object: 'cortex.speedtest', method: 'history', params: [ 'limit' ], expect: { 'results': [] } });
const callSchedule = rpc.declare({ object: 'cortex.speedtest', method: 'get_schedule', expect: { '': {} } });
const callWans = rpc.declare({ object: 'cortex.multiwan', method: 'status', expect: { '': {} } });

/* for the cells, asked of the router itself: a page that only shows this needs nothing else
   of those services. null: no answer */
const or = (p) => L.resolveDefault(p, null);
const ask = {
	lat: () => or(callLatency()).then((s) => Array.isArray(s?.targets) ? s : null),
	hist: () => or(callTests(20)),
	sched: () => or(callSchedule()),
	mwan: () => or(callWans())
};

/* is n (or its DHCPv6 child) the router's default route */
function isUplink(k, n) {
	const cur = k.snap?.uplink?.iface?.interface;

	return !!cur && (n == cur || `${n}_6` == cur);
}

/* the provider { asn, name } with its logo */
function provider(isp) {
	if (!isp?.name)
		return '-';

	const src = data.ispLogo(isp.asn);
	const img = src ? E('img', { 'class': 'u-isp-logo', 'alt': '', 'referrerpolicy': 'no-referrer', 'loading': 'lazy', 'width': 16, 'height': 16, 'src': src }) : '';

	if (img) img.addEventListener('error', () => img.remove());

	return E('span', { 'class': 'u-isp', 'data-tip': +isp.asn ? `AS${+isp.asn}` : null }, [ img, isp.name ]);
}

const ip4 = (k, n) => (k.live[n]?.['ipv4-address'] || []).map((a) => a.address)[0];

/* an address for everybody, else the delegated prefix, else the link's own */
function ip6(k, n) {
	const ifs = [ k.live[`${n}6`], k.live[`${n}_6`], k.live[n] ].filter(Boolean), all = ifs.flatMap((i) => i['ipv6-address'] || []);
	const a = all.find((x) => !data.isLinkLocal(x.address)), p = ifs.flatMap((i) => i['ipv6-prefix'] || [])[0];

	return a ? a.address : p ? `${p.address}/${p.mask}` : all[0]?.address;
}

const uptime = (k, n) => k.live[n]?.uptime ? data.fmtDuration(k.live[n].uptime) : null;

/* the uplink: the Internet Latency targets; another one: the failover probe's round trip through it (WAN Mode) */
function latency(k, n) {
	if (!k.live[n]?.up)
		return null;

	const ms = isUplink(k, n) ? k.lat?.targets?.find((x) => x.enabled !== false && x.current != null)?.current :
		k.mwan?.wans?.find((w) => w.name == n && w.up && w.rtt != null)?.rtt;

	return ms == null ? null : `${Math.round(ms)} ms`;
}

/*
 * UniFi's Peak Util.: the highest 5-minute throughput of the last day
 * (collectd's MAX archive of the connection's device) against the line's
 * capacity. Capacity: the Smart Queues rates when a queue is on for it, else
 * the newest speed test that went out through it (older results without an
 * interface count for the uplink); without either the cell shows the peak rate
 * itself and says why. Filled in once the history is read.
 */
function peak(k, n) {
	const i = k.live[n], host = k.snap?.board?.hostname, dev = i?.l3_device || i?.device;

	if (!i?.up || !dev || !host)
		return null;

	const q = uci.sections('sqm', 'queue').find((x) => x.enabled == '1' && [ dev, i.device, n ].includes(x.interface));
	const mine = (r) => r.iface ? [ dev, i.device ].includes(r.iface) : isUplink(k, n);
	const t = (k.hist || []).filter((r) => r.down > 0 && r.up > 0 && mine(r)).sort((a, b) => b.time - a.time)[0];
	/* Mbit/s */
	const cap = q && +q.download && +q.upload ? { down: +q.download / 1000, up: +q.upload / 1000, src: _('Smart Queues rates') }
		: t ? { down: +t.down, up: +t.up, src: _('speed test of %s').format(data.fmtDateTime(t.time)) } : null;
	const cell = E('span', {}, [ '-' ]);
	let got = (k.peaks ??= {})[dev];

	const fill = ([ d, u ]) => {
		if (!d && !u)
			return cell.dataset.tip = _('No peak-rate history yet; it starts after a few minutes.');

		const full = (v, c) => c && v >= c ? 'u-bad' : null;
		const both = (a, b) => dom.content(cell, [ E('span', { 'class': full(d, cap?.down) || 'u-down' }, [ `↓ ${a}` ]), E('span', { 'class': full(u, cap?.up) || 'u-up' }, [ `↑ ${b}` ]) ]);
		const pct = (v, c) => `${Math.round(v / c * 100)}%`;

		cell.className = 'u-peak';
		if (!cap) {
			cell.dataset.tip = _('Peak in the last day: ↓ %s, ↑ %s Mbit/s. Run a speed test through this WAN (or set Smart Queues rates) to see it against the line capacity.').format(d.toFixed(1), u.toFixed(1));
			return both(data.fmtMbit(d), data.fmtMbit(u));
		}
		cell.dataset.tip = _('Peak in the last day: ↓ %s, ↑ %s Mbit/s, against ↓ %s, ↑ %s Mbit/s (%s)').format(d.toFixed(1), u.toFixed(1), cap.down.toFixed(0), cap.up.toFixed(0), cap.src);
		both(pct(d, cap.down), pct(u, cap.up));
	};

	/* a day's peaks: read again every five minutes, however often the page is drawn */
	if (!got || Date.now() - got.at > 300000) {
		const last = got?.mbit;

		got = k.peaks[dev] = { at: Date.now(), mbit: last };
		/* if_octets: rx, tx bytes/s; the connection's rx is the download */
		got.read = rrd.read(data.rrdPath(host, dev), '1d', 'MAX').then((r) =>
			got.mbit = [ 0, 1 ].map((c) => Math.max(0, ...(r?.cols?.[c] || []).filter((v) => v != null)) * 8 / 1e6)).catch(() => got.mbit = [ 0, 0 ]);
	}
	if (got.mbit) fill(got.mbit);
	else got.read.then(fill);

	return cell;
}

return baseclass.extend({ ask, isUplink, provider, ip4, ip6, uptime, latency, peak });
