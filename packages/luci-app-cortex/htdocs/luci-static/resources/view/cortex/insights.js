'use strict';
'require view';
'require dom';
'require fs';
'require cortex.data as data';
'require cortex.ui as cui';

/*
 * Cortex insights: traffic activity from the bandwidth monitor (nlbwmon),
 * per client and per application (protocol/port), for the current or a
 * stored accounting period. Licensed to the public under the Apache
 * License 2.0.
 */

const ACTION = '/usr/libexec/nlbwmon-action';
const PNUM = { ICMP: 1, IGMP: 2, TCP: 6, UDP: 17, GRE: 47, ESP: 50, ICMPV6: 58, SCTP: 132 };

function share(n, total) {
	const pct = total ? n / total * 100 : 0;

	return E('span', { 'class': 'u-share' }, [ E('span', { 'class': 'u-bar' }, [ E('i', { 'style': `width:${pct.toFixed(1)}%` }) ]), `${pct.toFixed(pct < 10 ? 1 : 0)} %` ]);
}

return view.extend({
	load() {
		return Promise.all([
			data.useStyles(),
			data.load(),
			L.resolveDefault(fs.exec_direct(ACTION, [ 'periods' ], 'json'), null),
			L.resolveDefault(fs.read('/usr/share/nlbwmon/protocols'), '')
		]);
	},

	render([ , snap, periods, protos ]) {
		this.snap = snap;
		this.period = '';
		this.mode = cui.store('cortex.ins.mode') || 'clients';
		this.query = '';
		this.filters = {};
		this.names = {};

		String(protos || '').split('\n').forEach((l) => {
			const m = l.match(/^(\d+)\s+(\d+)\s+(.+)$/);
			if (m) this.names[`${m[1]} ${m[2]}`] = m[3].trim();
		});

		const list = (periods && Array.isArray(periods.periods)) ? periods.periods.slice().sort().reverse() : [];

		this.groupsBox = E('div');

		const sel = E('select', { 'class': 'cbi-input-select u-wide', 'change': (ev) => { this.period = ev.target.value; this.fetch(); } },
			[ E('option', { 'value': '' }, [ _('Current period') ]) ].concat(list.map((p) => E('option', { 'value': p }, [ `${_('Period from')} ${p}` ]))));

		const phonebar = cui.side([
			cui.cap([ { id: 'clients', label: _('Clients') }, { id: 'apps', label: _('Applications') } ], this.mode, (m) => {
				this.mode = m;
				this.filters = {};
				cui.store('cortex.ins.mode', m);
				this.draw();
			}),
			cui.search(_('Search'), (q) => { this.query = q; this.draw(); }),
			E('div', { 'class': 'u-fgrp-sel' }, [ sel ]),
			this.groupsBox,
			cui.links([
				[ _('Clear Filters'), () => { this.filters = {}; this.draw(); } ],
				[ _('Customize Columns'), () => this.table.customize() ],
				[ _('Download activity CSV'), () => this.download() ],
				[ _('Bandwidth Monitor Settings'), () => location.href = L.url('admin/services/nlbw/config') ]
			])
		]);

		this.table = new cui.Table([], { id: 'ins' });
		this.summary = E('div');
		const body = E('div', { 'class': 'u-ins' }, [ this.summary, this.table.node,
			E('div', { 'class': 'u-tbl-bar' }, [ this.table.foot ]) ]);

		this.fetch();
		data.poll(() => this.period ? Promise.resolve() : this.fetch(), 30);

		return E('div', { 'class': 'u-list' }, [ phonebar, body ]);
	},

	fetch() {
		const args = [ 'download', '-g', 'mac,proto,port', '-o', '-rx_bytes' ];

		if (this.period)
			args.push('-t', this.period);

		return L.resolveDefault(fs.exec_direct(ACTION, args, 'json'), null).then((j) => {
			const rows = [];

			if (j && Array.isArray(j.columns)) {
				const col = {};

				j.columns.forEach((c, i) => col[c] = i);
				(j.data || []).forEach((r) => rows.push({
					mac: String(r[col.mac] || '').toUpperCase(), proto: r[col.proto], port: r[col.port],
					conns: r[col.conns] || 0, rx: r[col.rx_bytes] || 0, tx: r[col.tx_bytes] || 0
				}));
			}

			this.raw = j ? rows : null;
			this.draw();
		});
	},

	appName(proto, port) {
		const num = PNUM[String(proto).toUpperCase()] ?? proto;
		const service = [ proto || _('Protocol'), port || null ].filter(Boolean).join('/');

		return this.names[`${num} ${port}`] || _('Unknown (%s)').format(service);
	},

	download() {
		const period = this.period || _('Current period');
		const subject = this.mode == 'clients' ? _('Client') : _('Application');
		const columns = [ subject, _('Period'), _('Download bytes'), _('Upload bytes'), _('Connections') ];
		const rows = (this.table.rows || []).map((row) => [ row.name, period, row.rx, row.tx, row.conns ]);
		cui.downloadCSV('cortex-activity.csv', [ columns, ...rows ]);
	},

	/* Raw (mac, proto, port) rows -> client or application rows. */
	rows() {
		const by = Object.create(null);
		const clients = {};

		this.snap.clients.forEach((c) => clients[c.mac] = c);

		/* The router's own addresses: shown as the router, not as a MAC. */
		Object.values(this.snap.devices || {}).forEach((d) => {
			if (d.mac) clients[String(d.mac).toUpperCase()] ??= { display: this.snap.board?.hostname || _('This router'), kind: 'gateway', vendor: _('This router') };
		});

		(this.raw || []).forEach((r) => {
			/* nlbwmon books traffic it cannot tie to a host to 00:00:00:00:00:00 */
			const c = clients[r.mac];
			const app = this.appName(r.proto, r.port);
			const k = this.mode == 'clients' ? r.mac : app;
			const e = by[k] ??= this.mode == 'clients' ?
				{ id: k, mac: r.mac, name: c ? c.display : (r.mac == '00:00:00:00:00:00' ? _('Unattributed') : r.mac), kind: c ? c.kind : 'generic',
				  ip: c?.ip, vendor: c?.vendor || data.vendorHint(r.mac), apps: {}, conns: 0, rx: 0, tx: 0 } :
				{ id: k, name: app, proto: String(r.proto), port: r.port, apps: {}, conns: 0, rx: 0, tx: 0 };

			e.conns += r.conns;
			e.rx += r.rx;
			e.tx += r.tx;
			e.apps[this.mode == 'clients' ? app : r.mac] = (e.apps[this.mode == 'clients' ? app : r.mac] || 0) + r.rx + r.tx;
		});

		return Object.values(by).map((e) => Object.assign(e, { total: e.rx + e.tx, n: Object.keys(e.apps).length }));
	},

	columns(total) {
		const common = [
			{ key: 'rx', title: _('Download'), phone: true, render: (r) => E('span', { 'class': 'u-down' }, [ data.fmtBytes(r.rx) ]) },
			{ key: 'tx', title: _('Upload'), render: (r) => E('span', { 'class': 'u-up' }, [ data.fmtBytes(r.tx) ]) },
			{ key: 'total', title: _('Total'), render: (r) => data.fmtBytes(r.total) },
			{ key: 'share', title: _('Share'), value: (r) => r.total, render: (r) => share(r.total, total) },
			{ key: 'conns', title: _('Connections') }
		];

		if (this.mode == 'clients')
			return [
				{ key: 'name', title: _('Name'), fixed: true, phone: true, action: true, cls: 'u-c-name', render: (r) => E('span', { 'class': 'u-name' }, [ cui.glyph(r.kind),
					E('span', { 'class': 'u-name-t' }, [ E('span', {}, [ r.name ]), E('span', { 'class': 'u-sub' }, [ r.ip || r.mac ]) ]) ]) },
				{ key: 'ip', title: _('IP Address') },
				{ key: 'vendor', title: _('Vendor'), hidden: true },
				{ key: 'n', title: _('Applications'), render: (r) => this.top(r) }
			].concat(common);

		return [
			{ key: 'name', title: _('Application'), fixed: true, phone: true, cls: 'u-c-name' },
			{ key: 'proto', title: _('Protocol') },
			{ key: 'port', title: _('Port'), render: (r) => r.port ? String(r.port) : '-' },
			{ key: 'n', title: _('Clients'), render: (r) => this.top(r) }
		].concat(common);
	},

	/* "HTTPS +3": the biggest member and how many more. */
	top(r) {
		const keys = Object.keys(r.apps).sort((a, b) => r.apps[b] - r.apps[a]);
		const clients = {};

		if (!keys.length)
			return null;

		this.snap.clients.forEach((c) => clients[c.mac] = c);

		const first = this.mode == 'clients' ? keys[0] : (clients[keys[0]]?.display || keys[0]);

		return `${first}${keys.length > 1 ? ` +${keys.length - 1}` : ''}`;
	},

	draw() {
		const groups = this.mode == 'clients' ?
			[ [ 'vendor', _('Vendor'), (r) => r.vendor ], [ 'net', _('Network'), (r) => this.snap.clients.filter((c) => c.mac == r.mac)[0]?.network ] ] :
			[ [ 'proto', _('Protocol'), (r) => r.proto ] ];
		const q = this.query;
		const all = this.rows();
		const searched = all.filter((r) => !q || [ r.name, r.ip, r.mac, r.proto, r.port ].some((v) => v != null && String(v).toLowerCase().indexOf(q) >= 0));
		const rows = searched.filter((r) => groups.every(([ id, , fn ]) => !this.filters[id] || this.filters[id].indexOf(fn(r)) >= 0));
		const sum = (k) => rows.reduce((n, r) => n + r[k], 0);
		const total = sum('total');

		dom.content(this.groupsBox, groups.map(([ id, title, fn ]) => {
			const counts = {};

			searched.forEach((r) => { const v = fn(r); if (v != null) counts[v] = (counts[v] || 0) + 1; });

			const keys = Object.keys(counts).sort();

			return keys.length ? cui.group(`ins.${id}`, title, keys.map((k) => cui.check(k, counts[k], (this.filters[id] || []).indexOf(k) >= 0, (on) => {
				const f = (this.filters[id] || []).filter((x) => x != k);

				if (on) f.push(k);
				if (f.length) this.filters[id] = f; else delete this.filters[id];

				this.draw();
			}))) : '';
		}));

		this.table.cols = this.columns(total);
		this.table.opts = {
			id: `ins-${this.mode}`, rowKey: 'id', noun: this.mode == 'clients' ? _('Clients') : _('Applications'),
			onclick: this.mode == 'clients' ? (r) => { location.href = L.url('admin/clients') + `#client=${r.mac}`; } : null,
			canOpen: (r) => r.mac != '00:00:00:00:00:00',
			noData: [ _('No activity for this period'), _('Traffic will be listed here once clients talk to hosts outside the local networks.') ],
			unavailable: () => this.raw == null ? [ _('Activity unavailable'),
				_('The bandwidth monitor (nlbwmon) is not running or returned no data.') ] : null
		};
		this.table.sort = cui.store(`cortex.sort.ins-${this.mode}`) || { key: 'total', dir: -1 };
		this.table.shown = cui.store(`cortex.cols.ins-${this.mode}`);
		this.table.update(rows, q || Object.keys(this.filters).length);

		dom.content(this.summary, rows.length ? E('div', { 'class': 'u-ins-sum' }, [
			E('div', {}, [ E('span', { 'class': 'u-muted' }, [ _('Download') ]), E('strong', { 'class': 'u-down' }, [ data.fmtBytes(sum('rx')) ]) ]),
			E('div', {}, [ E('span', { 'class': 'u-muted' }, [ _('Upload') ]), E('strong', { 'class': 'u-up' }, [ data.fmtBytes(sum('tx')) ]) ]),
			E('div', {}, [ E('span', { 'class': 'u-muted' }, [ _('Connections') ]), E('strong', {}, [ String(sum('conns')) ]) ]),
			E('div', {}, [ E('span', { 'class': 'u-muted' }, [ _('Period') ]), E('strong', {}, [ this.period || _('Current') ]) ])
		]) : '');
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
