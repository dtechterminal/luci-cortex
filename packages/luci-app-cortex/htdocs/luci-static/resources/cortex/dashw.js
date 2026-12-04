'use strict';
'require baseclass';
'require dom';
'require cortex.data as data';
'require cortex.ui as cui';

/*
 * Parts of view/cortex/dashboard.js, kept apart so the view stays small:
 * the widget slots (Top APs, Top Clients, TX retries, WiFi connectivity,
 * signal, active channels, WiFi technology), the Dashboard Widgets
 * drawer, the throughput tooltip and the nlbwmon period. draw(v) and
 * customize(v) work on the view: v.snap, v.chanai, v.widgets.
 * Licensed to the public under the Apache License 2.0.
 */

const DEFAULT = [ 'aps', 'clients', 'retries', 'connectivity', 'signal' ];
const GEN = [ [ 7, 'WiFi 7', 'var(--u-blue)' ], [ '6e', 'WiFi 6E', 'var(--u-up)' ], [ 6, 'WiFi 6', 'var(--u-green)' ], [ 5, 'WiFi 5', 'var(--u-down)' ],
	[ 4, 'WiFi 4', 'var(--u-orange)' ], [ 0, _('Legacy'), 'var(--u-t4)' ] ];

/* WiFi generation of a client from the rate flags of its association */
function gen(c) {
	const s = c.wireless?.sta || {}, f = (k) => s.rx?.[k] || s.tx?.[k];

	return f('eht') ? 7 : f('he') ? (/^6/.test(c.wireless.iface?.radio?.band) ? '6e' : 6) : f('vht') ? 5 : f('ht') ? 4 : 0;
}

function box(title, body, extra, cls) {
	return E('section', { 'class': `u-box u-widget ${cls || ''}` }, [
		title ? E('header', { 'class': 'u-widget-h' }, [ E('span', {}, [ title ]), extra || '' ]) : ''
	].concat(body));
}

return baseclass.extend({
	box: box,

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

	/* the throughput chart's tooltip: average and peak per series */
	tooltip(date, d, i, hidden) {
		const time = d.times[i], start = d.times[i - 1] ?? (time - (d.times[i + 1] - time));
		const rows = [];
		const series = [ [ _('Avg. Download'), _('Peak Download'), 'down' ], [ _('Avg. Upload'), _('Peak Upload'), 'up' ] ];
		series.forEach(([ average, peak, cls ], k) => {
			if (!hidden.has(k)) {
				for (const [ label, samples ] of [ [ average, d.detail.avg ], [ peak, d.detail.peak ] ]) {
					const value = samples[k]?.[i];
					rows.push({ label, value: value == null ? '—' : data.fmtRate(value), cls });
				}
			}
		});
		for (const label of [ _('Avg. Latency'), _('Min. Latency'), _('Max. Latency'), _('Packet Loss') ])
			rows.push({ label, value: '—' });
		const title = time == null ? '' : Number.isFinite(start) && date.formatRange ? date.formatRange(start, time) : date.format(time);
		return { title, rows };
	},

	/* D02: the 10.6 widget slots, in the stored order; each shows its real
	   data or the reference empty state (no AP/client telemetry invented). */
	draw(v) {
		const s = v.snap;
		const on = this.layout();
		const wclients = s.clients.filter((c) => c.online && c.wireless);
		const radios = s.radios.filter((r) => !r.disabled);
		const N = this.names();
		const W = {
			aps: () => box(N.aps, radios.length ? E('div', { 'class': 'u-tiles' }, radios.map((r) => E('a', { 'class': 'u-tile-i', 'href': L.url('admin/settings/wifi'),
				'data-tip': `${r.band} · ${r.ifaces.reduce((n, w) => n + w.clients.length, 0)} ${_('clients')}` },
				[ E('span', { 'class': 'u-tile-g' }, [ cui.icon('wifi') ]), E('span', { 'class': 'u-tile-l' }, [ r.band ]) ]))) :
				E('div', { 'class': 'u-wempty' }, [ s.radios.length ? _('All radios are off') : _('No Access Points') ])),
			clients: () => box(N.clients, this.topClients(s), E('a', { 'href': L.url('admin/clients') }, [ _('All') ])),
			retries: () => box(N.retries, [ E('div', { 'class': 'u-wscale' }, [ '35%+', '25%', '20%', '15%', '10%', '5%', '0%' ].map((t, i) =>
				E('div', {}, [ E('i', { 'class': `r${i}` }), E('span', {}, [ t ]) ]))),
				E('div', { 'class': 'u-wempty sm' }, [ wclients.length ? _('Retry rates are not reported by these radios.') : _('No WiFi Clients') ]) ], null, 'u-w-half'),
			connectivity: () => box(N.connectivity, [ E('div', { 'class': 'u-wsteps' }, [ _('Association'), _('Authentication'), _('DHCP'), _('DNS') ].map((t) =>
				E('span', {}, [ t ]))), E('div', { 'class': 'u-wempty sm' }, [ wclients.length ? _('Connection attempts are not recorded.') : _('No WiFi Clients') ]) ], null, 'u-w-half'),
			signal: () => box(N.signal, [ E('div', { 'class': 'u-wsignal' }, [ E('div', { 'class': 'u-wsignal-bar' },
				wclients.filter((c) => c.signal != null).map((c) => E('i', { 'style': `left:${Math.max(0, Math.min(100, (c.signal + 90) / 60 * 100)).toFixed(1)}%`, 'data-tip': `${c.display} · ${c.signal} dBm` }))),
				E('div', { 'class': 'u-wsignal-l' }, [ -90, -85, -80, -75, -70, -65, -60, -55, -50, -45, -40, -35, -30 ].map((n) => E('span', {}, [ String(n) ]))) ]),
				wclients.length ? '' : E('div', { 'class': 'u-wempty sm' }, [ _('No WiFi Clients') ]) ]),
			channels: () => box(N.channels, radios.length ? radios.map((r) => {
				const ai = (v.chanai?.radios || []).filter((x) => x.name == r.name)[0];
				const busy = ai?.ext_busy, width = ai?.width || (/(\d+)$/.exec(r.htmode || '') || [])[1];

				return E('div', { 'class': 'u-wch' }, [ E('span', {}, [ r.band ]),
					E('strong', {}, [ (ai?.channel ?? r.channel) > 0 ? _('Ch %d').format(ai?.channel ?? r.channel) : _('Auto'), width ? ` · ${_('%d MHz').format(width)}` : '' ]),
					E('span', { 'class': 'u-bar', 'data-tip': _('Airtime used by other networks') }, [ E('i', { 'style': `width:${Math.round((busy || 0) * 100)}%` }) ]),
					E('span', {}, [ busy != null ? `${Math.round(busy * 100)}%` : '-' ]) ]);
			}) : E('div', { 'class': 'u-wempty sm' }, [ s.radios.length ? _('All radios are off') : _('No Radios') ]), null, 'u-w-half'),
			tech: () => {
				const n = {};

				wclients.forEach((c) => { const g = gen(c); n[g] = (n[g] || 0) + 1; });

				const list = GEN.filter(([ g ]) => n[g]);

				return box(N.tech, list.length ? [ E('div', { 'class': 'u-wtech' }, list.map(([ g, , c ]) => E('i', { 'style': `flex:${n[g]};background:${c}` }))),
					...list.map(([ g, l, c ]) => E('div', { 'class': 'u-wtech-l' }, [ E('i', { 'style': `background:${c}` }), E('span', {}, [ l ]), E('span', {}, [ String(n[g]) ]) ])) ] :
					E('div', { 'class': 'u-wempty sm' }, [ _('No WiFi Clients') ]), null, 'u-w-half');
			}
		};

		dom.content(v.widgets, on.filter((k) => W[k]).map((k) => W[k]()));
	},

	/* Stored widget order and visibility (this browser). */
	layout() {
		const saved = cui.store('cortex.dash.widgets');

		return Array.isArray(saved) ? saved.filter((k) => this.names()[k]) : DEFAULT;
	},

	names() {
		return { aps: _('Top APs'), clients: _('Top Clients'), retries: _('AP Radio TX Retries'), connectivity: _('WiFi Connectivity'),
			signal: _('Signal Strength'), channels: _('Active Channels'), tech: _('WiFi Technology') };
	},

	/* D06: Dashboard Widgets drawer: choose, one Reorder mode (drag the
	   grip, or arrow keys on it) and Restore Default at the foot. */
	customize(v) {
		const names = this.names();
		const panel = v.wpanel ??= new cui.Panel({ onclose: () => { v.reorder = false; } });
		const save = (list) => { cui.store('cortex.dash.widgets', list); this.draw(v); panel.draw(); };

		v.lpanel?.close();

		const render = () => {
			const on = this.layout();
			const order = v.worder = (v.worder || on).filter((k) => names[k]);

			Object.keys(names).forEach((k) => { if (order.indexOf(k) < 0) order.push(k); });

			const keep = () => save(order.filter((k) => on.indexOf(k) >= 0));
			const move = (k, d) => {
				const i = order.indexOf(k);

				if (i + d < 0 || i + d >= order.length)
					return;

				order.splice(i, 1);
				order.splice(i + d, 0, k);
				keep();
				panel.body.querySelector(`[data-k="${k}"] .u-wgrip`)?.focus();
			};
			const drag = (ev) => {
				const row = ev.currentTarget.parentNode, list = row.parentNode;

				/* window listeners: moving the row in the DOM drops pointer capture */
				const mv = (e) => list.insertBefore(row, [ ...list.children ].filter((x) => x != row && e.clientY < x.getBoundingClientRect().top + x.offsetHeight / 2)[0] || null);
				const up = () => {
					const next = [ ...list.children ].map((x) => x.dataset.k);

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
				cui.section(null, [
					E('div', { 'class': `u-wlist${v.reorder ? ' on' : ''}` }, order.map((k) => E('div', { 'class': 'u-wpick', 'data-k': k }, [
						v.reorder ? E('button', { 'type': 'button', 'class': 'u-wgrip', 'aria-label': _('Move %s (arrow keys)').format(names[k]),
							'pointerdown': drag,
							'keydown': (ev) => { if (/^Arrow(Up|Down)$/.test(ev.key)) { ev.preventDefault(); move(k, ev.key == 'ArrowUp' ? -1 : 1); } } }) : '',
						E('label', { 'class': 'u-check' }, [ E('input', { 'type': 'checkbox', 'checked': on.indexOf(k) >= 0 ? '' : null,
							'change': (ev) => save(order.filter((x) => x == k ? ev.target.checked : on.indexOf(x) >= 0)) }), E('span', {}, [ names[k] ]) ])
					]))),
					E('button', { 'type': 'button', 'class': 'u-link u-wreorder', 'click': () => { v.reorder = !v.reorder; panel.draw(); } },
						[ v.reorder ? _('Done') : _('Reorder') ])
				]),
				cui.note(_('The chart stays at the top. Choices are kept in this browser.')),
				E('div', { 'class': 'u-wfoot' }, [ E('button', { 'type': 'button', 'class': 'u-link u-wrestore',
					'disabled': JSON.stringify(on) == JSON.stringify(DEFAULT) ? '' : null,
					'click': () => { v.worder = null; v.reorder = false; cui.store('cortex.dash.widgets', null); this.draw(v); panel.draw(); } }, [ _('Restore Default') ]) ])
			]);
		};

		panel.open(_('Dashboard Widgets'), [ { id: 'widgets', icon: 'layout-grid', label: _('Dashboard Widgets'), render } ], 'widgets');
	},

	topClients(s) {
		const list = s.clients.filter((c) => c.online)
			.map((c) => [ c, (c.rx_bytes || 0) + (c.tx_bytes || 0) ])
			.sort((a, b) => b[1] - a[1]).slice(0, 12);

		if (!list.length)
			return E('div', { 'class': 'u-wempty' }, [ _('No Active Clients') ]);

		return E('div', { 'class': 'u-tiles' }, list.map(([ c, n ]) => E('a', {
			'class': 'u-tile-i',
			'href': L.url('admin/clients') + `#client=${c.mac}`,
			'data-tip': `${c.display}${n ? ` · ${data.fmtBytes(n)}` : ''}`
		}, [ E('span', { 'class': 'u-tile-g' }, [ cui.client(c, 24) ]), E('span', { 'class': 'u-tile-l' }, [ c.display ]) ])));
	}
});
