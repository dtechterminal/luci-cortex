'use strict';
'require view';
'require cortex.dom as dom';
'require cortex.data as data';
'require cortex.net as net';
'require cortex.ui as cui';
'require cortex.clientlist as cl';
'require cortex.vlansum as vui';
'require cortex.wans as wans';
'require cortex.e as E';

/*
 * Cortex port list: the router's sockets, what is connected to each, its speed
 * and its networks. The panel of a port is cortex/portpanel.js.
 * Licensed to the public under the Apache License 2.0.
 */

const IN_USE = _('In Use'), IDLE = _('Not Connected');
const COUNTS = [ 'down', 'up' ];	/* the columns that Stats shows */

const speed = (p) => p.up && p.speed ? data.linkSpeed(p.speed) : null;
const stop = (ev) => ev.stopPropagation();
const sum = (p, what) => (p.stats[`rx_${what}`] || 0) + (p.stats[`tx_${what}`] || 0);

return view.extend({
	/* the first picture does without the WiFi and client details (cortex/net.js) */
	late: [ 'luci-rpc.getWirelessDevices', 'cortex.clientid.list' ],

	load() {
		return Promise.all([ data.useStyles(), data.load(false, { bandwidth: false }), data.isp(null) ]).then((r) => { this.isp = r[2]; return r[1]; });
	},

	render(snap) {
		this.rates = {};
		this.query = '';
		this.take(snap);

		const host = snap.board?.hostname || _('Router'), fold = (k, d) => cui.store(`cortex.ports.${k}`) ?? d;
		const ok = (v, cls) => v == null ? null : E('span', { 'class': cls }, [ String(v) ]);

		this.table = new cui.Table([
			{ key: 'select', title: '', cls: 'u-c-select', fixed: true, render: (p) => E('input', {
				'type': 'checkbox', 'aria-label': _('Select %s').format(p.label), 'data-table-focus': `port-selection:${p.device}`,
				'checked': this.table.selected == p.device ? '' : null, 'click': stop,
				'change': (ev) => ev.target.checked ? this.open(p.device) : this.panel?.close() }) },
			{ key: 'idx', w: 264, title: _('Port'), fixed: true, phone: true, action: true, cls: 'u-c-port', render: (p) => E('span', { 'class': 'u-pname' }, [
				E('i', { 'class': `u-port ${wans.tone(p)}` }, [ p.role == 'wan' || p.device == this.snap.uplink?.port ? data.icon('globe') : '' ]),
				E('span', { 'class': 'u-pname-n' }, [ p.fibre ? '' : String(p.idx) ]), cui.glyph('gateway'),
				E('span', { 'class': 'u-name-t' }, [ E('span', {}, [ host ]), E('span', { 'class': 'u-sub' }, [ [ p.label, p.conn ].filter(Boolean).join(' · ') ]) ]) ]) },
			{ key: 'name', w: 94, title: _('Name'), value: (p) => p.label },
			{ key: 'conn', w: 182, title: _('Connection'), phone: true, render: (p) => this.connection(p) },
			{ key: 'role', w: 100, title: _('Operation'), render: (p) => p.role == 'wan' ? _('Internet') : _('Switching') },
			{ key: 'speed', w: 100, title: _('Speed'), render: (p) => ok(speed(p), p.speed > 1000 ? 'u-down' : 'u-ok') },
			{ key: 'mac', w: 140, title: _('Connected MAC'), value: (p) => p.clients.length == 1 ? p.clients[0].mac.toLowerCase() : null },
			{ key: 'ip', w: 120, title: _('Connected IP'), value: (p) => p.clients.length == 1 ? data.ip2n(p.clients[0].ip) : null, render: (p) => p.clients.length == 1 ? p.clients[0].ip : null },
			/* VLAN port profile (cortex/vlansum.js) */
			{ key: 'native', w: 110, title: _('Native VLAN'), value: (p) => p.vlan?.native },
			{ key: 'tagged', w: 120, title: _('Tagged VLANs'), value: (p) => p.vlan?.tagged },
			{ key: 'down', w: 109, live: true, title: _('Download'), value: (p) => this.rates[p.device]?.[0], render: (p) => this.rate(p, 0, 'u-down', '↓') },
			{ key: 'up', w: 109, live: true, title: _('Upload'), value: (p) => this.rates[p.device]?.[1], render: (p) => this.rate(p, 1, 'u-up', '↑') },
			{ key: 'state', title: _('Status'), hidden: true, value: (p) => p.up ? IN_USE : IDLE },
			{ key: 'device', title: _('Interface'), hidden: true },
			{ key: 'duplex', title: _('Duplex'), hidden: true, render: (p) => p.up ? p.duplex : null },
			{ key: 'tx', live: true, title: _('Total ↓'), hidden: true, value: (p) => this.total(p, 0), render: (p) => data.fmtBytes(this.total(p, 0)) },
			{ key: 'rx', live: true, title: _('Total ↑'), hidden: true, value: (p) => this.total(p, 1), render: (p) => data.fmtBytes(this.total(p, 1)) },
			{ key: 'err', title: _('Errors'), hidden: true, value: (p) => sum(p, 'errors'), render: (p) => ok(sum(p, 'errors'), sum(p, 'errors') ? 'u-bad' : '') },
			{ key: 'drops', title: _('Drops'), hidden: true, value: (p) => sum(p, 'dropped') }
		], { id: 'ports', rowKey: 'device', noun: _('Ports'), sort: { key: 'idx', dir: 1 }, onclick: (p) => this.open(p.device),
			noData: [ _('No ports available'), _('The router did not report any network ports.') ] });

		this.filters = new cl.Filters('ports', [
			{ id: 'status', title: _('Status'), of: (p) => p.up ? IN_USE : IDLE, fixed: [ IN_USE, IDLE ] },
			{ id: 'native', title: _('Native VLAN'), of: (p) => p.vlan?.native },
			{ id: 'speed', title: _('Link Speed'), of: speed },
			{ id: 'role', title: _('Operation'), of: (p) => p.role == 'wan' ? _('Internet') : _('Switching') }
		], this.ports.some((p) => p.up) ? { status: [ IN_USE ] } : {}, () => this.draw());
		this.groupsBox = E('div');
		this.linkBox = E('div', { 'class': 'u-contents' });

		const search = cui.search(_('Search'), (q) => { this.query = q; this.draw(); });

		this.clear = () => { search.querySelector('input').value = ''; this.query = ''; this.filters.picked = {}; this.draw(); };

		/* the events of the last 24 hours that are still in the log */
		this.timeline = new cui.Timeline({
			label: _('Port events, last 24 hours'), devices: () => this.ports.map((p) => p.device), name: (dev) => this.port(dev)?.label,
			uptime: () => this.snap?.info?.uptime, open: (dev) => this.open(dev)
		});

		const events = (on) => { this.timeline.node.hidden = !on; if (on) this.timeline.load(); };
		const stats = (on) => this.table.cols.forEach((c) => { if (COUNTS.includes(c.key)) c.hidden = !on; });

		stats(fold('stats', false));

		const side = cui.side([ search,
			cui.toggle(_('Event Timeline'), fold('events', innerWidth > 768), (on) => { cui.store('cortex.ports.events', on); events(on); }),
			cui.toggle(_('Stats'), fold('stats', false), (on) => { cui.store('cortex.ports.stats', on); stats(on); this.draw(); }),
			this.groupsBox, this.linkBox ]);

		events(fold('events', innerWidth > 768));
		this.draw();

		const sync = () => {
			const hash = new URLSearchParams(location.hash.slice(1)), dev = hash.get('port');

			if (dev && this.port(dev)) this.open(dev, hash.get('tab'));
			else this.panel?.close();
		};

		window.addEventListener('hashchange', sync);
		net.onLeave(() => window.removeEventListener('hashchange', sync));
		window.setTimeout(sync, 0);

		/* no per-client rates here: skip nlbwmon, reuse the board and port caches */
		data.follow(() => data.load(true, { bandwidth: false, counters: true }).then((s) => {
			this.take(s);
			this.draw();
			if (!this.timeline.node.hidden) this.timeline.load();
			this.panel?.refresh();
			this.counters();
		}), 5, { rest: 30 });
		this.counters();
		wans.ask(snap)?.then((r) => { this.isps = r; this.draw(); this.panel?.refresh(); });

		return E('div', { 'class': 'u-list u-ports' }, [ side, this.timeline.node, E('div', { 'class': 'u-ports-main' }, [ this.table.node, E('div', { 'class': 'u-tbl-bar' }, [ this.table.foot ]) ]) ]);
	},

	port(dev) { return this.ports.find((p) => p.device == dev); },

	/* the ports with their number, networks, and who is there */
	take(snap) {
		const vm = vui.fromSnap(snap);

		this.snap = snap;
		this.ports = wans.sockets(snap).map((p, i) => ({ ...p,
			idx: p.fibre ? 99 : +(String(p.label).match(/\d+/) || [ i + 1 ])[0], vlan: p.fibre ? null : vui.summary(vm, p.device), stats: p.stats || {},
			wan: p.role == 'wan' ? wans.at(p, snap) : null,
			conn: p.clients.map((c) => c.display).join(', ') || null }));
	},

	/* who is at the other end: the provider, or the client, and how many more */
	connection(p) {
		if (p.wan && p.up) {
			const i = wans.isp(p.wan, this), img = data.ispLogo(i?.asn);

			return E('a', { 'class': 'u-via', 'href': L.url('admin/settings/internet'), 'click': stop }, [
				img ? E('img', { 'src': img, 'alt': '', 'width': 16, 'height': 16, 'loading': 'lazy', 'referrerpolicy': 'no-referrer', 'error': (ev) => ev.currentTarget.remove() }) : '',
				E('span', {}, [ wans.name(p.wan, this) ]) ]);
		}

		const c = p.up && p.clients[0], n = p.clients.length - 1;

		return c ? E('a', { 'class': 'u-via', 'href': `${L.url('admin/clients')}#client=${c.mac}`, 'click': stop, 'data-tip': n ? p.conn : null }, [
			cui.client(c, 20), E('span', {}, [ n ? _('%s and %d more').format(c.display, n) : c.display ]) ]) : null;
	},

	/* the live rates and counters of the ports */
	counters() {
		const names = this.ports.map((p) => p.device);
		let shown = 0;

		if (String(names) == this.counting)
			return;
		this.counting = String(names);

		data.liveCounters(names, (d, rates) => {
			this.ports.forEach((p) => { if (d[p.device]) [ p.stats.rx_bytes, p.stats.tx_bytes ] = d[p.device]; });
			if (!rates)
				return;
			/* what a LAN port sends is the device's download */
			Object.entries(rates).forEach(([ n, r ]) => { this.rates[n] = this.port(n)?.role == 'wan' ? r : [ r[1], r[0] ]; });
			this.table.live();
			if (Date.now() - shown > 3000) {
				shown = Date.now();
				this.panel?.refresh();
			}
		});
	},

	total: (p, i) => p.stats[(i == 0) == (p.role == 'wan') ? 'rx_bytes' : 'tx_bytes'],

	rate(p, i, cls, arrow) {
		const r = this.rates[p.device];

		return r && p.up ? E('span', { 'class': cls }, [ E('span', { 'class': 'u-arrow' }, [ arrow ]), data.fmtRate(r[i]) ]) : null;
	},

	draw() {
		const q = this.query, all = this.ports.filter((p) => !q || [ p.label, p.device, p.conn ].some((v) => v && String(v).toLowerCase().includes(q)));
		const narrow = !!q || this.filters.any;

		dom.content(this.groupsBox, this.filters.nodes(all));
		dom.content(this.linkBox, cui.links([ [ _('Clear Filters'), this.clear, !narrow ], [ _('Customize Columns'), () => this.table.customize() ] ]));
		this.table.update(this.filters.pass(all), narrow);
	},

	/* the address says which port is open: #port=lan1, and &tab=overview for its Stats */
	moved(dev, tab) {
		const hash = `#port=${encodeURIComponent(dev)}${tab == 'overview' ? '&tab=overview' : ''}`;

		if (location.hash != hash)
			history.replaceState(history.state, '', hash);
	},

	mark(dev) {
		this.table.select(dev);
		this.table.node.querySelectorAll('tbody tr').forEach((r) => { const b = r.querySelector('.u-c-select input'); if (b) b.checked = r.dataset.key == dev; });
	},

	open(dev, tab) {
		return (this.coming ??= L.require('cortex.portpanel').then((m) => this.panel = new m.PortPanel({
			know: () => this, port: (d) => this.port(d), rate: (d) => this.rates[d], connection: (p) => this.connection(p), moved: (d, t) => this.moved(d, t),
			closed: () => { this.mark(null); if (/port=/.test(location.hash)) history.replaceState(history.state, '', location.pathname + location.search); },
			saved: () => data.load(false, { bandwidth: false }).then((s) => { this.take(s); this.draw(); })
		}))).then((p) => {
			this.mark(dev);
			this.moved(dev, tab);
			p.open(dev, tab);
		});
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
