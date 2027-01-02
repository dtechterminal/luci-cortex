'use strict';
'require baseclass';
'require cortex.dom as dom';
'require cortex.data as data';
'require cortex.ui as cui';
'require cortex.chanai as chanai';
'require cortex.apps as apps';
'require cortex.radio as radio';
'require cortex.e as E';

/*
 * Parts of view/cortex/dashboard.js, kept apart so the view stays small:
 * the widget cards (Top Radios | Top Clients | Top Apps; band, TX retries,
 * WiFi connectivity and signal; the phone's newest calls; and, when chosen,
 * Most Common Devices, Application and WiFi technology rings, active
 * channels), the Dashboard Widgets drawer and the nlbwmon period. draw(v) and
 * customize(v) work on the view: v.snap, v.chanai, v.widgets.
 * Licensed to the public under the Apache License 2.0.
 */

/* widgets of a group stand in one card, in this order, and move together */
const TOP = [ 'aps', 'clients', 'apps' ], WIFI = [ 'retries', 'connectivity', 'signal' ];
const GROUPS = { top: TOP, wifi: WIFI, calls: [ 'calls' ], rings: [ 'traffic', 'tech' ], channels: [ 'channels' ], devices: [ 'devices' ] };
/* shown until something else is chosen: what UniFi shows, and the phone */
const DEFAULT = [ ...TOP, ...WIFI, 'calls' ];
/* repeated frames: the parts of the scale begin at these percentages; EDGE is the left end's label */
const RETRY = [ 25, 20, 15, 10, 5, 0 ], EDGE = 35;
/* tiles at most, as many of them as the width has room for (TILE px each, GAP between the lists) */
const CLIENTS = 17, APPS = 12, TILE = 56, GAP = 32;
/* the signal ruler, dBm */
const WEAK = -90, STRONG = -30;
const GEN = [ [ 7, 'WiFi 7', 'var(--u-blue)' ], [ '6e', 'WiFi 6E', 'var(--u-up)' ], [ 6, 'WiFi 6', 'var(--u-green)' ], [ 5, 'WiFi 5', 'var(--u-down)' ],
	[ 4, 'WiFi 4', 'var(--u-orange)' ], [ 0, _('Legacy'), 'var(--u-t4)' ] ];

/* Application card: the six largest, then the rest */
/* (the first and fourth are the theme's blue and green) */
const APP_COLOURS = [ 'var(--u-blue)', '#1d9bf0', '#56c3ff', 'var(--u-green)', '#b5d334', '#f5c524' ];
/* channels of the strip, by band label (data.BAND); a radio's width covers
   the aligned block around its primary (data.block5) */
const CHANNELS = {
	[data.BAND['2g']]: [ 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13 ],
	[data.BAND['5g']]: [ 36, 40, 44, 48, 52, 56, 60, 64, 100, 104, 108, 112, 116, 120, 124, 128, 132, 136, 140, 144, 149, 153, 157, 161, 165 ]
};

/* Phone Calls widget: a call's icon and line (names, icons and the
   length from data.js, as on the Phone page) */
function callRow(c) {
	const missed = c.status == 'missed';
	const icon = c.direction == 'in' ? (missed ? data.CALL_DIR.missed : data.CALL_DIR.in) : c.direction == 'out' ? data.CALL_DIR.out : data.CALL_DIR.internal;
	const dur = c.answered ? data.fmtCallDur(c.duration) : missed ? _('Missed') : _('Not answered');
	const d = new Date(c.time * 1000);
	const today = d.toDateString() == new Date().toDateString();

	return E('div', { 'class': `u-dcall${missed ? ' missed' : ''}`, 'data-tip': d.toLocaleString() }, [
		cui.icon(icon),
		E('span', { 'class': 'u-dcall-n' }, [ c.name || c.number || _('Unknown'), c.name && c.number ? E('small', {}, [ c.number ]) : '' ]),
		E('span', { 'class': 'u-dcall-d' }, [ c.device ? `${data.phoneLabel(c.device)} · ${dur}` : dur ]),
		E('span', { 'class': 'u-dcall-t' }, [ today ? data.fmtDateTime(c.time, { format: data.TIMEOFDAY }) :
			d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) ])
	]);
}

/* experience from the median signal of a group of clients (the grades
   of data.signalLevel, as on the Clients page) */
function experience(sig) {
	const l = data.signalLevel(sig);

	return l ? [ l.tone == 'bad' ? 'u-bad' : `u-d${l.tone}`, l.word ] : [ '', '-' ];
}

/* a ring of segments [ [ value, colour ], ... ] with a figure in the middle */
function donut(parts, figure, caption) {
	const R = 44, C = 2 * Math.PI * R, total = parts.reduce((n, p) => n + p[0], 0);
	const svg = cui.svgEl('svg', { 'viewBox': '0 0 100 100', 'class': 'u-donut-r', 'aria-hidden': 'true' });
	const gap = parts.filter((p) => p[0] > 0).length > 1 ? 1.2 : 0;
	let at = 0;

	svg.appendChild(cui.svgEl('circle', { 'cx': 50, 'cy': 50, 'r': R, 'class': 'u-donut-bg' }));
	parts.forEach(([ value, colour ]) => {
		const len = total ? value / total * C : 0;

		if (len > gap)
			svg.appendChild(cui.svgEl('circle', { 'cx': 50, 'cy': 50, 'r': R, 'stroke': colour,
				'stroke-dasharray': `${(len - gap).toFixed(2)} ${C.toFixed(2)}`, 'stroke-dashoffset': (-at).toFixed(2), 'transform': 'rotate(-90 50 50)' }));
		at += len;
	});

	return E('div', { 'class': 'u-donut' }, [ svg, E('div', { 'class': 'u-donut-c' }, [ E('strong', {}, [ figure ]), E('span', {}, [ caption ]) ]) ]);
}

/* WiFi generation of a client from the rate flags of its association */
function gen(c) {
	const s = c.wireless?.sta || {}, f = (k) => s.rx?.[k] || s.tx?.[k];

	return f('eht') ? 7 : f('he') ? (/^6/.test(c.wireless.iface?.radio?.band) ? '6e' : 6) : f('vht') ? 5 : f('ht') ? 4 : 0;
}

/* a tile's picture with its share (0 to 1) as the ring around it */
function share(glyph, part) {
	const svg = cui.svgEl('svg', { 'viewBox': '0 0 40 40', 'class': 'u-share-r', 'aria-hidden': 'true' });
	const ring = (attr) => svg.appendChild(cui.svgEl('path', { 'd': 'M20,1H31a8,8 0 0 1 8,8V31a8,8 0 0 1 -8,8H9a8,8 0 0 1 -8,-8V9a8,8 0 0 1 8,-8Z', 'pathLength': 100, ...attr }));

	ring({});
	if (part > 0)
		ring({ 'class': 'on', 'stroke-dasharray': `${Math.max(1, part * 100).toFixed(1)} 100` });
	return E('span', { 'class': 'u-tile-g' }, [ svg, glyph ]);
}

function box(title, body, extra, cls) {
	return E('section', { 'class': `u-box u-widget ${cls || ''}` }, [
		title ? E('header', { 'class': 'u-widget-h' }, [ E('span', {}, [ title ]), extra || '' ]) : ''
	].concat(body));
}

/* a radio that sends: switched on, and with a network on it */
const radioOn = (r) => !r.disabled && r.ifaces.length > 0;
/* the picture of an application, or of a protocol where no application is known */
const picture = (a, px) => a.app ? apps.icon(a.name, px) : apps.kind(a.name, px);

return baseclass.extend({
	box, radioOn,

	/* who is online here: not the router that this one goes online through, nor the one its line is passed to */
	clients(v) {
		const behind = v.passed?.lease?.mac?.toUpperCase();

		return v.snap.clients.filter((c) => c.online && !c.gateway && c.mac?.toUpperCase() != behind);
	},

	/*
	 * Start of the current bandwidth-monitor (nlbwmon) accounting period:
	 * the newest stored period, else derived from database_interval (a
	 * day of the month, or "YYYY-MM-DD/days"); null when neither is known.
	 */
	period(periods, interval) {
		const stored = (periods?.periods || []).slice().sort().reverse()[0];
		const now = new Date();
		let m;

		if (stored)
			return stored;

		if ((m = /^(-?\d+)$/.exec(String(interval || '')))) {
			const day = +m[1];
			const at = (y, mo) => day > 0 ? new Date(y, mo, day) : new Date(y, mo + 1, day + 1);
			let d = at(now.getFullYear(), now.getMonth());

			if (d > now)
				d = at(now.getFullYear(), now.getMonth() - 1);

			return d.getTime();
		}

		if ((m = /^(\d{4})-(\d\d)-(\d\d)\/(\d+)$/.exec(String(interval || '')))) {
			const base = new Date(+m[1], +m[2] - 1, +m[3]).getTime();
			const step = +m[4] * 86400000;

			return base + Math.floor((now.getTime() - base) / step) * step;
		}

		return null;
	},

	/* The widget cards, in the stored order; each shows its real
	   data or the reference empty state (no AP/client telemetry invented). */
	draw(v) {
		const s = v.snap;
		const on = this.layout();
		const wclients = s.clients.filter((c) => c.online && c.wireless);
		const radios = s.radios.filter(radioOn);
		const N = this.names();
		const W = {
			/* Most Common Devices: online clients by matched product, else vendor and kind */
			devices: () => {
				const g = {};

				this.clients(v).forEach((c) => {
					const prod = v.devIcons && c.dev?.name;
					const key = prod ? `d:${prod}` : c.vendor ? `v:${c.vendor}:${c.kind}` : `k:${c.kind}`;
					const e = g[key] ||= { n: 0, c, label: prod || (c.vendor ? `${c.vendor} ${data.KIND[c.kind] || ''}`.trim() : data.kindName(c.kind)) };

					e.n++;
				});

				const list = Object.values(g).sort((a, b) => b.n - a.n || a.label.localeCompare(b.label)).slice(0, 24);

				return box(N.devices, list.length ? E('div', { 'class': 'u-tiles u-dmcd' }, list.map((e) => E('a', { 'class': 'u-tile-i', 'href': L.url('admin/clients'),
					'data-tip': `${e.label} · ${e.n}` }, [ E('b', {}, [ String(e.n) ]), E('span', { 'class': 'u-tile-g' }, [ cui.client(e.c, 24) ]),
					E('span', { 'class': 'u-tile-l' }, [ e.label ]) ]))) : E('div', { 'class': 'u-wempty sm' }, [ _('No Active Clients') ]), null, 'u-dtopw');
			},
			/* Application: traffic per application this period (nlbwmon) */
			traffic: () => {
				const apps = v.apps || [], top = apps.slice(0, 6);
				const total = apps.reduce((n, a) => n + a.bytes, 0), rest = total - top.reduce((n, a) => n + a.bytes, 0);
				const parts = top.map((a, i) => [ a.bytes, APP_COLOURS[i] ]).concat(rest > 0 ? [ [ rest, 'var(--u-t4)' ] ] : []);
				const more = E('a', { 'href': L.url('admin/insights'), 'aria-label': _('All applications') }, [ cui.icon('chevron-right') ]);

				return box(null, apps.length ? E('div', { 'class': 'u-dring' }, [ donut(parts, data.fmtBytes(total), _('Total Traffic')),
					E('table', { 'class': 'u-dring-t' }, [
						E('tr', {}, [ E('th', {}, [ N.traffic ]), E('th', {}, [ _('Down') ]), E('th', {}, [ _('Up') ]), E('th', { 'class': 'on' }, [ _('Traffic') ]), E('th', {}, [ more ]) ]),
						...top.map((a, i) => E('tr', {}, [
							E('td', {}, [ E('i', { 'style': `background:${APP_COLOURS[i]}` }), picture(a, 16), E('span', {}, [ a.name ]) ]),
							E('td', { 'class': 'u-down' }, [ data.fmtBytes(a.rx) ]), E('td', { 'class': 'u-up' }, [ data.fmtBytes(a.tx) ]),
							E('td', {}, [ data.fmtBytes(a.bytes) ]), E('td') ])) ]) ]) :
					E('div', { 'class': 'u-wempty sm' }, [ v.apps ? _('No application traffic yet') : v.apps === undefined ? '…' : _('The bandwidth monitor is not running') ]), null, 'u-w-half u-dringw');
			},
			/* WiFi technology: clients per generation and band, their traffic, signal and number */
			tech: () => {
				const g = {};

				wclients.forEach((c) => {
					const k = gen(c), band = c.wireless.iface?.radio?.band || '';
					const e = g[`${k}|${band}`] ||= { k, band, n: 0, bytes: 0, sig: [] };

					e.n++;
					e.bytes += (c.rx_bytes || 0) + (c.tx_bytes || 0);
					if (c.signal != null) e.sig.push(c.signal);
				});

				const colour = (k) => (GEN.filter((x) => x[0] == k)[0] || GEN[GEN.length - 1])[2];
				const label = (k) => (GEN.filter((x) => x[0] == k)[0] || GEN[GEN.length - 1])[1];
				const rows = Object.values(g).sort((a, b) => b.bytes - a.bytes || b.n - a.n);
				const most = Math.max(1, ...rows.map((e) => e.bytes));
				const more = E('a', { 'href': L.url('admin/clients'), 'aria-label': _('All clients') }, [ cui.icon('chevron-right') ]);

				return box(null, rows.length ? E('div', { 'class': 'u-dring' }, [ donut(rows.map((e) => [ e.n, colour(e.k) ]), String(wclients.length), _('Total Connections')),
					E('table', { 'class': 'u-dring-t' }, [
						E('tr', {}, [ E('th', {}, [ _('Type') ]), E('th', { 'class': 'on' }, [ _('Activity') ]), E('th', {}, [ _('Experience') ]), E('th', {}, [ _('Connections') ]), E('th', {}, [ more ]) ]),
						...rows.map((e) => {
							const sig = e.sig.sort((a, b) => a - b)[e.sig.length >> 1];
							const [ cls, word ] = experience(sig);

							return E('tr', {}, [
								E('td', {}, [ E('i', { 'style': `background:${colour(e.k)}` }), E('span', {}, [ label(e.k) ]), E('span', { 'class': 'u-dring-b' }, [ e.band.replace(/\s*GHz/, ' GHz') ]) ]),
								E('td', { 'data-tip': data.fmtBytes(e.bytes) }, [ E('span', { 'class': 'u-bar' }, [ E('i', { 'style': `width:${Math.max(e.bytes ? 3 : 0, Math.round(e.bytes / most * 100))}%` }) ]) ]),
								E('td', { 'class': cls, 'data-tip': sig != null ? _('Median signal %d dBm').format(sig) : null }, [ word ]),
								E('td', {}, [ String(e.n) ]), E('td') ]);
						}) ]) ]) :
					E('div', { 'class': 'u-wempty sm' }, [ _('No WiFi Clients') ]), null, 'u-w-half u-dringw');
			},
			/* Phone Calls: the newest calls and the missed ones not seen yet
			   (Settings > Phone marks them seen); hidden without a call log */
			calls: () => {
				const c = v.calls;

				if (!c)
					return '';

				const more = E('a', { 'href': L.url('admin/settings/phone'), 'aria-label': _('Call log') }, [
					c.missed ? data.chip(c.missed == 1 ? _('1 missed') : _('%d missed').format(c.missed), 'bad') : '', cui.icon('chevron-right') ]);

				return box(N.calls, c.calls.length ? E('div', { 'class': 'u-dcalls' }, c.calls.map(callRow)) :
					E('div', { 'class': 'u-wempty sm' }, [ _('No calls yet') ]), more, 'u-w-half u-dcallsw');
			},
			/* Active Channels: every channel of each band, the ones the radios use lit */
			channels: () => {
				const bands = Object.keys(CHANNELS).filter((b) => s.radios.some((r) => r.band == b));
				const lit = {};

				radios.forEach((r) => {
					const ai = chanai.radio(v.chanai, r.name);
					const ch = +(ai?.channel ?? r.channel) || 0, width = +(ai?.width || radio.widthOf(r.htmode) || 20);
					const blk = r.band == data.BAND['5g'] ? data.block5(ch, width, v.chanai?.blocks_5g) : null;
					const tip = `${r.band} · ${_('Ch %d').format(ch)} · ${_('%d MHz').format(width)}${ai?.ext_busy != null ? ` · ${_('%d%% used by other networks').format(Math.round(ai.ext_busy * 100))}` : ''}`;

					if (!ch) return;
					(CHANNELS[r.band] || []).forEach((c) => {
						if (c == ch) lit[`${r.band}|${c}`] = [ 'p', tip ];
						else if (blk && c >= blk[0] && c <= blk[1]) lit[`${r.band}|${c}`] ||= [ 's', tip ];
					});
				});

				return box(null, bands.length ? E('div', { 'class': 'u-dchan', 'style': `grid-template-columns:${bands.map((b) => `${CHANNELS[b].length}fr`).join(' ')}` },
					bands.map((b) => E('div', {}, [ E('div', { 'class': 'u-dchan-h' }, [ b ]),
						E('div', { 'class': 'u-dchan-s' }, CHANNELS[b].map((c) => {
							const l = lit[`${b}|${c}`];

							return E('div', { 'class': l ? l[0] : '', 'data-tip': l ? l[1] : null }, [ E('i'), E('span', {}, [ String(c) ]) ]);
						})) ]))) : E('div', { 'class': 'u-wempty sm' }, [ _('No Radios') ]), null, 'u-dchanw');
			}
		};

		const keys = on.filter((k) => W[k] || TOP.includes(k) || WIFI.includes(k)), out = [];

		/* the WiFi and the clients are still being asked: the cards' places */
		if (s.late) {
			const [ top, wifi ] = [ TOP, WIFI ].map((l) => keys.find((k) => l.includes(k)));
			const PLACE = { [top]: [ 'u-dtop', 84 ], [wifi]: [ 'u-dwifi', 176 ], devices: [ 'u-dtopw', 150 ], traffic: [ 'u-w-half', 220 ], tech: [ 'u-w-half', 220 ], channels: [ 'u-dchanw', 90 ] };

			dom.content(v.widgets, keys.filter((k) => PLACE[k]).map((k) => E('section', { 'class': `u-box ${PLACE[k][0]} u-wait` },
				[ E('div', { 'style': `height:${PLACE[k][1]}px` }) ])));
			return;
		}

		for (let i = 0; i < keys.length;) {
			const grp = TOP.includes(keys[i]) ? TOP : WIFI.includes(keys[i]) ? WIFI : null;
			const run = [];

			if (!grp) {
				out.push(W[keys[i++]]());
				continue;
			}

			while (i < keys.length && grp.includes(keys[i]))
				run.push(keys[i++]);
			out.push(grp == TOP ? this.topCard(v, run, radios, N) : this.wifiCard(v, run, wclients, N));
		}

		/* the row that was moved with a finger stays where it is */
		const at = v.widgets.querySelector('.u-dtop-r')?.scrollLeft;

		dom.content(v.widgets, out);
		if (!v.sized && window.ResizeObserver) {
			v.sized = new ResizeObserver(() => this.fit(v));
			v.sized.observe(v.widgets);
		}
		this.fit(v);
		if (at)
			v.widgets.querySelector('.u-dtop-r')?.scrollTo(at, 0);
	},

	/* as many clients and apps as stand next to each other; on a phone all: the row moves with a finger */
	fit(v) {
		const card = v.widgets.querySelector('.u-dtop');

		if (!card)
			return;

		const lists = [ ...card.querySelectorAll('.u-tiles') ], n = lists.map((l) => l.querySelectorAll('.u-tile-i').length);
		const phone = window.matchMedia('(max-width: 768px)').matches, show = n.map(() => 0);
		let room = phone ? Infinity : Math.floor((v.widgets.clientWidth - 26 - (lists.length - 1) * (GAP - TILE + 40)) / TILE);

		/* one each in turn; the radios, few as they are, always */
		lists.forEach((l, k) => { if (l.parentNode.classList.contains('aps')) { show[k] = n[k]; room -= n[k]; } });
		for (let more = true; more && room > 0;) {
			more = false;
			n.forEach((max, k) => { if (show[k] < max && room > 0) { show[k]++; room--; more = true; } });
		}
		lists.forEach((l, k) => l.querySelectorAll('.u-tile-i').forEach((t, i) => { t.hidden = i >= show[k]; }));
	},

	/* Top Radios | Top Clients | Top Apps in one card; the ring is the share of the traffic */
	topCard(v, keys, radios, N) {
		const s = v.snap;

		/* no WiFi: the line in its card says so once */
		if (!radios.length && keys.length > 1)
			keys = keys.filter((k) => k != 'aps');

		const bytes = (c) => (c.rx_bytes || 0) + (c.tx_bytes || 0), sum = (l, of) => l.reduce((n, x) => n + of(x), 0);
		const tile = (href, tip, glyph, label, part) => E('a', { 'class': 'u-tile-i', 'href': href, 'data-tip': part > 0 ? `${tip} · ${part < .01 ? '<1' : Math.round(part * 100)}%` : tip },
			[ share(glyph, part), E('span', { 'class': 'u-tile-l' }, [ label ]) ]);
		const empty = (t) => E('div', { 'class': 'u-wempty' }, [ t ]);
		const col = {
			aps: () => {
				const online = s.clients.filter((c) => c.online && c.wireless), all = sum(online, bytes);

				/* dead scales say nothing: one line instead */
				if (!radios.length || !all)
					return empty(!s.radios.length ? _('No Access Points') : !radios.length ? _('WiFi is off') : _('No WiFi traffic yet'));
				return radios.map((r) => {
					const mine = sum(online.filter((c) => c.wireless.iface?.radio?.name == r.name), bytes), n = sum(r.ifaces, (w) => w.clients.length);

					return tile(L.url('admin/settings/wifi'), `${r.band} · ${n == 1 ? _('1 client') : _('%d clients').format(n)}${mine ? ` · ${data.fmtBytes(mine)}` : ''}`, cui.icon('wifi'), r.band, mine / all);
				});
			},
			clients: () => {
				const here = this.clients(v), all = sum(here, bytes), list = here.map((c) => [ c, bytes(c) ]).sort((a, b) => b[1] - a[1]).slice(0, CLIENTS);

				return list.length ? list.map(([ c, n ]) => tile(L.url('admin/clients') + `#client=${c.mac}`, `${c.display}${n ? ` · ${data.fmtBytes(n)}` : ''}`,
					cui.client(c, 24), c.display, all ? n / all : 0)) : empty(s.passthrough?.up || s.bridge ? _('Your devices are on the router behind this one') : _('No Active Clients'));
			},
			apps: () => {
				/* what the recorder of Flows recognised, by the number of connections; else protocols, by their traffic */
				const top = v.topApps, list = top ?? v.apps ?? [], of = (a) => top ? a.n : a.bytes, all = sum(list, of);
				/* the rest comes last */
				const shown = list.filter((a) => a.name != apps.OTHER).slice(0, APPS - 1).concat(list.filter((a) => a.name == apps.OTHER));

				return all ? shown.map((a) => tile(L.url('admin/insights'), `${a.name} · ${top ? a.n == 1 ? _('1 connection in the last day') : _('%s connections in the last day').format(a.n.toLocaleString()) : data.fmtBytes(a.bytes)}`,
					picture(a, 24), a.name, of(a) / all)) :
					empty(v.apps === undefined && top === undefined ? '…' : v.apps || top ? _('No application traffic yet') : _('The bandwidth monitor is not running'));
			}
		};

		return E('section', { 'class': 'u-box u-dtop' }, [ E('div', { 'class': 'u-dtop-r' }, keys.map((k) => E('div', { 'class': `u-dtop-c ${k}` }, [
			E('div', { 'class': 'u-dtop-h' }, [ N[k] ]), E('div', { 'class': 'u-tiles' }, col[k]()) ]))) ]);
	},

	/*
	 * Band, TX retries, WiFi connectivity and signal in one card, from the
	 * associated clients of the chosen band: retries per transmitted frame
	 * since each client joined (iwinfo), connectivity as the share of clients
	 * that are authorized and have an IPv4 address, and where each client is
	 * on the signal ruler. Tries to join that failed are not counted anywhere.
	 */
	wifiCard(v, keys, wclients, N) {
		if (!v.snap.radios.length)
			return '';
		if (!v.snap.radios.some(radioOn))
			return E('section', { 'class': 'u-box u-dwifi u-doff' }, [ cui.icon('wifi-off'), E('span', {}, [ _('WiFi is off.') ]), E('a', { 'href': L.url('admin/settings/wifi') }, [ _('Turn On WiFi') ]) ]);

		const bands = [ '2g', '5g', '6g' ].map((b) => data.BAND[b]);
		const have = (b) => v.snap.radios.some((r) => r.band == b);
		const saved = cui.store('cortex.dash.band');
		const band = v.band ||= have(saved) ? saved : bands.filter(have)[1] || bands.filter(have)[0] || data.BAND['5g'];
		const cl = wclients.filter((c) => c.wireless.iface?.radio?.band == band);
		const n = cl.length;
		const pct = (k) => n ? Math.round(k / n * 100) : null;
		const none = E('div', { 'class': 'u-wempty sm' }, [ _('No WiFi Clients') ]);
		const head = (t, extra) => E('div', { 'class': 'u-dw-h' }, [ E('span', {}, [ t ]), extra || '' ]);
		const parts = {
			retries: () => {
				const cnt = RETRY.map(() => 0);

				cl.forEach((c) => {
					const tx = c.wireless.sta?.tx || {};
					const r = tx.packets ? tx.retries / tx.packets * 100 : 0;

					cnt[RETRY.findIndex((t) => r >= t)]++;
				});

				return E('div', { 'class': 'u-dw' }, [ head(N.retries), E('div', { 'class': 'u-dretry', 'data-tip': _('Clients by repeated frames, counted since each one connected') }, [
					E('div', {}, cnt.map((c, i) => E('i', { 'class': `r${i}${c ? ' on' : ''}` }, [ c ? String(c) : '' ]))),
					E('div', {}, [ EDGE, ...RETRY ].map((t, i) => E('span', {}, [ i ? `${t}%` : `${t}%+` ]))) ]),
				n ? '' : none ]);
			},
			connectivity: () => {
				const steps = [ [ _('Authentication'), pct(cl.filter((c) => c.wireless.sta?.authorized !== false).length), _('Connected clients that are authorized') ],
					[ _('DHCP'), pct(cl.filter((c) => c.ipaddrs.length).length), _('Connected clients that have an IPv4 address') ] ];

				return E('div', { 'class': 'u-dw' }, [ head(N.connectivity, n ? E('span', { 'class': 'u-muted' }, [ _('Success'), ' ', E('span', { 'class': 'u-dok' }, [ `${Math.min(...steps.map((x) => x[1]))}%` ]) ]) : ''),
					E('div', { 'class': 'u-dsteps' }, steps.map(([ t, p, tip ]) => E('div', { 'data-tip': tip }, [ E('b', { 'class': p != null ? 'ok' : '' }, [ t ]), E('span', {}, [ p != null ? `${p}%` : '' ]) ]))),
					n ? '' : none ]);
			},
			signal: () => {
				const at = cl.filter((c) => c.signal != null).sort((a, b) => a.signal - b.signal), med = at[at.length >> 1]?.signal;
				const [ cls, word ] = experience(med);

				return E('div', { 'class': 'u-ddens' }, [
					E('div', { 'class': 'u-ddens-h', 'data-tip': at.length ? _('Median signal %d dBm').format(med) : null }, at.length ? [ E('span', { 'class': cls }, [ cui.icon(cls == 'u-dok' ? 'circle-check' : 'triangle-alert') ]), E('span', { 'class': cls }, [ _('WiFi Signal is %s').format(word) ]) ] : [ N.signal ]),
					E('div', { 'class': 'u-druler' }, [
						E('div', { 'class': 'u-druler-p' }, at.map((c) => E('a', { 'href': L.url('admin/clients') + `#client=${c.mac}`, 'class': experience(c.signal)[0], 'aria-label': c.display,
							'style': `left:${(Math.max(0, Math.min(1, (c.signal - WEAK) / (STRONG - WEAK))) * 100).toFixed(1)}%`, 'data-tip': `${c.display} · ${c.signal} dBm` }, [ cui.client(c, 14) ]))),
						E('div', { 'class': 'u-druler-b' }), E('div'),
						E('div', { 'class': 'u-druler-l' }, Array.from({ length: (STRONG - WEAK) / 5 + 1 }, (x, i) => E('span', {}, [ String(WEAK + i * 5) ]))) ]),
					n ? '' : none ]);
			}
		};
		const pick = E('div', { 'class': 'u-dband', 'role': 'group', 'aria-label': _('Band') }, bands.filter(have).map((b) => E('button', {
			'type': 'button', 'class': b == band ? 'on' : '', 'aria-pressed': String(b == band),
			'click': () => { v.band = b; cui.store('cortex.dash.band', b); this.draw(v); } }, [ b ])));
		const row = keys.filter((k) => k != 'signal');

		return E('section', { 'class': 'u-box u-dwifi' }, [
			E('div', { 'class': `u-dwifi-r n${row.length}` }, [ pick, ...row.map((k) => parts[k]()) ]),
			keys.includes('signal') ? parts.signal() : ''
		]);
	},

	/* Stored widget order and visibility (this browser). */
	layout() {
		const saved = cui.store('cortex.dash.widgets');

		return Array.isArray(saved) ? saved.filter((k) => this.names()[k]) : DEFAULT;
	},

	names() {
		return { aps: _('Top Radios'), clients: _('Top Clients'), apps: _('Top Apps'), retries: _('AP Radio TX Retries'), connectivity: _('WiFi Connectivity'),
			signal: _('WiFi Signal'), calls: _('Phone Calls'), traffic: _('Application'), tech: _('WiFi Technology'), channels: _('Active Channels'), devices: _('Most Common Devices') };
	},

	/*
	 * The Dashboard Widgets drawer: a group of widgets with a small drawing
	 * of its card, one Reorder mode for the groups (drag the grip, or arrow
	 * keys on it) and Restore Default at the foot.
	 */
	customize(v) {
		const names = this.names(), TITLE = { top: _('Most Active'), wifi: _('WiFi'), rings: _('Charts') };
		const title = (g) => TITLE[g] ?? names[GROUPS[g][0]];
		const panel = v.wpanel ??= new cui.Panel({ onclose: () => { v.reorder = false; } });
		const save = (list) => { cui.store('cortex.dash.widgets', list); this.draw(v); panel.draw(); v.loadCalls?.(); };

		v.lpanel?.close();
		v.ipanel?.close();

		const render = () => {
			const on = this.layout();
			/* the groups as they stand on the page; those without a widget keep their place in the list */
			const order = v.worder ??= [ ...new Set([ ...on.map((k) => Object.keys(GROUPS).find((g) => GROUPS[g].includes(k))), ...Object.keys(GROUPS) ]) ];
			const list = (shown) => order.flatMap((g) => GROUPS[g].filter(shown));
			const keep = () => save(list((k) => on.includes(k)));
			const move = (g, d) => {
				const i = order.indexOf(g);

				if (i + d < 0 || i + d >= order.length)
					return;

				order.splice(i, 1);
				order.splice(i + d, 0, g);
				keep();
				panel.body.querySelector(`[data-k="${g}"] .u-wgrip`)?.focus();
			};
			const drag = (ev) => {
				const row = ev.currentTarget.closest('.u-wgroup'), all = row.parentNode;

				/* window listeners: moving the row in the DOM drops pointer capture */
				const mv = (e) => all.insertBefore(row, [ ...all.children ].filter((x) => x != row && e.clientY < x.getBoundingClientRect().top + x.offsetHeight / 2)[0] || null);
				const up = () => {
					const next = [ ...all.children ].map((x) => x.dataset.k);

					[ 'pointermove', 'pointerup', 'pointercancel' ].forEach((t) => window.removeEventListener(t, t == 'pointermove' ? mv : up));
					row.classList.remove('drag');
					if (next.join() != order.join()) {
						order.splice(0, order.length, ...next);
						keep();
					}
				};

				ev.preventDefault();
				row.classList.add('drag');
				[ 'pointermove', 'pointerup', 'pointercancel' ].forEach((t) => window.addEventListener(t, t == 'pointermove' ? mv : up));
			};

			return E('div', { 'class': 'u-wpanel' }, [
				E('button', { 'type': 'button', 'class': 'u-link u-wreorder', 'click': () => { v.reorder = !v.reorder; panel.draw(); } }, [ v.reorder ? _('Done') : _('Reorder') ]),
				E('div', { 'class': 'u-wlist' }, order.map((g) => E('section', { 'class': 'u-wgroup', 'data-k': g }, [
					E('header', {}, [ E('strong', {}, [ title(g) ]), v.reorder ? E('button', { 'type': 'button', 'class': 'u-wgrip', 'aria-label': _('Move %s (arrow keys)').format(title(g)),
						'pointerdown': drag, 'keydown': (ev) => { if (/^Arrow(Up|Down)$/.test(ev.key)) { ev.preventDefault(); move(g, ev.key == 'ArrowUp' ? -1 : 1); } } }) : '' ]),
					E('div', { 'class': `u-wdraw ${g}`, 'aria-hidden': 'true' }, Array.from({ length: 8 }, () => E('i'))),
					...GROUPS[g].map((k) => E('label', { 'class': 'u-check' }, [ E('input', { 'type': 'checkbox', 'checked': on.includes(k) ? '' : null,
						'change': (ev) => save(list((x) => x == k ? ev.target.checked : on.includes(x))) }), E('span', {}, [ names[k] ]) ]))
				]))),
				cui.note(_('The chart stays at the top. Choices are kept in this browser.')),
				E('div', { 'class': 'u-wfoot' }, [ E('button', { 'type': 'button', 'class': 'u-link u-wrestore',
					'disabled': JSON.stringify(on) == JSON.stringify(DEFAULT) ? '' : null,
					'click': () => { v.worder = null; v.reorder = false; save(null); } }, [ _('Restore Default') ]) ])
			]);
		};

		panel.open(_('Dashboard Widgets'), [ { id: 'widgets', icon: 'layout-grid', label: _('Dashboard Widgets'), render } ], 'widgets');
	}
});
