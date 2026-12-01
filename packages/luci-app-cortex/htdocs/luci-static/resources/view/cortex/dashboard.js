'use strict';
'require view';
'require poll';
'require dom';
'require rpc';
'require cortex.data as data';
'require cortex.ui as cui';
'require cortex.slot as slot';
'require cortex.hw as hw';
'require cortex.chart as chart';
'require cortex.vlanui as vui';

/*
 * Cortex dashboard: a console column (this router, device counts, key
 * figures) and widgets (throughput history from collectd's rrd files, top
 * clients by traffic, ports, Wi-Fi), and a banner while a dual-slot board
 * runs a one-shot trial boot. Licensed to the public under the Apache
 * License 2.0.
 */

const callExec = rpc.declare({ object: 'file', method: 'exec', params: [ 'command', 'params' ] });

/* range -> [ rrd start, resolution (s), axis label step (s), label format, tooltip time format ] */
const RANGES = {
	'1h': [ '-1h', 30, 900, { hour: '2-digit', minute: '2-digit' }, { hour: 'numeric', minute: '2-digit', second: '2-digit' } ],
	'1d': [ '-1d', 300, 14400, { hour: 'numeric' }, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' } ],
	'1w': [ '-1w', 2100, 86400, { weekday: 'short' }, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' } ]
};

function box(title, body, extra, cls) {
	return E('section', { 'class': `u-box u-widget ${cls || ''}` }, [
		title ? E('header', { 'class': 'u-widget-h' }, [ E('span', {}, [ title ]), extra || '' ]) : ''
	].concat(body));
}

function chainItem(icon, n, label) {
	return E('span', { 'class': 'u-chain-i', 'data-tip': label }, [ cui.icon(icon), String(n) ]);
}

/* "timestamp: rx tx" lines from rrdtool fetch -> [{ t, rx, tx }] (bytes/s) */
function parseFetch(text) {
	const out = [];

	String(text || '').split('\n').forEach((l) => {
		const m = l.match(/^(\d+):\s+(\S+)\s+(\S+)/);

		if (m) {
			const v = (x) => { const n = parseFloat(x); return isFinite(n) ? n : null; };
			out.push({ t: +m[1], rx: v(m[2]), tx: v(m[3]) });
		}
	});

	return out;
}

return view.extend({
	load() {
		return Promise.all([ data.useStyles(), data.load(), slot.status(), hw.gpon(), hw.gponStatus() ]);
	},

	render([ , snap, st, gpon, gst ]) {
		this.snap = snap;
		this.gpon = gpon;
		this.gst = gst;
		this.dev = data.trafficDevice(snap);
		this.range = cui.store('cortex.dash.range') || '1h';
		this.live = null;

		this.console = E('div', { 'class': 'u-dcol' });
		this.chartBody = E('div', { 'class': 'u-chart-box' });
		this.widgets = E('div', { 'class': 'u-dgrid' });

		/* interactive throughput chart (cortex/chart.js), kept across polls */
		this.chart = chart.create({
			title: _('Throughput'),
			height: 220,
			series: [ { label: _('Download'), cls: 'down', arrow: '↓' }, { label: _('Upload'), cls: 'up', arrow: '↑' } ],
			fmt: (v) => data.fmtRate(v),
			hidden: cui.store('cortex.dash.hidden') || [],
			onToggle: (h) => cui.store('cortex.dash.hidden', h)
		});

		const legend = this.chart.legend;

		const root = E('div', { 'class': 'u-dash' }, [
			this.console,
			E('div', { 'class': 'u-dmain' }, [
				box(null, [
					E('div', { 'class': 'u-chart-bar' }, [
						E('div', { 'class': 'u-chart-title' }, [
							E('strong', {}, [ _('Throughput') ]),
							E('span', { 'class': 'u-muted' }, [ this.dev ? `${this.dev.label} · ${this.dev.name}` : '-' ])
						]),
						legend,
						cui.cap([ { id: '1h', label: '1h' }, { id: '1d', label: '1D' }, { id: '1w', label: '1W' } ], this.range, (r) => {
							this.range = r;
							cui.store('cortex.dash.range', r);
							this.history();
						}, 'u-cap-sm')
					]),
					this.chartBody
				], null, 'u-chart-card'),
				this.widgets
			])
		]);

		/* trial boot of the firmware slot: Keep OpenWrt / Return to stock */
		this.slotBox = E('div', {});
		const slotDraw = (s) => dom.content(this.slotBox, slot.banner(s, slotDraw));

		slotDraw(st);
		if (st)
			poll.add(() => slot.status().then(slotDraw), 60);

		this.draw();
		this.history();
		/* A second quick sample, so the live figure shows straight away. */
		this.tick().then(() => window.setTimeout(() => this.tick(), 1500));

		poll.add(() => this.tick(), 5);
		poll.add(() => data.load().then((s) => { this.snap = s; this.draw(); }), 30);
		poll.add(() => this.history(), 60);

		return E('div', {}, [ this.slotBox, root ]);
	},

	/* Live throughput from the traffic device's counters. */
	tick() {
		if (!this.dev)
			return Promise.resolve();

		return data.devStatus(this.dev.name).then((st) => {
			const s = st?.statistics;
			const now = Date.now();

			if (!s)
				return;

			if (this.last && now > this.last.t) {
				const dt = (now - this.last.t) / 1000;
				const rx = Math.max(0, (s.rx_bytes - this.last.rx) * 8 / dt);
				const tx = Math.max(0, (s.tx_bytes - this.last.tx) * 8 / dt);

				/* On the LAN bridge the router transmits what clients download. */
				this.live = (this.dev.label == 'LAN') ? [ tx, rx ] : [ rx, tx ];
			}

			this.last = { t: now, rx: s.rx_bytes, tx: s.tx_bytes };

			const el = document.getElementById('u-live');

			if (el && this.live)
				dom.content(el, this.rate2(this.live));
		});
	},

	rate2(r) {
		return [
			E('span', { 'class': 'u-down' }, [ '↓ ', data.fmtRate(r[0]) ]), ' ',
			E('span', { 'class': 'u-up' }, [ '↑ ', data.fmtRate(r[1]) ])
		];
	},

	/* Throughput history from collectd (RAM-backed, empty after a reboot). */
	history() {
		const host = this.snap.board?.hostname;
		const r = RANGES[this.range];

		if (!this.dev || !host) {
			this.chart.hide();
			dom.content(this.chartBody, cui.empty('chart-no-axes-column', _('No traffic source')));
			return Promise.resolve();
		}

		const file = `/tmp/rrd/${host}/interface-${this.dev.name}/if_octets.rrd`;

		return L.resolveDefault(callExec('/usr/bin/rrdtool', [ 'fetch', file, 'AVERAGE', '-s', r[0], '-r', String(r[1]) ]), null).then((res) => {
			const rows = (res && res.code == 0) ? parseFetch(res.stdout) : [];
			const lan = (this.dev.label == 'LAN');
			const down = rows.map((p) => (lan ? p.tx : p.rx));
			const up = rows.map((p) => (lan ? p.rx : p.tx));
			const have = down.filter((v) => v != null).length;

			if (have < 5) {
				this.chart.hide();
				dom.content(this.chartBody, cui.empty('chart-no-axes-column', _('Needs More Data'),
					res ? _('History is kept in RAM by the statistics service and starts again after each reboot.') :
						_('The statistics service (collectd with rrdtool) is not available.')));
				return;
			}

			const labels = [];
			const fmt = new Intl.DateTimeFormat(undefined, r[3]);

			rows.forEach((p, i) => {
				if (p.t % r[2] < r[1] && i > 2 && i < rows.length - 2)
					labels.push([ i, fmt.format(new Date(p.t * 1000)) ]);
			});

			this.chart.dtf = new Intl.DateTimeFormat(undefined, r[4]);
			this.chart.update({
				times: rows.map((p) => p.t * 1000),
				values: [ down.map((v) => v == null ? null : v * 8), up.map((v) => v == null ? null : v * 8) ],
				labels: labels
			});

			if (this.chartBody.firstChild !== this.chart.node)
				dom.content(this.chartBody, this.chart.node);
		});
	},

	draw() {
		const s = this.snap;
		const b = s.board || {};
		const info = s.info || {};
		const online = s.clients.filter((c) => c.online);
		const aps = s.radios.filter((r) => !r.disabled).length;
		const gw = s.uplink?.gateway;
		const lanIp = s.lan ? (s.lan['ipv4-address'] || [])[0]?.address : null;
		const mem = info.memory || {};
		const used = mem.total ? mem.total - (mem.available ?? mem.free) : 0;
		const usage = s.clients.reduce((n, c) => n + (c.rx_bytes || 0) + (c.tx_bytes || 0), 0);
		const haveNlbw = s.clients.some((c) => c.rx_bytes != null);

		dom.content(this.console, [
			E('section', { 'class': 'u-box u-console' }, [
				E('div', { 'class': 'u-ident' }, [
					E('span', { 'class': 'u-tile' }, [ cui.glyph('gateway') ]),
					E('div', {}, [
						E('strong', {}, [ b.hostname || '?' ]),
						E('div', { 'class': 'u-chain' }, [
							chainItem('router', 1, _('Gateway')),
							E('i', { 'class': 'u-chain-l' }),
							chainItem('ethernet-port', s.ports.filter((p) => p.up).length, _('Ports in use')),
							E('i', { 'class': 'u-chain-l dot' }),
							chainItem('wifi', aps, _('Radios on')),
							E('i', { 'class': 'u-chain-l dot' }),
							chainItem('monitor-smartphone', online.length, _('Clients online'))
						])
					])
				]),
				E('div', { 'class': 'u-console-kv' }, cui.kv([
					[ _('Gateway IP'), gw || '-' ],
					[ _('Fibre (GPON)'), this.gst || this.gpon ? E('a', { 'href': `${L.url('admin/settings/internet')}#fibre` },
						[ this.gst ? hw.gponText(this.gst).short : this.gpon.pon?.supported ? _('Driver loaded') : _('Not supported yet') ]) : null ],
					[ _('LAN IP'), lanIp ],
					[ _('System Uptime'), data.fmtDuration(info.uptime) ],
					[ E('small', {}, [ b.release ? `${b.release.distribution} ${b.release.version}` : '' ]), E('small', { 'class': 'u-muted' }, [ b.model || '' ]) ]
				])),
				E('div', { 'class': 'u-console-kv' }, cui.kv([
					[ _('Data Usage'), haveNlbw ? E('span', { 'data-tip': _('Traffic to and from outside the local networks in the current bandwidth monitor period (nlbwmon).') }, [ data.fmtBytes(usage) ]) : '-' ],
					[ _('Throughput'), E('span', { 'id': 'u-live' }, this.live ? this.rate2(this.live) : [ '-' ]) ]
				]))
			]),
			E('section', { 'class': 'u-box u-console' }, [
				E('div', { 'class': 'u-widget-h' }, [ E('span', {}, [ _('System') ]) ]),
				this.meter(_('Memory'), mem.total ? used / mem.total * 100 : 0, mem.total ? `${data.fmtBytes(used)} / ${data.fmtBytes(mem.total)}` : '-'),
				this.meter(_('Storage'), info.root?.total ? info.root.used / info.root.total * 100 : 0, info.root?.total ? `${data.fmtBytes(info.root.used * 1024)} / ${data.fmtBytes(info.root.total * 1024)}` : '-'),
				E('div', { 'class': 'u-console-kv' }, cui.kv([ [ _('Load Average'), (info.load || []).map((l) => (l / 65536).toFixed(2)).join(' · ') ] ]))
			]),
			E('a', { 'class': 'u-dlink', 'href': L.url('admin/status/overview') }, [ _('Status Overview') ])
		]);

		dom.content(this.widgets, [
			box(_('Top Clients'), this.topClients(s), E('a', { 'href': L.url('admin/clients') }, [ _('All') ]), 'u-w-wide'),
			box(_('Ports'), E('div', { 'class': 'u-pstrip' }, s.ports.map((p, i, all, vs = vui.summary(vui.fromSnap(s), p.device)) => E('a', {
				'class': 'u-pstrip-i',
				'href': L.url('admin/ports') + `#port=${p.device}`,
				'data-tip': vs?.text || null	/* VLAN port profile (cortex/vlanui.js) */
			}, [
				E('i', { 'class': `u-port ${!p.up ? 'down' : p.speed > 1000 ? 'mg' : p.speed == 1000 ? 'ge' : 'fe'}` }, [ String(p.label).replace(/\D+/g, '') || 'W' ]),
				E('span', {}, [ p.label ]),
				E('span', { 'class': 'u-muted' }, [ p.up ? `${p.speed} Mbps` : _('Down') ]),
				vs ? E('span', { 'class': 'u-muted', 'style': 'white-space:nowrap' }, [ vs.short ]) : ''
			])))),
			box(_('WiFi'), s.radios.length && s.radios.some((r) => !r.disabled) ?
				E('div', {}, cui.kv(s.radios.map((r) => [ r.band, r.disabled ? _('Disabled') : `${_('Channel')} ${r.channel ?? '?'} · ${r.ifaces.reduce((n, w) => n + w.clients.length, 0)} ${_('clients')}` ]))) :
				E('div', { 'class': 'u-empty sm' }, [ cui.icon('wifi-off'), E('strong', {}, [ _('WiFi is off') ]),
					E('a', { 'href': L.url('admin/network/wireless') }, [ _('Settings › WiFi') ]) ]))
		]);
	},

	meter(label, pct, text) {
		return E('div', { 'class': 'u-meter' }, [
			E('div', { 'class': 'u-kv' }, [ E('span', {}, [ label ]), E('span', {}, [ text ]) ]),
			E('div', { 'class': 'u-bar' }, [ E('i', { 'style': `width:${Math.min(100, pct).toFixed(1)}%` }) ])
		]);
	},

	topClients(s) {
		const list = s.clients.filter((c) => c.online)
			.map((c) => [ c, (c.rx_bytes || 0) + (c.tx_bytes || 0) ])
			.sort((a, b) => b[1] - a[1]).slice(0, 12);

		if (!list.length)
			return cui.empty('monitor-smartphone', _('No Active Clients'));

		return E('div', { 'class': 'u-tiles' }, list.map(([ c, n ]) => E('a', {
			'class': 'u-tile-i',
			'href': L.url('admin/clients') + `#client=${c.mac}`,
			'data-tip': `${c.display}${n ? ` · ${data.fmtBytes(n)}` : ''}`
		}, [ E('span', { 'class': 'u-tile-g' }, [ cui.glyph(c.kind) ]), E('span', { 'class': 'u-tile-l' }, [ c.display ]) ])));
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
