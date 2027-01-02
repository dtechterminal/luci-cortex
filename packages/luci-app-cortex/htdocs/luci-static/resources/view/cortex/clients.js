'use strict';
'require view';
'require cortex.dom as dom';
'require uci';
'require cortex.data as data';
'require cortex.net as net';
'require cortex.ui as cui';
'require cortex.clientlist as cl';
'require cortex.e as E';

/*
 * Cortex client list: one row per MAC address the router knows about
 * (neighbour table, DHCP leases, Wi-Fi association lists), a filter panel
 * and a side panel (cortex/clientpanel.js). Licensed to the public under the Apache License 2.0.
 */

const { ONLINE, OFFLINE, DYNAMIC, EXP_TIP, GROUPS, START, channelOf, expTone, leaseType } = cl;

function ip6Of(c) {
	const l = (c.ip6addrs || []).filter(Boolean);
	return l.find((a) => /^[23]/.test(a)) || l.find(data.isULA) || l[0] || null;
}

function ipKey(ip) {
	return data.ip2n(ip) ?? String(ip || '');
}

return view.extend({
	/* the first picture does without the WiFi details (cortex/net.js) */
	late: [ 'luci-rpc.getWirelessDevices' ],

	load() {
		return Promise.all([ data.useStyles(), data.load() ]).then((r) => r[1]);
	},

	render(snap) {
		this.snap = snap;
		this.query = '';
		this.views = Object.fromEntries([ 'main', 'observability', 'ip' ].map((v) =>
			[ v, new cl.Filters(v == 'ip' ? 'clients.ip' : 'clients', GROUPS[v], START[v]?.(), () => this.draw()) ]));
		this.showLL = false;

		const dot = { key: 'online', title: '', cls: 'u-c-dot', fixed: true, phone: true, render: (c) => cui.dot(c.blocked ? 'bad' : c.online ? 'ok' : '', c.blocked ? cl.BLOCKED : c.online ? cl.ONLINE : cl.OFFLINE) };
		const common = { rowKey: 'mac', onclick: (c) => this.door.select(c.mac) };
		const main = new cui.Table([
			dot,
			{ key: 'pic', title: '', cls: 'u-c-pic', fixed: true, render: (c) => cui.client(c, 25) },
			{ key: 'display', w: 219, title: _('Name'), fixed: true, phone: true, action: true, cls: 'u-c-name u-c-client-name', render: (c) => this.nameCell(c) },
			{ key: 'vendor', w: 82, title: _('Vendor') },
			{ key: 'via', w: 118, title: _('Connection'), render: (c) => cl.viaCell(c) },
			{ key: 'network', w: 88, title: _('Network') },
			{ key: 'ssid', w: 88, title: _('WiFi'), value: (c) => c.wireless ? c.wireless.iface.ssid : null },
			{ key: 'experience', w: 104, title: _('Experience'), tip: EXP_TIP, render: (c) => c.experience ? E('span', { 'class': expTone(c.experience) }, [ c.experience ]) : null },
			{ key: 'tech', w: 102, title: _('Technology'), render: (c) => c.tech ? E('span', { 'class': c.wireless ? '' : 'u-ok' }, [ c.tech ]) : null },
			{ key: 'channel', w: 130, title: _('Channel'), value: (c) => c.wireless ? c.wireless.iface.radio.channel : null, render: (c) => channelOf(c) },
			{ key: 'ip', w: 98, title: _('IP Address'), value: (c) => ipKey(c.ipaddrs?.[0] || ''), render: (c) => c.ipaddrs?.[0] || null },
			/* the first global IPv6 address (ULA, then link-local, if none) */
			{ key: 'ip6', w: 160, title: _('IPv6 Address'), hidden: true, cls: 'u-mono u-c-ip6',
				value: (c) => ip6Of(c), render: (c) => ip6Of(c) ? E('span', { 'data-tip': (c.ip6addrs || []).join('\n') }, [ ip6Of(c) ]) : null },
			{ key: 'mac', title: _('MAC Address'), hidden: true, cls: 'u-mono' },
			{ key: 'activity', w: 98, title: _('Activity'), phone: true, live: true, render: (c) => data.clientRate(c, 'activity') },
			{ key: 'down', w: 98, title: _('Download'), live: true, render: (c) => data.clientRate(c, 'down', 'u-down', '↓') },
			{ key: 'up', w: 98, title: _('Upload'), live: true, render: (c) => data.clientRate(c, 'up', 'u-up', '↑') },
			{ key: 'day', w: 98, title: _('24h Usage'), value: (c) => c.day?.bytes, render: (c) => data.usageCell(c.day) },
			{ key: 'usage', w: 114, title: _('Total Usage'), hidden: true, tip: _('Traffic in the current bandwidth monitor period, not the last 24 hours.'), value: (c) => (c.rx_bytes != null) ? c.rx_bytes + c.tx_bytes : null, render: (c) => (c.rx_bytes != null) ? data.fmtBytes(c.rx_bytes + c.tx_bytes) : null },
			{ key: 'uptime', w: 134, title: _('Uptime'), render: (c) => c.uptime ? data.fmtDuration(c.uptime, { long: true }) : null },
			{ key: 'txrate', w: 94, title: _('Tx Rate'), render: (c) => c.txrate ? E('span', { 'class': 'u-down' }, [ data.fmtRate(c.txrate) ]) : null }
		], {
			...common, id: 'clients', noun: _('Client Devices'),
			sort: { key: 'activity', dir: -1 }, pageSize: 100,
			noData: [ _('No clients yet'), _('Devices appear here once they talk to the router.') ]
		});
		const ip = new cui.Table([
			dot,
			{ key: 'display', title: _('Name'), fixed: true, phone: true, action: true, cls: 'u-c-name u-c-client-name',
				render: (c) => E('span', { 'class': 'u-name' }, [ cui.client(c, 25), this.nameCell(c) ]) },
			{ key: 'hostname', title: _('Hostname'), value: (c) => c.lease?.hostname || c.hostname },
			{ key: 'dns', title: _('Local DNS Record'), value: (c) => c.host?.name },
			{ key: 'state', title: _('Status'), value: (c) => c.online ? ONLINE : OFFLINE },
			{ key: 'ip', title: _('IP Address'), phone: true, value: (c) => ipKey(c.ipaddrs?.[0] || c.host?.ip), render: (c) => c.ipaddrs?.[0] || c.host?.ip },
			{ key: 'mac', title: _('MAC Address'), cls: 'u-mono', render: (c) => c.mac.toLowerCase() },
			{ key: 'lease', title: _('Lease Type'), value: (c) => leaseType(c) },
			{ key: 'expires', title: _('Expiration Time'), value: (c) => leaseType(c) == DYNAMIC ? c.lease.expires : null,
				render: (c) => leaseType(c) == DYNAMIC ? data.fmtDateTime(this.at / 1000 + c.lease.expires, { format: { ...data.DATETIME, year: 'numeric' } }) : null }
		], {
			...common, id: 'clients.ip', noun: _('Records'), sort: { key: 'display', dir: 1 },
			noData: [ _('No addresses yet'), _('Devices appear here once they have an address on this network.') ]
		});

		const names = new cui.Table([
			dot,
			{ key: 'pic', title: '', cls: 'u-c-pic', fixed: true, render: (c) => cui.client(c, 25) },
			{ key: 'display', title: _('Name'), fixed: true, phone: true, action: true, cls: 'u-c-name u-c-client-name', render: (c) => this.nameCell(c) }
		], {
			rowKey: 'mac', onclick: (c) => this.observe(c.mac), id: 'clients.observe', noun: _('Client Devices'),
			sort: { key: 'display', dir: 1 }, pageSize: 100, noData: [ _('No clients yet'), _('Devices appear here once they talk to the router.') ]
		});

		this.tables = { main, observability: names, ip };
		this.at = Date.now();

		this.note = E('p', { 'class': 'u-tbl-note' });
		this.door = new cl.Door({
			snap: () => this.snap,
			changed: (s) => this.snap = s,
			draw: () => this.draw(),
			find: (mac) => this.snap.clients.concat(this.snap.llonly || [], this.rows || []).find((c) => c.mac == mac),
			picked: (mac) => this.table.select(mac),
			observe: (mac) => this.observe(mac),
			base: () => this.view == 'main' ? '' : `#view=${this.view}`,
			moved: () => { if (this.viewOf() != this.view) this.show(this.viewOf()); }
		});
		const search = cui.search(_('Search'), (q) => { this.query = q; this.draw(); });

		/* Main | Observability | IP Table, each with filters of its own; #view=ip opens one */
		this.view = this.viewOf();
		this.seen = this.askedOf();
		this.viewBox = E('div');
		this.linkBox = E('div', { 'class': 'u-contents' });
		this.boxes = {};
		this.viewsNode = cui.cap([
			{ id: 'main', icon: 'binoculars', label: _('Main') },
			{ id: 'observability', icon: 'eye', label: _('Observability') },
			{ id: 'ip', icon: 'globe', label: _('IP Table') }
		], this.view, (v) => {
			history.replaceState(null, '', v == 'main' ? location.pathname + location.search : `#view=${v}`);
			this.show(v);
		}, 'u-cap-views');

		const clear = () => {
			search.querySelector('input').value = '';
			this.query = '';
			this.views[this.view].picked = {};
			this.draw();
		};
		this.links = () => [
			[ _('Clear Filters'), clear, !this.query && !this.views[this.view].any ],
			this.view == 'ip' ? [ _('Export'), () => this.exportIp() ] : null,
			[ this.view == 'ip' ? _('Add Fixed IP Client') : _('Add Client'), () => location.href = L.url('admin/network/dhcp') ],
			this.view == 'observability' ? null : [ _('Customize Columns'), () => this.table.customize() ]
		];

		const phonebar = cui.side([ this.viewsNode, search, this.viewBox, this.linkBox ]);

		this.listBox = E('div', { 'class': 'u-contents' });
		this.footBox = E('div', { 'class': 'u-tbl-bar' });
		const root = E('div', { 'class': 'u-list' }, [ phonebar, this.listBox, this.footBox ]);

		this.show(this.view);

		/* who is blocked and who has a fixed address: after the first picture */
		Promise.all([ L.resolveDefault(uci.load('dhcp')), L.resolveDefault(uci.load('firewall')) ]).then(() => { this.stored = true; this.draw(); });

		data.follow(() => data.load(true).then((s) => {
			const late = this.snap.late;

			this.snap = s;
			this.at = Date.now();
			this.draw();
			/* the client of the address may only be known now */
			if (late && !this.door.isOpen)
				this.door.sync();

			this.door.refresh();
		}), 10);
		data.liveRates(() => {
			data.setRates(this.snap.clients);
			this.table.live();
			this.door.rates();
		});

		return root;
	},

	/* #view=observability&of=<MAC>: this client, from another page */
	askedOf() {
		const mac = new URLSearchParams(location.hash.slice(1)).get('of')?.toUpperCase();

		return mac ? { mac } : null;
	},

	viewOf() {
		const v = new URLSearchParams(location.hash.slice(1)).get('view');

		return v in this.tables ? v : 'main';
	},

	show(view) {
		this.view = view;
		this.table?.closePicker();
		this.table = this.tables[view];
		this.boxes = {};
		this.viewsNode.querySelectorAll('button').forEach((b, i) => {
			const on = Object.keys(this.tables)[i] == view;

			b.classList.toggle('active', on);
			b.setAttribute('aria-pressed', String(on));
		});
		if (view == 'observability') {
			this.door.close();
			dom.content(this.listBox, E('div', { 'class': 'u-obs' }, [ this.table.node ]));
			Promise.all([ L.require('cortex.observe'), this.door.get(), data.loadCss('observe') ]).then(([ m ]) => {
				this.obs ??= new m.Observe({ snap: () => this.snap, client: () => this.seen, history: (c) => this.door.panel.history(c) });
				if (this.view != view) return;
				this.listBox.firstChild.append(this.obs.timeline.node, this.obs.main);
				this.obs.mac = null;
				this.draw();
			});
		}
		else
			dom.content(this.listBox, this.table.node);
		dom.content(this.footBox, [ this.table.foot, this.note ]);
		this.draw();
	},

	/* the clients with what the router keeps about them; for the IP table also
	   the reservations of devices that are not here */
	all() {
		const list = this.snap.clients.concat(this.showLL && this.snap.llonly || []);

		/* who is on WiFi is not known yet: not called wired */
		if (this.snap.late)
			list.forEach((c) => { if (!c.port && !c.wireless) c.via = ''; });
		if (this.view == 'ip' && this.stored) {
			const here = new Set(list.map((c) => c.mac));

			uci.sections('dhcp', 'host').forEach((h) => L.toArray(h.mac).join(' ').toUpperCase().split(/\s+/).forEach((mac) => {
				if (data.MAC.test(mac) && !here.has(mac))
					list.push({ mac, host: h, display: h.name || h.ip || mac, ip: h.ip || '', ipaddrs: h.ip ? [ h.ip ] : [], ip6addrs: [], kind: 'generic', online: false, via: '', away: true });
			}));
		}
		cl.mark(list, this.stored);

		return this.view == 'ip' ? list.filter((c) => c.ipaddrs?.[0] || c.host) : list;
	},

	nameCell(c) {
		const detail = [ c.gateway ? _('Gateway') : '', c.llonly ? _('IPv6 link-local only') : '' ].filter(Boolean).join(' · ');

		return E('span', { 'class': 'u-name-t', 'title': detail || null }, [
			E('span', {}, [ c.display ]),
			c.twin ? E('span', { 'class': 'u-muted' }, [ ` ${c.twin}` ]) : '',
			E('span', { 'class': 'u-sub' }, [ [ c.via, c.ip ].filter(Boolean).join(' · ') ])
		]);
	},

	exportIp() {
		const cols = this.tables.ip.cols.filter((c) => c.title);

		cui.downloadCSV('ip-table.csv', [ cols.map((c) => c.title), ...this.rows.map((r) => cols.map((c) => {
			const v = c.key == 'display' ? r.display : c.render ? c.render(r) : c.value(r);

			return v ?? '';
		})) ]);
	},

	draw() {
		data.setRates(this.snap.clients);

		const all = this.all();
		const q = this.query, filters = this.views[this.view];

		/* Group counts are taken over the search result, so they add up. */
		const searched = all.filter((c) => !q || [ c.display, c.name, c.ip, c.mac, c.via, c.vendor, c.network, c.hostname, c.host?.name ]
			.concat(c.ipaddrs || [], c.ip6addrs || []).some((v) => v && String(v).toLowerCase().indexOf(q) >= 0));
		const rows = this.rows = filters.pass(searched);

		dom.content(this.viewBox, filters.nodes(searched));
		dom.content(this.linkBox, cui.links(this.links()));

		this.table.update(rows, rows.length < all.length);
		if (this.view == 'observability') {
			/* the one that was chosen, else the first of the list */
			this.seen = all.find((c) => c.mac == this.seen?.mac) || this.table.order(rows)[0] || null;
			this.table.select(this.seen?.mac);
			this.obs?.draw();
		}

		const ll = (this.snap.llonly || []).length;

		dom.content(this.note, this.snap.late ? _('Looking for WiFi clients…') : ll ? [
			this.showLL
				? _('Showing %d neighbour(s) known only by an IPv6 link-local address.').format(ll)
				: _('%d neighbour(s) known only by an IPv6 link-local address (no IPv4, lease or name) are not counted as devices.').format(ll),
			' ',
			E('button', { 'class': 'u-link', 'type': 'button', 'click': () => { this.showLL = !this.showLL; this.draw(); } },
				[ this.showLL ? _('Hide') : _('Show') ])
		] : []);
	},

	/* the Observability tab with this client chosen */
	observe(mac) {
		this.seen = this.snap.clients.find((c) => c.mac == mac);
		if (this.view == 'observability')
			return this.draw();
		/* first the address: the panel that closes goes back to the one before it */
		history.replaceState(null, '', '#view=observability');
		this.door.close();
		this.show('observability');
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
