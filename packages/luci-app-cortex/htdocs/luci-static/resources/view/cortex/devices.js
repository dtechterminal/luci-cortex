'use strict';
'require view';
'require cortex.dom as dom';
'require cortex.data as data';
'require cortex.net as net';
'require cortex.ui as cui';
'require cortex.clientlist as cl';
'require cortex.wans as wans';
'require cortex.e as E';

/*
 * Cortex device list: this router, and the routers, switches and access
 * points it sees on its network. Its panel is cortex/devicepanel.js, that of
 * the others the client's. Licensed to the public under the Apache License 2.0.
 */

const SELF = 'self';
const ONLINE = _('Online'), OFFLINE = _('Offline');

/* Uptime filter steps in seconds: Min, 1D, 3D, 1W, 1M, All. */
const UPTIME = [ 0, 86400, 259200, 604800, 2592000, Infinity ];

/* "6 (20 MHz)" */
const channel = (r) => !r ? null : r.disabled ? _('Off') : data.chanText(r.channel, null, data.widthOf(r.htmode));

return view.extend({
	/* the first picture does without the WiFi and client details (cortex/net.js) */
	late: [ 'luci-rpc.getWirelessDevices', 'cortex.clientid.list' ],

	load() {
		return Promise.all([ data.useStyles(), data.load(false, { bandwidth: false }), data.isp(null) ]).then((r) => { this.isp = r[2]; return r[1]; });
	},

	render(snap) {
		this.snap = snap;
		this.query = '';
		this.rates = null;

		const bands = Object.entries(data.BAND).filter(([ id, b ]) => id == '2g' || id == '5g' || snap.radios.some((r) => r.band == b)).map(([ , b ]) => b);

		this.table = new cui.Table([
			{ key: 'online', title: '', cls: 'u-c-dot', fixed: true, phone: true, render: (d) => cui.dot(d.online ? 'ok' : '') },
			{ key: 'name', w: 190, title: _('Name'), fixed: true, phone: true, action: true, cls: 'u-c-name', render: (d) => E('span', { 'class': 'u-dname' }, [
				d.client ? cui.client(d.client, 20) : cui.glyph('gateway'),
				E('span', { 'class': 'u-name-t' }, [ E('span', {}, [ d.name ]), E('span', { 'class': 'u-sub' }, [ [ d.model, d.ip ].filter(Boolean).join(' · ') ]) ]) ]) },
			{ key: 'type', w: 125, title: _('Type'), value: (d) => d.client ? d.type : '0', render: (d) => d.type },
			{ key: 'app', w: 125, title: _('Application') },
			{ key: 'status', w: 110, title: _('Status'), phone: true },
			{ key: 'ip', w: 115, title: _('IP Address'), value: (d) => data.ip2n(d.ip) ?? d.ip, render: (d) => d.ip },
			{ key: 'uplink', w: 113, title: _('Uplink') },
			{ key: 'parent', w: 164, title: _('Parent Device'), value: (d) => d.client ? `${d.parent?.name ?? '-'} ${data.portLabel(d.parent?.port) ?? ''}` : '0', render: (d) => this.parentCell(d.parent) },
			...bands.map((b) => ({ key: `ch${parseInt(b)}`, w: 105, title: _('Ch. %s').format(b) })),
			{ key: 'clients', w: 99, title: _('Connected') },
			{ key: 'experience', w: 99, title: _('Experience'), render: (d) => d.experience ? E('span', { 'class': 'u-ok' }, [ d.experience ]) : null },
			{ key: 'usage', w: 113, title: _('24h Usage'), value: (d) => d.usage?.bytes, render: (d) => d.usage ? E('span', { 'data-tip': d.usage.tip }, [ data.fmtBytes(d.usage.bytes) ]) : null },
			{ key: 'down', w: 109, title: _('Download'), live: true, render: (d) => data.clientRate(d, 'down', 'u-down', '↓') },
			{ key: 'up', w: 109, title: _('Upload'), live: true, render: (d) => data.clientRate(d, 'up', 'u-up', '↑') },
			{ key: 'model', title: _('Model'), hidden: true },
			{ key: 'version', title: _('Firmware'), hidden: true },
			{ key: 'uptime', title: _('Uptime'), hidden: true, render: (d) => d.uptime ? data.fmtDuration(d.uptime) : null }
		], { id: 'devices', rowKey: 'id', noun: _('Devices'), sort: { key: 'type', dir: 1 }, onclick: (d) => d.client ? this.door.select(d.id) : this.openRouter() });

		this.door = new cl.Door({
			snap: () => this.snap,
			changed: (s) => this.snap = s,
			draw: () => this.draw(),
			find: (mac) => this.snap.clients.find((c) => c.mac == mac),
			picked: (mac) => { if (mac) this.router?.close(); this.table.select(mac); },
			observe: (mac) => { location.href = `${L.url('admin/clients')}#view=observability&of=${mac}`; },
			base: () => ''
		});
		this.filters = new cl.Filters('devices', [
			{ id: 'status', title: _('Status'), of: (d) => d.status },
			{ id: 'type', title: _('Type'), of: (d) => d.type },
			{ id: 'model', title: _('Models'), of: (d) => d.model }
		], {}, () => this.draw());
		this.groupsBox = E('div');
		this.linkBox = E('div', { 'class': 'u-contents' });

		/* The range is built once (and on Clear Filters), so a redraw never
		   detaches a handle that is being dragged. */
		this.rangeBox = E('div');
		const ranges = () => {
			this.uptime = [ 0, UPTIME.length - 1 ];
			dom.content(this.rangeBox, cui.group('devices.uptime', _('Uptime'), [ cui.ticks([ _('Min'), '1D', '3D', '1W', '1M', _('All') ], this.uptime, (v) => { this.uptime = v; this.draw(); }, null, _('Uptime')) ]));
		};
		ranges();

		const search = cui.search(_('Search'), (q) => { this.query = q; this.draw(); });
		const clear = () => { search.querySelector('input').value = ''; this.query = ''; this.filters.picked = {}; ranges(); this.draw(); };

		this.narrow = () => !!this.query || this.filters.any || this.uptime[0] > 0 || this.uptime[1] < UPTIME.length - 1;
		this.links = () => [
			[ _('Clear Filters'), clear, !this.narrow() ],
			[ _('Device Updates & Settings'), () => location.href = L.url('admin/settings/updates') ],
			[ _('Customize Columns'), () => this.table.customize() ]
		];

		const phonebar = cui.side([ search, cui.toggle(_('Sort by Topology'), false, (on) => this.table.sortBy(on ? 'parent' : 'type')), this.groupsBox, this.rangeBox, this.linkBox ]);
		const root = E('div', { 'class': 'u-list' }, [ phonebar, this.table.node, E('div', { 'class': 'u-tbl-bar' }, [ this.table.foot ]) ]);

		this.draw();
		if (/device=/.test(location.hash))
			window.setTimeout(() => this.openRouter(), 0);

		data.follow(() => data.load(true, { bandwidth: false }).catch((e) => {
			/* unreachable: the row greys out until the next answer */
			this.stale = true;
			this.draw();
			throw e;
		}).then((s) => {
			const late = this.snap.late;

			this.stale = false;
			this.snap = s;
			this.draw();
			if (late && !this.door.isOpen) this.door.sync();
			this.door.refresh();
			this.router?.refresh();
			this.counters();
		}), 5, { rest: 30 });
		this.counters();
		data.liveRates(() => { data.setRates(this.snap.clients); this.live(); this.door.rates(); });
		wans.ask(snap)?.then((r) => { this.isps = r; this.draw(); this.router?.refresh(); });
		data.poll(() => this.usage(), 300);

		return root;
	},

	/* this router's panel, which comes when somebody opens it */
	openRouter() {
		return (this.coming ??= L.require('cortex.devicepanel').then((m) => this.router = new m.DevicePanel({
			know: () => this, online: () => !this.stale,
			closed: () => { this.table.select(null); if (/device=/.test(location.hash)) history.replaceState(null, '', location.pathname + location.search); }
		}))).then((p) => {
			this.door.close();
			this.table.select(SELF);
			history.replaceState(null, '', `#device=${SELF}`);
			p.open();
		});
	},

	/* the live rate of the Internet connection */
	counters() {
		const dev = data.trafficDevice(this.snap)?.name;

		if (!dev || this.counting)
			return;
		this.counting = true;
		data.liveCounters([ dev ], (d, rates) => {
			if (rates?.[dev]) { this.rates = rates[dev]; this.live(); }
		});
	},

	/* new rates into the rows that are there */
	live() {
		(this.rows || []).forEach((r) => {
			if (r.client) { r.down = r.client.down; r.up = r.client.up; r.how = r.client.how; }
			else [ r.down, r.up ] = this.rates || [ null, null ];
		});
		this.table.live();
	},

	/* what went through the Internet connection in 24 hours (collectd) */
	usage() {
		const dev = data.trafficDevice(this.snap)?.name, host = this.snap.board?.hostname, from = Date.now() - 86400000;

		if (!dev || !host)
			return Promise.resolve();

		return L.require('cortex.chart').then((chart) => Promise.all([ '1h', '1d' ].map((r) => L.resolveDefault(chart.rrd(data.rrdPath(host, dev), r), null))).then((l) => {
			const t = chart.total(l, from);

			this.used = t.since == null ? null : { bytes: t.bytes, tip: _('Since %s').format(data.fmtDateTime(t.since / 1000)) };
			this.draw();
		}));
	},

	parentCell(p) {
		if (!p)
			return null;

		return E('span', { 'class': 'u-parent' }, [
			p.img ? E('img', { 'src': p.img, 'alt': '', 'width': 16, 'height': 16, 'loading': 'lazy', 'referrerpolicy': 'no-referrer', 'error': (ev) => ev.currentTarget.remove() }) : '',
			E('a', { 'class': 'u-via', 'href': p.href, 'click': (ev) => ev.stopPropagation() }, [ p.name ]),
			p.port ? E('a', { 'class': 'u-via u-parent-p', 'href': `${L.url('admin/ports')}#port=${encodeURIComponent(p.port)}`, 'click': (ev) => ev.stopPropagation() }, [ data.portLabel(p.port) ]) : ''
		]);
	},

	/* this router, then what it sees of others */
	list() {
		const s = this.snap, b = s.board || {}, gw = s.clients.find((c) => c.gateway), k = s.uplink?.kind, list = wans.connections(s);
		const w = list.find((x) => x.passed) ?? list.find((x) => wans.isUplink(x, s)) ?? list.find((x) => x.up), isp = w && wans.isp(w, this);
		const wan = s.ports.find((p) => p.role == 'wan' && p.up), above = gw && !w?.passed ? gw : null;
		const uplink = w?.passed || k == 'fibre' ? _('Fibre') : k == 'wifi' ? _('WiFi') : k == 'repeater' ? _('WiFi Repeater') : above ? above.tech || above.via : wan ? data.linkSpeed(wan.speed) : null;
		const self = {
			id: SELF, online: !this.stale, status: this.stale ? OFFLINE : ONLINE, type: _('Gateway'), name: b.hostname || '?', model: b.model,
			app: b.release ? `${b.release.distribution} ${b.release.version}` : 'OpenWrt', version: b.release?.description, ip: s.lan?.['ipv4-address']?.[0]?.address,
			uplink, parent: above ? { name: above.display, href: `${L.url('admin/clients')}#client=${above.mac}`, port: above.port } : w ? { name: wans.name(w, this), img: data.ispLogo(isp?.asn), href: L.url('admin/settings/internet') } : null,
			clients: s.late ? '…' : String(s.clients.filter((c) => c.online).length), experience: above?.tech ?? (k == 'wan' && wan ? data.linkSpeed(wan.speed) : null), usage: this.used,
			uptime: s.info?.uptime, down: this.rates?.[0], up: this.rates?.[1]
		};

		s.radios.forEach((r) => self[`ch${parseInt(r.band)}`] ??= channel(r));

		return [ self, ...s.clients.filter((c) => cl.NETWORK.includes(c.kind) && c.online).map((c) => ({
			id: c.mac, client: c, online: true, status: ONLINE, type: data.kindName(c.kind), name: c.display, model: c.model || c.dev?.name, ip: c.ip, uplink: c.tech,
			parent: c == above ? null : { name: self.name, href: `#device=${SELF}`, port: c.port }, experience: c.wireless ? c.experience : c.tech, uptime: c.uptime, down: c.down, up: c.up, how: c.how })) ];
	},

	draw() {
		const q = this.query, [ lo, hi ] = this.uptime;
		const all = this.list().filter((d) => !q || [ d.name, d.model, d.ip, d.app, d.type ].some((v) => v && String(v).toLowerCase().includes(q)));
		const rows = this.rows = this.filters.pass(all).filter((d) => (d.uptime ?? 0) >= UPTIME[lo] && (hi == UPTIME.length - 1 || (d.uptime ?? 0) <= UPTIME[hi]));

		dom.content(this.groupsBox, this.filters.nodes(all));
		dom.content(this.linkBox, cui.links(this.links()));
		this.table.update(rows, this.narrow());
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
