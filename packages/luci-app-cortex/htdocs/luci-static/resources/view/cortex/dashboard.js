'use strict';
'require view';
'require poll';
'require dom';
'require rpc';
'require cortex.data as data';

/*
 * Cortex dashboard: device summary, internet/LAN, live throughput,
 * system health, clients, Wi-Fi, ports and the most recent clients.
 * Licensed to the public under the Apache License 2.0.
 */

const callCpuOnline = rpc.declare({ object: 'file', method: 'read', params: [ 'path' ], expect: { 'data': '' } });
const SAMPLES = 60;
const TICK = 3;

function card(title, icon, opts, body) {
	opts = opts || {};

	return E('section', { 'class': `cx-card ${opts.cls || ''}` }, [
		E('header', { 'class': 'cx-card-head' }, [
			data.icon(icon, 'cx-icon cx-card-icon'),
			E('h3', {}, [ title ]),
			opts.link ? E('a', { 'class': 'cx-card-link', 'href': opts.link }, [ opts.linkText || _('View'), data.icon('chevron-right', 'cx-icon') ]) : '',
			opts.extra || ''
		]),
		E('div', { 'class': 'cx-card-body' }, body)
	]);
}

function kv(rows) {
	return E('dl', { 'class': 'cx-kv' }, rows.filter((r) => r && r[1] != null && r[1] !== '').map((r) => [
		E('dt', {}, [ r[0] ]),
		E('dd', {}, [ r[1] ])
	]).flat());
}

function ring(pct, label, sub, tone) {
	const r = 34, c = 2 * Math.PI * r;
	const p = Math.max(0, Math.min(100, pct || 0));
	const ns = 'http://www.w3.org/2000/svg';
	const svg = document.createElementNS(ns, 'svg');

	svg.setAttribute('viewBox', '0 0 80 80');
	svg.setAttribute('class', 'cx-ring-svg');
	svg.innerHTML = `<circle cx="40" cy="40" r="${r}" class="cx-ring-track"/>` +
		`<circle cx="40" cy="40" r="${r}" class="cx-ring-val" stroke-dasharray="${(c * p / 100).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 40 40)"/>`;

	return E('div', { 'class': `cx-ring ${tone || (p >= 90 ? 'bad' : p >= 70 ? 'warn' : '')}` }, [
		E('div', { 'class': 'cx-ring-fig' }, [ svg, E('span', { 'class': 'cx-ring-pct' }, [ `${Math.round(p)}%` ]) ]),
		E('div', { 'class': 'cx-ring-label' }, [ label ]),
		E('div', { 'class': 'cx-ring-sub' }, [ sub || '' ])
	]);
}

function bar(pct, title, sub) {
	const p = Math.max(0, Math.min(100, pct || 0));

	return E('div', { 'class': 'cx-meter' }, [
		E('div', { 'class': 'cx-meter-top' }, [ E('span', {}, [ title ]), E('span', { 'class': 'cx-muted' }, [ sub ]) ]),
		E('div', { 'class': `cx-meter-bar ${p >= 90 ? 'bad' : p >= 70 ? 'warn' : ''}` }, [ E('i', { 'style': `width:${p.toFixed(1)}%` }) ])
	]);
}

function pill(text, tone) {
	return E('span', { 'class': `cx-pill ${tone || ''}` }, [ text ]);
}

return view.extend({
	load() {
		data.useStyles();

		return Promise.all([
			data.load(),
			L.resolveDefault(callCpuOnline('/sys/devices/system/cpu/online'), '')
		]);
	},

	render([ snap, cpus ]) {
		const m = String(cpus || '').trim().match(/(\d+)\s*$/);

		this.ncpu = m ? (+m[1] + 1) : 1;
		this.samples = [];
		this.last = null;
		this.snap = snap;
		this.dev = data.trafficDevice(snap);

		this.grid = E('div', { 'class': 'cx-grid' });
		this.chart = E('div', { 'class': 'cx-chart' });
		this.rates = E('div', { 'class': 'cx-rates' });

		const root = E('div', { 'class': 'cx-app cx-dash' }, [
			E('h2', { 'class': 'cx-page-title' }, [ _('Dashboard') ]),
			this.grid
		]);

		this.draw(snap);
		this.drawChart();

		/* Two quick samples so the chart has a line straight away. */
		this.tick().then(() => window.setTimeout(() => this.tick(), 1200));
		poll.add(() => this.tick(), TICK);
		poll.add(() => data.load().then((s) => { this.snap = s; this.draw(s); }), 30);

		return root;
	},

	draw(snap) {
		dom.content(this.grid, [
			this.heroCard(snap),
			this.internetCard(snap),
			this.trafficCard(snap),
			this.systemCard(snap),
			this.clientsCard(snap),
			this.wifiCard(snap),
			this.portsCard(snap),
			this.recentCard(snap)
		]);
	},

	heroCard(snap) {
		const b = snap.board || {}, i = snap.info || {};
		const load = ((i.load || [])[0] || 0) / 65536;
		const mem = i.memory || {};
		const memPct = mem.total ? 100 * (mem.total - (mem.available ?? mem.free)) / mem.total : 0;
		const online = snap.clients.filter((c) => c.online).length;

		return E('section', { 'class': 'cx-card cx-hero span-12' }, [
			E('div', { 'class': 'cx-hero-dev' }, [
				E('div', { 'class': 'cx-hero-icon' }, [ data.icon('router') ]),
				E('div', {}, [
					E('div', { 'class': 'cx-hero-name' }, [ b.hostname || '?', pill(_('Online'), 'ok') ]),
					E('div', { 'class': 'cx-hero-sub' }, [
						[ b.model, b.release ? `${b.release.distribution} ${b.release.version}` : null, b.kernel ? `Linux ${b.kernel}` : null ].filter(Boolean).join(' · ')
					])
				])
			]),
			E('div', { 'class': 'cx-hero-stats' }, [
				this.stat(_('Uptime'), data.fmtDuration(i.uptime)),
				this.stat(_('Clients'), String(online)),
				this.stat(_('CPU load'), load.toFixed(2)),
				this.stat(_('Memory'), `${Math.round(memPct)}%`)
			])
		]);
	},

	stat(label, value) {
		return E('div', { 'class': 'cx-stat' }, [
			E('div', { 'class': 'cx-stat-val' }, [ value ]),
			E('div', { 'class': 'cx-stat-label' }, [ label ])
		]);
	},

	internetCard(snap) {
		const wan = snap.wans[0];
		const lan = snap.lan;
		const addr = (i) => ((i?.['ipv4-address'] || [])[0]);
		const lanAddr = addr(lan);
		let state, tone, rows = [], note = null;

		if (wan) {
			const a = addr(wan);
			const dns = (wan['dns-server'] || []).join(', ');
			const gw = ((wan.route || []).filter((r) => r.target == '0.0.0.0')[0] || {}).nexthop;

			state = wan.up ? _('Connected') : _('Disconnected');
			tone = wan.up ? 'ok' : 'bad';
			rows = [
				[ _('Interface'), `${wan.interface} (${wan.proto})` ],
				[ _('Address'), a ? `${a.address}/${a.mask}` : '—' ],
				[ _('Gateway'), gw ],
				[ _('DNS'), dns ],
				[ _('Uptime'), wan.up ? data.fmtDuration(wan.uptime) : null ]
			];
		}
		else if (snap.uplink) {
			state = _('Via LAN gateway');
			tone = 'ok';
			rows = [
				[ _('Gateway'), snap.uplink.gateway ],
				[ _('Interface'), `${snap.uplink.iface.interface} (${snap.uplink.iface.proto})` ],
				[ _('DNS'), (snap.uplink.iface['dns-server'] || []).join(', ') ]
			];
		}
		else {
			state = _('No uplink');
			tone = 'idle';
			note = E('p', { 'class': 'cx-muted cx-note' }, [
				_('No WAN interface is configured and there is no default route.'), ' ',
				E('a', { 'href': L.url('admin/network/network') }, [ _('Interfaces') ])
			]);
		}

		rows.push([ _('LAN'), lanAddr ? `${lanAddr.address}/${lanAddr.mask}` : '—' ]);

		return card(_('Internet'), 'globe', { cls: 'span-4', link: L.url('admin/network/network'), linkText: _('Interfaces') }, [
			E('div', { 'class': 'cx-status-line' }, [
				E('span', { 'class': `cx-status-dot ${tone}` }),
				E('span', { 'class': 'cx-status-text' }, [ state ])
			]),
			kv(rows),
			note || ''
		]);
	},

	trafficCard(snap) {
		const label = this.dev ? `${this.dev.label} · ${this.dev.name}` : _('no interface');

		return card(_('Throughput'), 'activity', { cls: 'span-8', extra: E('span', { 'class': 'cx-card-meta' }, [ label ]) }, [
			this.rates,
			this.chart
		]);
	},

	systemCard(snap) {
		const i = snap.info || {};
		const mem = i.memory || {};
		const load = (i.load || []).map((l) => (l / 65536).toFixed(2));
		const cpuPct = 100 * ((i.load || [])[0] || 0) / 65536 / this.ncpu;
		const memUsed = mem.total ? mem.total - (mem.available ?? mem.free) : 0;
		const root = i.root || {}, tmp = i.tmp || {};

		return card(_('System'), 'cpu', { cls: 'span-4', link: L.url('admin/status/overview'), linkText: _('Status') }, [
			E('div', { 'class': 'cx-rings' }, [
				ring(cpuPct, _('CPU'), `${_('Load')} ${load.join(' ')}`),
				ring(mem.total ? 100 * memUsed / mem.total : 0, _('Memory'), `${data.fmtBytes(memUsed)} / ${data.fmtBytes(mem.total)}`)
			]),
			root.total ? bar(100 * (root.total - root.avail) / root.total, _('Storage'), `${data.fmtBytes((root.total - root.avail) * 1024)} / ${data.fmtBytes(root.total * 1024)}`) : '',
			tmp.total ? bar(100 * tmp.used / tmp.total, _('Temporary'), `${data.fmtBytes(tmp.used * 1024)} / ${data.fmtBytes(tmp.total * 1024)}`) : ''
		]);
	},

	clientsCard(snap) {
		const all = snap.clients.filter((c) => c.online);
		const wifi = all.filter((c) => c.wireless);
		const wired = all.length - wifi.length;
		const pct = (n) => all.length ? (100 * n / all.length) : 0;
		const bands = {};

		wifi.forEach((c) => { bands[c.wireless.iface.radio.band] = (bands[c.wireless.iface.radio.band] || 0) + 1; });

		return card(_('Clients'), 'users', { cls: 'span-4', link: L.url('admin/clients'), linkText: _('All clients') }, [
			E('div', { 'class': 'cx-bignum' }, [ String(all.length), E('span', {}, [ _('connected') ]) ]),
			E('div', { 'class': 'cx-split' }, [
				E('i', { 'class': 'a', 'style': `width:${pct(wired)}%` }),
				E('i', { 'class': 'b', 'style': `width:${pct(wifi.length)}%` })
			]),
			E('ul', { 'class': 'cx-legend' }, [
				E('li', {}, [ E('i', { 'class': 'a' }), data.icon('cable'), _('Wired'), E('b', {}, [ String(wired) ]) ]),
				E('li', {}, [ E('i', { 'class': 'b' }), data.icon('wifi'), _('Wi-Fi'), E('b', {}, [ String(wifi.length) ]) ])
			].concat(Object.keys(bands).sort().map((b) =>
				E('li', { 'class': 'sub' }, [ b, E('b', {}, [ String(bands[b]) ]) ]))))
		]);
	},

	wifiCard(snap) {
		const body = snap.radios.length ? snap.radios.map((r) => {
			const n = r.ifaces.reduce((s, w) => s + w.clients.length, 0);
			const ssids = r.ifaces.map((w) => w.ssid).filter(Boolean);
			const state = r.disabled ? pill(_('Disabled'), 'idle') : r.up ? pill(_('Active'), 'ok') : pill(_('Down'), 'bad');

			return E('div', { 'class': `cx-radio ${r.disabled || !r.up ? 'off' : ''}` }, [
				E('div', { 'class': 'cx-radio-icon' }, [ data.icon(r.disabled ? 'wifi-off' : 'wifi') ]),
				E('div', { 'class': 'cx-radio-main' }, [
					E('div', { 'class': 'cx-radio-title' }, [ r.band, state ]),
					E('div', { 'class': 'cx-muted' }, [
						[ r.channel ? `${_('Channel')} ${r.channel}` : null, r.htmode, r.txpower != null ? `${r.txpower} dBm` : null ].filter(Boolean).join(' · ') || r.name
					]),
					ssids.length ? E('div', { 'class': 'cx-chips' }, ssids.map((s) => E('span', { 'class': 'cx-chip' }, [ s ]))) : ''
				]),
				E('div', { 'class': 'cx-radio-count', 'title': _('Clients') }, [ String(n), data.icon('users') ])
			]);
		}) : [ E('p', { 'class': 'cx-muted' }, [ _('No wireless hardware detected.') ]) ];

		return card(_('Wi-Fi'), 'wifi', { cls: 'span-4', link: L.url('admin/network/wireless'), linkText: _('Wireless') }, body);
	},

	portsCard(snap) {
		const ports = snap.ports.slice().sort((a, b) => (a.role == 'wan') - (b.role == 'wan') || String(a.device).localeCompare(b.device, undefined, { numeric: true }));

		return card(_('Ports'), 'ethernet-port', { cls: 'span-12', link: L.url('admin/network/network'), linkText: _('Interfaces') }, [
			ports.length ? E('div', { 'class': 'cx-ports' }, ports.map((p) => E('div', {
				'class': `cx-port ${p.up ? 'up' : 'down'} ${p.role == 'wan' ? 'wan' : ''}`,
				'title': `${p.device}${p.duplex ? ` · ${p.duplex} duplex` : ''}`
			}, [
				E('div', { 'class': 'cx-jack' }, [ E('i'), E('span', {}, [ p.up ? (p.speed >= 1000 ? `${p.speed / 1000}G` : `${p.speed || '?'}M`) : '' ]) ]),
				E('div', { 'class': 'cx-port-label' }, [ p.label ]),
				E('div', { 'class': 'cx-port-sub' }, [
					p.up ? `↓ ${data.fmtBytes(p.stats.rx_bytes)}  ↑ ${data.fmtBytes(p.stats.tx_bytes)}` : _('No link')
				]),
				p.clients.length ? E('div', { 'class': 'cx-port-sub' }, [ N_(p.clients.length, '%d client', '%d clients').format(p.clients.length) ]) : ''
			]))) : E('p', { 'class': 'cx-muted' }, [ _('No built-in Ethernet ports reported.') ])
		]);
	},

	recentCard(snap) {
		const list = snap.clients.filter((c) => c.online).slice(0, 8);

		return card(_('Client devices'), 'monitor-smartphone', { cls: 'span-12', link: L.url('admin/clients'), linkText: _('All clients') }, [
			list.length ? E('table', { 'class': 'cx-table' }, [
				E('thead', {}, E('tr', {}, [
					E('th', {}, [ _('Name') ]), E('th', { 'class': 'hide-xs' }, [ _('Connection') ]), E('th', { 'class': 'hide-xs' }, [ _('IP address') ]),
					E('th', { 'class': 'hide-sm' }, [ _('MAC address') ]), E('th', { 'class': 'hide-sm' }, [ _('Signal') ])
				])),
				E('tbody', {}, list.map((c) => E('tr', {}, [
					E('td', {}, [ E('span', { 'class': 'cx-client' }, [
						E('span', { 'class': `cx-avatar ${c.wireless ? 'w' : ''}` }, [ data.icon(c.kind) ]),
						E('span', { 'class': 'cx-client-name' }, [
							E('span', {}, [ c.display ]),
							c.gateway ? pill(_('Gateway'), 'info') : '',
							E('span', { 'class': 'cx-client-sub' }, [ [ c.via, c.ip ].filter(Boolean).join(' · ') ])
						])
					]) ]),
					E('td', { 'class': 'hide-xs' }, [ c.via ]),
					E('td', { 'class': 'cx-mono hide-xs' }, [ c.ip || '—' ]),
					E('td', { 'class': 'cx-mono hide-sm' }, [ c.mac ]),
					E('td', { 'class': 'hide-sm' }, [ c.wireless ? data.signalBars(c.signal) : E('span', { 'class': 'cx-muted' }, [ '—' ]) ])
				])))
			]) : E('p', { 'class': 'cx-muted' }, [ _('No clients seen yet.') ])
		]);
	},

	tick() {
		if (!this.dev)
			return Promise.resolve();

		return data.devStatus(this.dev.name).then((st) => {
			const s = st?.statistics;
			const now = Date.now();

			if (!s)
				return;

			if (this.last) {
				const dt = (now - this.last.t) / 1000;

				if (dt > 0) {
					this.samples.push({
						rx: Math.max(0, (s.rx_bytes - this.last.rx) * 8 / dt),
						tx: Math.max(0, (s.tx_bytes - this.last.tx) * 8 / dt)
					});

					if (this.samples.length > SAMPLES)
						this.samples.shift();
				}
			}

			this.last = { t: now, rx: s.rx_bytes, tx: s.tx_bytes };
			this.drawChart();
		});
	},

	drawChart() {
		const W = 600, H = 150;
		const s = this.samples;
		const peak = s.reduce((m, x) => Math.max(m, x.rx, x.tx), 0);
		const top = Math.max(peak * 1.15, 8000);
		const step = W / (SAMPLES - 1);
		const x0 = W - (s.length - 1) * step;
		const pts = (k) => s.map((v, i) => `${(x0 + i * step).toFixed(1)},${(H - (v[k] / top) * (H - 6)).toFixed(1)}`);
		const area = (k) => s.length > 1 ? `M${x0.toFixed(1)},${H} L${pts(k).join(' L')} L${W},${H} Z` : '';
		const line = (k) => s.length > 1 ? `M${pts(k).join(' L')}` : '';
		const cur = s[s.length - 1] || { rx: 0, tx: 0 };
		const grid = [ 0.25, 0.5, 0.75 ].map((f) => `<line x1="0" x2="${W}" y1="${(H * f).toFixed(1)}" y2="${(H * f).toFixed(1)}" class="cx-chart-grid"/>`).join('');

		dom.content(this.rates, [
			E('div', { 'class': 'cx-rate rx' }, [ data.icon('arrow-down'), E('div', {}, [ E('b', {}, [ data.fmtRate(cur.rx) ]), E('span', {}, [ _('Download') ]) ]) ]),
			E('div', { 'class': 'cx-rate tx' }, [ data.icon('arrow-up'), E('div', {}, [ E('b', {}, [ data.fmtRate(cur.tx) ]), E('span', {}, [ _('Upload') ]) ]) ]),
			E('div', { 'class': 'cx-rate peak' }, [ E('div', {}, [ E('b', {}, [ data.fmtRate(peak) ]), E('span', {}, [ _('Peak (3 min)') ]) ]) ])
		]);

		this.chart.innerHTML =
			`<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="cx-chart-svg">${grid}` +
			`<path d="${area('rx')}" class="cx-area rx"/><path d="${area('tx')}" class="cx-area tx"/>` +
			`<path d="${line('rx')}" class="cx-line rx"/><path d="${line('tx')}" class="cx-line tx"/></svg>` +
			`<div class="cx-chart-scale"><span>${data.fmtRate(top)}</span><span>${data.fmtRate(top / 2)}</span><span>0</span></div>` +
			(s.length < 2 ? `<div class="cx-chart-wait">${_('Collecting samples…')}</div>` : '');
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
