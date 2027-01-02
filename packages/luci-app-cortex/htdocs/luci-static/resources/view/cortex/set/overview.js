'use strict';
'require view';
'require cortex.dom as dom';
'require uci';
'require cortex.data as data';
'require cortex.renew as renew';
'require cortex.set as set';
'require cortex.ui as cui';
'require cortex.wg as wg';
'require cortex.wans as wans';
'require cortex.wancells as cells';
'require cortex.netlists as lists';
'require cortex.settables as tables';
'require cortex.e as E';

/*
 * Settings > Overview: one collapsible box per area (WiFi, Networks, Internet,
 * VPN Server, Content Filter, Network Lists) with its table and shortcuts. The
 * columns of all of them stand in one grid (cortex/settables.js). VPN Server's Create New opens a WireGuard form drawer.
 * Licensed to the public under the Apache License 2.0.
 */

const CONF = [ 'network', 'dhcp', 'firewall', 'wireless', 'system' ], OPT = [ 'sqm', 'adblock-fast' ];

const { W, long } = tables;

return view.extend({
	/* cortex/net.js */
	redraw: true,
	late: [ 'luci-rpc.getWirelessDevices' ],

	load() {
		return Promise.all([ set.useStyles(), uci.load(CONF), set.loadOpt(OPT), this.ask() ]);
	},

	/* the router's state: the snapshot has the interfaces; the leases are asked for the pools */
	ask() {
		return Promise.all([ data.load(!!this.snap, { bandwidth: false }), set.leases(), data.isp(null) ]).then(([ snap, leases, isp ]) => {
			Object.assign(this, { snap, leases: leases.dhcp_leases || [], devs: snap.devices, isp, live: Object.fromEntries(snap.ifaces.map((i) => [ i.interface, i ])) });
		});
	},

	/* what the Internet table shows beside that: asked when the page is there */
	more() {
		const or = (key, p) => p.then((r) => { if (r != null) this[key] = r; }, () => null);
		const asked = wans.ask(this.snap);

		return Promise.all([ or('lat', L.require('cortex.latency').then((m) => m.status())), or('hist', L.require('cortex.speedtest').then((m) => m.history(20))),
			asked ? or('isps', asked) : null, asked ? or('mwan', L.require('cortex.multiwan').then((m) => m.status())) : null ]);
	},

	render() {
		this.root = E('div', { 'class': 'u-set u-ov u-grid' });
		this.draw();
		renew.page(this, { on: 'net wans clients latency', draw: this.draw, uci: [ ...CONF, ...OPT ], load: () => Promise.all([ this.ask(), this.more() ]) });
		this.more().then(() => this.draw());

		return this.root;
	},

	draw() {
		const { live, snap } = this;
		const S = (p) => L.url('admin/settings', p), to = (p) => () => { location.href = p; };
		const lname = data.netLabel, hasWifi = uci.sections('wireless', 'wifi-device').length > 0;
		const servers = wg.servers(), conns = wans.connections(snap), sets = uci.sections('firewall', 'ipset');
		const filter = uci.get('adblock-fast', 'config'), filters = filter?.enabled == '1' ? [ filter ] : [];

		dom.content(this.root, [
			set.box(_('WiFi'), 'wifi', set.table(tables.wifi(this), tables.wifiGroups(true), to(S('wifi')),
				hasWifi ? _('No WiFi networks yet.') : _('This router has no WiFi radios.')),
			[ hasWifi && [ _('Create New'), `${S('wifi')}#new` ], [ _('Manage'), S('wifi') ] ], 'ov-wifi'),

			set.box(_('Networks'), 'network', set.table(tables.networks(this), set.lans(), to(S('networks')), _('No local networks.')),
			[ [ _('Create New'), `${S('networks')}#new` ], [ _('IP Table'), `${L.url('admin/clients')}#view=ip` ], [ _('Manage'), S('networks') ] ], 'ov-net'),

			set.box(_('Internet'), 'globe', set.table([
				[ _('Name'), (w) => set.status(w.up, wans.name(w, this)), W.m ],
				[ _('Interface'), (w) => data.portLabel(data.vlanDev(w.device || '').port) || null, W.xs ],
				[ _('ISP'), (w) => cells.provider(wans.isp(w, this)), W.s ],
				[ _('IPv4 Address'), (w) => cells.ip4(this, w.interface), W.s ],
				[ _('IPv6 Address'), (w) => long(cells.ip6(this, w.interface)), W.l ],
				[ _('Uptime'), (w) => cells.uptime(this, w.interface), W.s ],
				[ _('Peak Util.'), (w) => w.passed ? null : cells.peak(this, w.interface), W.s ],
				[ _('Latency'), (w) => w.passed ? null : cells.latency(this, w.interface), W.s ]
			], conns, to(S('internet')), _('No Internet connection.')),
			[ [ _('Create New'), `${S('internet')}#new` ], [ _('Manage'), S('internet') ] ], 'ov-wan'),

			set.box(_('VPN Server'), 'monitor-check', set.table([
				[ _('Name'), (s) => set.status(live[s['.name']]?.up, lname(s['.name'])), W.m ],
				[ _('VPN Type'), () => 'WireGuard', W.m ],
				[ _('Subnet'), (s) => L.toArray(s.addresses).filter((a) => !a.includes(':')).join(', ') || null, W.m ],
				[ _('IPv6 Subnet'), (s) => long(L.toArray(s.addresses).filter((a) => a.includes(':')).join(', ')), W.m ],
				[ _('Address'), (s) => cells.ip4(this, s['.name']), W.s ],
				[ _('Port'), (s) => s.listen_port, W.xs ],
				[ _('Interface'), () => _('All'), W.xs ],
				[ _('Active Clients'), (s) => String(wg.peers(s['.name']).filter((p) => p.disabled != '1').length), W.s ]
			], servers, to(S('vpn')), _('No VPN servers.')),
			[ [ _('Create New'), () => cui.drawer(_('Create New VPN Server'), (close) => this.vpnForm(close)) ], [ _('Manage'), S('vpn') ] ], 'ov-vpn'),

			set.box(_('Content Filter'), 'ban', set.table([
				[ _('Name'), () => _('Ad Blocking'), W.m ],
				[ _('Source'), () => set.chip(_('All networks'), 'plain'), W.m ],
				[ _('Filter Scope'), () => set.chip(_('Ads and trackers'), 'plain'), W.xl ],
				[ _('Safe Search'), () => null, W.m ],
				[ _('Schedule'), () => _('Always'), W.l ]
			], filters, to(S('cybersecure')), filter ? _('Ad Blocking is off.') : _('No content filter is installed.')),
			[ [ _('Manage'), S('cybersecure') ] ], 'ov-filter'),

			set.box(_('Network Lists'), 'list', set.table([
				...tables.netlists(this),
				[ _('Count'), (s) => s.loadfile ? null : lists.members(s).length, W.l ]
			], sets, to(S('policy/objects')), _('No network lists.')),
			[ [ _('Create New'), `${S('policy/objects')}#new` ], [ _('Manage'), S('policy/objects') ] ], 'ov-lists')
		]);
	},

	/*
	 * OV04: Create New VPN Server opens the 10.6 drawer form, backed by
	 * WireGuard (the VPN this firmware has): Name, VPN Type (WireGuard
	 * only), Server Address (tunnel subnet gateway), Port, and the network
	 * the clients join. Saving stages a wireguard interface with a fresh
	 * key pair, its firewall zone membership and a rule opening the UDP
	 * port from the Internet zone; it applies through LuCI's Save & Apply
	 * with rollback. No Teleport or UniFi gateway service is implied.
	 */
	vpnForm(close) {
		const zones = uci.sections('firewall', 'zone').map((z) => z.name).filter((z) => z && z != 'wan');
		const f = new set.Form();

		f.input('name', _('Name'), wg.freeName(), { validate: set.vNewNet });
		f.radios('type', _('VPN Type'), 'wireguard', [ [ 'wireguard', 'WireGuard' ] ], {
			help: _('This firmware provides WireGuard. OpenVPN, L2TP and Teleport servers are not available.') });
		f.input('address', _('Gateway IP/Subnet'), wg.freeSubnet(), { placeholder: wg.subnetAt(wg.SUBNET_FIRST),
			help: _('The server address inside the tunnel; clients get addresses from this subnet.'),
			validate: (v) => set.vCidr(v) || wg.clash(v) });
		f.input('port', _('Port'), wg.freePort(), { validate: (v) => wg.vPort(v) });
		f.select('zone', _('Network Access'), zones.indexOf('lan') >= 0 ? 'lan' : zones[0], zones.map((z) => [ z, data.netLabel(z) ]), {
			help: _('Clients are treated like this firewall zone.') });
		f.fold(_('Advanced'));
		f.input('mtu', _('MTU'), '', { placeholder: '1420', validate: (v) => v && (!/^\d+$/.test(v) || +v < 1280 || +v > 9200) ? _('Enter 1280 to 9200, or leave empty.') : null });

		return set.editor({
			creating: true,
			form: f,
			back: close,
			saved: () => { close(); location.reload(); },
			applyLabel: _('Create'),
			/* the same server Settings > VPN creates (cortex/wg.js) */
			save: (v) => wg.createServer({ name: v.name, port: v.port, addr: v.address, zone: v.zone, mtu: v.mtu })
		});
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
