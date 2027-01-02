'use strict';
'require view';
'require cortex.dom as dom';
'require uci';
'require cortex.set as set';
'require cortex.repeater as repeater';
'require cortex.data as data';
'require cortex.renew as renew';
'require cortex.vlan as vlan';
'require cortex.vlanui as vui';
'require cortex.settables as tables';
'require cortex.ui as cui';
'require cortex.e as E';

/*
 * Settings > Networks: the local networks (static interfaces outside the
 * WAN zone) with their DHCP server, IPv6, VLAN ID (a bridge VLAN on the LAN
 * bridge, cortex/vlan.js) and, for new networks, an isolated firewall zone
 * or an existing one. Edits are staged as UCI changes.
 * Licensed to the public under the Apache License 2.0.
 */

const label = (n) => data.netLabel(n);

/* mDNS between networks: the firmware's mdns-repeater, whose start script also makes the
   firewall rule. Without "enabled" the router does not have it */
const MDNS = 'mdns_repeater';
const mdns = () => uci.sections(MDNS).filter((s) => s.enabled != null)[0];

return view.extend({
	/* cortex/net.js: opens with the last answers */
	redraw: true,
	late: [],

	load() {
		return Promise.all([ set.useStyles(), uci.load([ 'network', 'dhcp', 'firewall', 'system' ]), set.ifaces(), set.leases(),
			/* addresses of every device: netifd does not know the ones tailscaled sets */
			data.netDevices(), set.loadOpt([ MDNS ]) ]);
	},

	/* uplinks with a delegated prefix: [ { name, label, prefix, len } ] (netifd's
	   ipv6-prefix, as ip6class names it: the interface, or its _6 companion) */
	pdSources() {
		return Object.values(this.live).filter((i) => (i['ipv6-prefix'] || []).length).map((i) => {
			const p = i['ipv6-prefix'][0];

			return { name: i.interface, label: `${data.netLabel(i.interface.replace(/_6$/, ''))} (${p.address}/${p.mask})`, prefix: p.address, len: p.mask };
		});
	},

	take(ifaces, leases, devs) {
		this.devs = devs || {};
		this.live = {};
		ifaces.forEach((i) => this.live[i.interface] = i);
		this.leases = leases.dhcp_leases || [];
	},

	render([ , , ...state ]) {
		this.take(...state);
		this.root = E('div', { 'class': 'u-set u-grid' });
		this.list();
		renew.page(this, { on: 'net clients', draw: this.list, uci: [ 'network', 'dhcp', 'firewall', 'system' ],
			load: () => Promise.all([ set.ifaces(), set.leases(), data.netDevices() ]).then((r) => this.take(...r)) });
		if (location.hash == '#new') this.edit(null);

		return this.root;
	},

	/* local networks: not loopback, not an upstream, VPN or tunnel
	   protocol, not in the wan zone (cortex/set.js lans()) */
	nets: () => set.lans(),

	/* the network whose subnet holds this browser's address (cx-remote), else the page's host */
	sessNet() {
		const ip = String(vui.remote() || '').replace(/^::ffff:/i, '');
		const find = (a) => this.nets().filter((s) => {
			const sb = this.sub(s);

			return !!sb && data.inCidr(a, sb.cidr);
		})[0]?.['.name'];

		return find(ip) || find(location.hostname) || null;
	},

	/* the bridge device section a network sits on directly (br-lan for lan), else null */
	bridgeOf(s) {
		return s?.device ? uci.sections('network', 'device').filter((d) => d.type == 'bridge' && d.name == s.device)[0] || null : null;
	},

	/* { net, bits, ip } of a network */
	sub(s) {
		const c = set.cidr(s);
		const m = c && /^([\d.]+)\/(\d+)$/.exec(c);

		if (!m) return null;

		const bits = +m[2];
		const net = data.netOf(m[1], bits) ?? 0;

		return { ip: m[1], bits, net, cidr: `${set.n2ip(net)}/${bits}` };
	},

	list() {
		history.replaceState(null, '', location.pathname);
		const vm = this.vm = vlan.model(vui.io);
		const vids = vm ? vm.nets.filter((n) => !n.def).length : 0;

		dom.content(this.root, [
			set.box(null, null, set.table(tables.networks(this), this.nets(), (s) => this.edit(s), _('No local networks.')),
				[ [ _('Create New'), () => this.edit(null) ], [ _('Manage'), L.url('admin/network/network') ] ]),
			vm && !vm.filtering && vids ? set.info(_('VLAN filtering is off on the LAN bridge, so every port carries every VLAN. The first change in a port profile turns it on.')) : '',
			this.globals(),
			set.links([
				vm ? [ _('Manage port VLAN assignments'), L.url('admin/ports') ] : null,
				[ _('Interfaces (LuCI)'), L.url('admin/network/network') ],
				[ _('DHCP and DNS (LuCI)'), L.url('admin/network/dhcp') ],
				[ _('Routing (LuCI)'), L.url('admin/network/routes') ]
			])
		]);
	},

	/*
	 * UniFi's page-wide settings under the list: those the router can do. What
	 * needs software or hardware it lacks (RSTP, 802.1X,
	 * jumbo frames, the search for other DHCP servers) is not listed.
	 */
	globals() {
		const lanz = uci.sections('firewall', 'zone').filter((z) => z.name == 'lan')[0], br = vlan.lanBridge(vui.io);
		const posture = lanz?.forward == 'ACCEPT' ? 'allow' : 'block', stp = br?.stp == '1' ? 'stp' : 'off', igmp = br?.igmp_snooping == '1';
		const lists = uci.sections('firewall', 'ipset'), objects = L.url('admin/settings/policy/objects');
		const f = new set.Form(), link = (t, href) => E('a', { 'href': href }, [ t ]);
		const warn = (t, show) => f.text('', E('div', { 'class': 'u-sinfo warn' }, [ data.icon('triangle-alert'), E('span', {}, [ t ]) ]), { show, cls: 'wide' });

		if (lanz) {
			f.radios('posture', _('Default Security Posture'), posture, [ [ 'allow', _('Allow All') ], [ 'block', _('Block All') ] ], { helpPopover: true,
				help: _('What the networks of the LAN zone may do with one another. Devices within one network always reach each other, and all of them the Internet.') })
				.ctl.append(link(_('Zones'), L.url('admin/settings/policy/zones')));
			warn(_('The networks of the LAN zone no longer reach one another. That includes the clients of a VPN server: they keep the router and the Internet, but not the devices at home.'), (v) => v.posture == 'block' && posture != 'block');
		}
		const md = mdns(), nets = this.nets().filter((s) => this.sub(s)).map((s) => [ s['.name'], label(s['.name']) ]), on = md?.enabled == '1', picked = L.toArray(md?.network);

		if (md && nets.length > 1) {
			f.radios('mdns', _('Gateway mDNS Proxy'), on ? 'custom' : 'off', [ [ 'off', _('Off') ], [ 'custom', _('Custom') ] ], { helpPopover: true,
				help: _('Printers, TVs and speakers tell their own network that they are there (mDNS, also called Bonjour). With this, devices of the other chosen networks find them too. To use one, the policies must also allow the traffic between the two networks.') })
				.ctl.append(link(_('Policies'), L.url('admin/settings/policy/table')));
			f.multi('mdnsnets', _('Networks'), picked, nets, { show: (v) => v.mdns == 'custom', validate: (v) => v.length > 1 ? null : _('Choose at least two networks.') });
			warn(_('Devices in the chosen networks can see the names and kinds of each other\'s devices, also those of guests.'), (v) => v.mdns == 'custom' && !on);
		}
		if (br)
			f.check('igmp', _('IGMP Snooping'), igmp, _('Send multicast only to who asked for it'), { helpPopover: true,
				help: _('Streams such as IPTV go only to the ports and WiFi devices that joined them. Who asks for the members is set in the LAN network, under Advanced.') });
		f.text(_('Network Lists'), E('div', {}, [ lists.length ? set.table(tables.netlists(this, 2), lists, () => { location.href = objects; }) : '',
			set.links([ [ _('Create New'), `${objects}#new` ], lists.length ? [ _('Manage'), objects ] : null ]) ]),
			{ cls: 'wide', helpPopover: true, help: _('Named groups of devices, addresses or networks, which a policy can match.') });
		f.head(_('Global Switch Settings'));
		f.text(_('Port Profiles'), link(_('Create New'), `${L.url('admin/ports')}#tab=settings`));
		if (br) {
			f.radios('stp', _('Spanning Tree Protocol'), stp, [ [ 'stp', _('STP') ], [ 'off', _('Disabled') ] ], { helpPopover: true,
				help: _('Finds a loop of cables between the LAN ports or switches and closes one port of it, instead of letting the loop stop the whole network.') });
			warn(_('The LAN and its WiFi pause for about 20 seconds when this is applied. Afterwards a port stays closed for 16 seconds each time a cable is plugged in.'), (v) => v.stp == 'stp' && stp != 'stp');
			warn(_('The LAN and its WiFi pause for a few seconds when this is applied.'), (v) => (v.igmp != igmp || v.stp != stp) && !(v.stp == 'stp' && stp != 'stp'));
		}

		const ed = set.editor({ flat: true, form: f, back: () => this.list(), save: (v) => {
			if (lanz && v.posture != posture) set.put('firewall', lanz['.name'], 'forward', v.posture == 'allow' ? 'ACCEPT' : 'REJECT');
			if (v.mdns == 'custom' || (v.mdns && on)) {
				set.put(MDNS, md['.name'], 'enabled', v.mdns == 'custom' ? '1' : '0');
				if (v.mdns == 'custom') set.put(MDNS, md['.name'], 'network', v.mdnsnets);
			}
			if (br && v.igmp != igmp) set.putSnooping(br['.name'], v.igmp);
			if (br && v.stp != stp) set.put('network', br['.name'], 'stp', v.stp == 'stp' ? '1' : null);
		} });

		ed.classList.add('u-nw-glob');
		return ed;
	},

	edit(s) {
		const n = s ? s['.name'] : null;
		const d = n ? set.dhcpOf(n) : null;
		const sb = s ? this.sub(s) : null;
		const f = new set.Form();
		const taken = uci.sections('network', 'interface').map((x) => x['.name']);
		const dns = set.dhcpOpt(d, 6, ' '), gw = set.dhcpOpt(d, 3);
		const o43 = set.dhcpOpt(d, 43), wins = set.dhcpOpt(d, 44, ' '), bsrv = set.dhcpOpt(d, 66), bfile = set.dhcpOpt(d, 67);
		const zones = uci.sections('firewall', 'zone').map((z) => [ z.name, z.name ]);
		const vm = vlan.model(vui.io);
		const net = vm?.nets.filter((x) => x.name == n)[0];
		const vidNow = net && !net.def ? net.vid : null;
		const sess = this.sessNet();
		const used = vm ? vm.managed.concat(vm.unmanaged).filter((x) => x != vidNow) : [];
		const allow = vm ? vm.bridge.ports.filter((p) => vm.ports[p].mode == 'all').map((p) => data.portLabel(p)) : [];
		const vVlan = (v, all) => {
			if (!v) return null;
			const bad = set.vVlan(v);

			if (bad) return bad;
			if (+v == (vm?.defVid ?? 1)) return _('VLAN %d is the Default network.').format(+v);
			if (used.indexOf(+v) >= 0) return vm.netOf(+v) ? _('VLAN %d is used by %s.').format(+v, label(vm.netOf(+v).name)) : _('VLAN %d is already set up on the LAN bridge.').format(+v);
			if (n && n == sess && String(v) != String(vidNow ?? '') && !all.override) return _('This browser reaches the router through this network; changing its VLAN would cut this page off.');

			return null;
		};
		const inSub = (v, all) => {
			const c = /^([\d.]+)\/(\d+)$/.exec(all.cidr || ''), x = set.ip2n(v);

			if (!v) return null;	/* empty = auto (set.DHCP_DEFAULTS), as save() writes it */
			if (!c || x == null) return _('Enter a valid IPv4 address.');

			return data.inCidr(x, all.cidr) ? null : _('The address must be inside %s.').format(all.cidr);
		};
		const srv = (v) => v.dhcp == 'server';
		/* an existing DHCP option left as it is always passes, so an untouched network saves unchanged */
		const same = (init, fn) => (v, all) => init && v == init ? null : fn(v, all);
		const ips = (v) => data.splitList(v).length && data.splitList(v).every((x) => set.IP4.test(x)) ? null : _('Enter one or more IPv4 addresses.');
		const pool = sb && d ? set.dhcpPool(sb.net, d) : null;
		const startIp = pool ? set.n2ip(pool.first) : '';
		const endIp = pool ? set.n2ip(pool.last) : '';

		/* NW03: the 10.6 editor groups. Identity (Name, Router, Zone), IPv4
		   (address/subnet with the computed summary, VLAN ID, isolation),
		   DHCP, IPv6, then Advanced. Field keys and save() are unchanged. */
		if (n)
			f.text(_('Name'), label(n));
		else
			f.input('name', _('Name'), '', { placeholder: 'guest', validate: (v) => set.vName(v) || (taken.indexOf(v) >= 0 ? _('This name is already used.') : null) });

		f.text(_('Router'), uci.get('system', '@system[0]', 'hostname') || _('This router'));

		if (!n) {
			f.radios('fw', _('Zone'), 'isolate', [ [ 'isolate', _('Isolated (own zone)') ], [ 'zone', _('Existing zone') ] ], {
				helpPopover: true, help: _('Isolated: its own zone (net_<VLAN ID>) that reaches the Internet but not your other networks; the router answers only DHCP and DNS. Fine-tune it in the Policy Engine.') });
			f.select('zone', '', 'lan', zones, { show: (v) => v.fw == 'zone', help: _('"lan" can reach the Internet and the other local networks.') });
		}
		else {
			f.text(_('Zone'), set.zoneOf(n)?.name || '-');
		}

		f.head(_('IPv4'));
		f.input('cidr', _('Gateway IP/Subnet'), sb ? `${sb.ip}/${sb.bits}` : '', { placeholder: '192.168.10.1/24', validate: (v) => set.vCidr(v),
			helpPopover: true, help: _('The address of this router on the network, with the subnet size.') });

		/* the 10.6 summary under the address: computed from the field, read-only */
		const summary = E('div', { 'class': 'u-ipsum' });
		const drawSummary = () => {
			const m = /^([\d.]+)\/(\d+)$/.exec(f.values().cidr || '');
			const ip = m && set.ip2n(m[1]);

			if (ip == null || !m || +m[2] > 30 || +m[2] < 8) {
				dom.content(summary, '');
				return;
			}

			const bits = +m[2], net = data.netOf(ip, bits), bc = (net | (~data.maskOf(bits) >>> 0)) >>> 0;
			const v = f.values();
			const auto = set.dhcpPool(net, {});
			const a = set.ip2n(v.start) ?? auto.first, b = set.ip2n(v.end) ?? auto.last;

			dom.content(summary, [
				[ _('Gateway IP'), m[1] ], [ _('Broadcast IP'), set.n2ip(bc) ], [ _('Usable IPs'), String(bc - net - 1) ],
				[ _('IP Range'), `${set.n2ip(net + 1)} - ${set.n2ip(bc - 1)}` ], [ _('Subnet Mask'), set.bits2mask(bits) ],
				v.dhcp == 'server' ? [ _('DHCP Pool Size'), String(Math.max(0, b - a + 1)) ] : null,
				v.dhcp == 'server' ? [ _('DHCP Range'), `${set.n2ip(a)} - ${set.n2ip(b)}` ] : null
			].filter(Boolean).map(([ k, x ]) => E('div', {}, [ E('span', {}, [ k ]), E('span', {}, [ x ]) ])));
		};
		f.text('', summary);
		f.node.addEventListener('cortex-form-change', drawSummary);
		f.node.addEventListener('input', drawSummary);

		const vlanHelp = !vm ? _('Leave empty for a WiFi-only network.') : allow.length
			? _('Carried tagged on the ports set to Allow All (%s); change ports under Port Profiles. Leave empty for a WiFi-only network.').format(allow.join(', '))
			: _('No port is set to Allow All; add it to ports under Port Profiles. Leave empty for a WiFi-only network.');

		if (!n || vidNow != null || (vm && (!s.device || vlan.ownBridge(vui.io, s.device)))) {
			const fv = f.input('vlan', _('VLAN ID'), vidNow != null ? String(vidNow) : '', { type: 'number', placeholder: _('none'), validate: vVlan, help: vlanHelp });
			/* a number input reads '' for text it cannot parse; that is an error, not "no VLAN" */
			fv.get = () => fv.ctl.validity.badInput ? '?' : fv.ctl.value.trim();
			f.check('override', '', false, _('I have another way in; change it anyway'), { show: (v) => n && n == sess && String(v.vlan) != String(vidNow ?? '') });
		}
		else if (net?.def) {
			f.text(_('VLAN ID'), E('span', { 'class': 'u-vid' }, [ `${net.vid} (${_('Default, untagged')})` ]));
		}

		if (!n)
			f.check('inet', '', true, _('Allow Internet Access'), { show: (v) => v.fw == 'isolate' });

		f.radios('dhcp', _('DHCP Mode'), set.dhcpOn(d) || !n ? 'server' : 'none', [ [ 'none', _('None') ], [ 'server', _('DHCP Server') ] ], repeater.available() ? { helpPopover: true,
			help: _('To put this router\'s devices on another router\'s network, with that router\'s addresses, set up a WiFi repeater: Settings › Internet › Create New › WiFi.') } : {});
		const rStart = f.input('start', _('DHCP Range Start'), startIp, { show: (v) => v.dhcp == 'server', validate: inSub, placeholder: _('auto') });
		const rEnd = f.input('end', _('DHCP Range Stop'), endIp, { show: (v) => v.dhcp == 'server', placeholder: _('auto'),
			validate: (v, all) => inSub(v, all) || (set.ip2n(v) < set.ip2n(all.start) ? _('The range ends before it starts.') : null) });
		/* a changed subnet takes the range along */
		set.rangeFollows(f, [ rStart, rEnd ], (v) => { const x = /^([\d.]+)\/(\d+)$/.exec(v.cidr || ''); return x && !set.vCidr(v.cidr) ? [ x[1], +x[2] ] : null; });
		f.radios('gwmode', _('Default Gateway'), gw ? 'manual' : 'auto', [ [ 'auto', _('Auto') ], [ 'manual', _('Manual') ] ], { show: srv,
			helpPopover: true, help: _('Where devices on this network send their Internet traffic. Auto: this router. Manual: another router on this network, for example when this one is only an access point.') });
		/* the entry as it was passes only while the subnet is as it was, too */
		f.input('gw', '', gw, { show: (v) => srv(v) && v.gwmode == 'manual', placeholder: _('Router address'),
			validate: (v, all) => gw && v == gw && all.cidr == `${sb?.ip}/${sb?.bits}` ? null : set.vIp(v, true) || inSub(v, all) });
		f.radios('dnsmode', _('DNS Server'), dns ? 'manual' : 'auto', [ [ 'auto', _('Auto') ], [ 'manual', _('Manual') ] ], { show: (v) => v.dhcp == 'server' });
		f.input('dns', '', dns, { show: (v) => v.dhcp == 'server' && v.dnsmode == 'manual', placeholder: '1.1.1.1 8.8.8.8',
			validate: same(dns, ips) });
		f.input('lease', _('Lease Time'), d?.leasetime || set.DHCP_DEFAULTS.leasetime, { show: (v) => v.dhcp == 'server',
			validate: (v) => /^(\d+[smhdw]?|infinite)$/.test(v) ? null : _('E.g. 12h, 30m, 7d or infinite.') });

		f.head(_('IPv6'));
		const v6cur = s?.cortex_ip6share == '1' ? 'share' : s?.ip6assign ? 'pd' : 'off';
		f.radios('v6', _('Interface Type'), v6cur, [ [ 'off', _('None') ], [ 'pd', _('Prefix Delegation') ] ].concat(n == 'lan' ? [] : [ [ 'share', _('Share LAN /64') ] ]), {
			helpPopover: true, help: _('Prefix Delegation assigns part of an IPv6 prefix delegated to this router to the network. Share LAN /64 gives the network addresses from the LAN\'s prefix when the ISP delegates a single /64: the router answers neighbour discovery for the hosts on each side (NDP proxy).') });
		f.select('v6size', _('IPv6 Prefix Size'), s?.ip6assign || '64', [ 64, 63, 62, 60, 56 ].map((x) => [ String(x), `/${x}` ]), { show: (v) => v.v6 == 'pd' });

		/* UniFi: Prefix Delegation Interface + Prefix Delegation ID */
		const pds = this.pdSources();
		f.select('v6class', _('Prefix Delegation Interface'), s?.ip6class ? L.toArray(s.ip6class)[0] : '', [ [ '', _('Any') ] ].concat(pds.map((x) => [ x.name, x.label ])), {
			show: (v) => v.v6 == 'pd', helpPopover: true,
			help: _('The uplink whose delegated prefix this network takes a part of. Any: the first one with room.') });
		f.check('v6hintauto', _('Prefix Delegation ID'), !s?.ip6hint, _('Auto'), { show: (v) => v.v6 == 'pd' });
		f.input('v6hint', '', s?.ip6hint || '', { show: (v) => v.v6 == 'pd' && !v.v6hintauto, placeholder: '1',
			help: (() => { const big = pds.filter((x) => x.len).sort((a, b) => a.len - b.len)[0];
				return big ? _('Which /%s of the delegated %s this network gets, in hex (0 to %s).').format('64', `${big.prefix}/${big.len}`, (2 ** Math.max(0, 64 - big.len) - 1).toString(16))
					: _('Which part of the delegated prefix this network gets, in hex. A /64 delegation has only one: 0.'); })(),
			validate: (v, all) => {
				if (all.v6hintauto || all.v6 != 'pd') return null;
				if (!/^[0-9a-fA-F]{1,4}$/.test(v)) return _('Enter a hex number, e.g. 1 or a0.');
				const big = pds.filter((x) => !all.v6class || x.name == all.v6class).map((x) => x.len).filter(Boolean).sort((a, b) => a - b)[0];
				const room = big ? 2 ** Math.max(0, +all.v6size - big) : null;
				if (room != null && parseInt(v, 16) >= room) return _('The delegated /%d has room for %d networks of /%s: enter 0 to %s.').format(big, room, all.v6size, (room - 1).toString(16));
				const dup = uci.sections('network', 'interface').filter((x) => x['.name'] != n && x.ip6assign && x.ip6hint && parseInt(x.ip6hint, 16) == parseInt(v, 16) &&
					(!all.v6class || !x.ip6class || L.toArray(x.ip6class)[0] == all.v6class))[0];
				return dup ? _('The network %s already uses this ID.').format(data.netLabel(dup['.name'])) : null;
			} });
		f.check('ra', _('Router Advertisement'), !d || d.ra == 'server', _('SLAAC'), { show: (v) => v.v6 == 'pd',
			helpPopover: true, help: _('Advertise the prefix so clients can configure their own IPv6 addresses.') });
		f.check('dhcpv6', _('DHCPv6 Server'), d?.dhcpv6 == 'server', null, { show: (v) => v.v6 == 'pd',
			helpPopover: true, help: _('Offer IPv6 addressing and other settings to clients that request DHCPv6.') });

		f.fold();

		/* NW04: the 10.6 DHCP service options, as dnsmasq DHCP options of this network */
		f.check('o43on', '', !!o43, _('Option 43'), { adv: true, show: srv });
		f.input('o43', '', o43, { adv: true, show: (v) => srv(v) && v.o43on, placeholder: '01:04:c0:00:02:0a', help: _('Vendor-specific information, as hex bytes.'),
			validate: same(o43, (v) => /^[\da-f]{2}(:[\da-f]{2})*$/i.test(v) ? null : _('Enter hex bytes separated by colons.')) });
		f.check('bootOn', '', !!(bsrv || bfile), _('Network Boot'), { adv: true, show: srv });
		/* option 66 and 67 each stand alone: a server without a file name, or a file name served by this router */
		f.input('bsrv', _('Boot Server'), bsrv, { adv: true, show: (v) => srv(v) && v.bootOn, placeholder: '192.0.2.10',
			validate: same(bsrv, (v, all) => set.vIp(v, !all.bfile)) });
		f.input('bfile', _('Boot File'), bfile, { adv: true, show: (v) => srv(v) && v.bootOn, placeholder: 'pxelinux.0',
			validate: same(bfile, (v, all) => (!v && all.bsrv) || (v && !/[\s,]/.test(v)) ? null : _('Enter a file name without spaces or commas.')) });
		f.check('winsOn', '', !!wins, _('WINS Server'), { adv: true, show: srv });
		f.input('wins', '', wins, { adv: true, show: (v) => srv(v) && v.winsOn, placeholder: '192.0.2.20', validate: same(wins, ips) });

		if (n) {
			f.input('gateway', _('Upstream Gateway'), s.gateway || '', { adv: true, validate: (v) => set.vIp(v), placeholder: _('none'),
				help: _('Only when this router reaches the Internet through this network.') });
			f.input('rdns', _('DNS for This Router'), L.toArray(s.dns).join(' '), { adv: true, placeholder: _('none'),
				validate: (v) => v.split(/\s+/).filter(Boolean).every((x) => set.IP4.test(x)) ? null : _('Enter IPv4 addresses.') });
		}

		/* IGMP/MLD snooping on the bridge (netifd: igmp_snooping, multicast_querier; the querier follows snooping when unset) */
		const brd = n ? this.bridgeOf(s) : null;

		if (brd) {
			f.check('mcsnoop', _('Multicast Snooping'), brd.igmp_snooping == '1', _('IGMP/MLD snooping'), { adv: true,
				helpPopover: true, help: _('Sends multicast streams (IPTV, SSDP) only to the ports and WiFi devices that joined them instead of to every port. IPv4 mDNS and other 224.0.0.x traffic still go everywhere; IPv6 groups, mDNS included, follow the joins.') });
			f.check('mcquerier', _('Multicast Querier'), (brd.multicast_querier ?? brd.igmp_snooping) == '1', _('Ask devices which groups they want'), { adv: true,
				show: (v) => v.mcsnoop,
				helpPopover: true, help: _('Needed when nothing else on this network sends IGMP/MLD queries. Another querier (e.g. an upstream router) takes over automatically.') });
		}

		/* 10.6: the editor is the right-hand drawer over the list; only a removal changes the list */
		let gone = false;

		cui.drawer(n ? label(n) : _('Create New Network'), (close) => {
			const ed = set.editor({
				creating: !n,
				form: f,
				back: () => { close(); gone ? this.list() : history.replaceState(null, '', location.pathname); },
				saved: () => { close(); this.list(); },
				applyLabel: n ? null : _('Create'),
				save: (v) => this.save(n, v),
				note: n && n == sess ? _('This browser reaches the router through this network.') : null,
				remove: n && n != 'lan' && n != sess ? () => { gone = true; return this.remove(n); } : null,
				removeLabel: _('Remove Network'),
				removeText: _('Remove the network %s, its DHCP server and its firewall zone membership?').format(n)
			});

			drawSummary();

			return ed;
		});
	},

	save(n, v) {
		const name = n || v.name;
		const m = /^([\d.]+)\/(\d+)$/.exec(v.cidr);
		const bits = +m[2], net = data.netOf(m[1], bits);
		const put = set.put;
		const vm = vlan.model(vui.io);
		const br = vm?.bridge.name || vlan.LAN_BRIDGE;
		const oldVid = vm?.nets.filter((x) => x.name == n && !x.def)[0]?.vid ?? null;
		const newVid = v.vlan ? +v.vlan : null;
		const oldDev = n ? uci.get('network', n, 'device') : null;

		if (!n) {
			uci.add('network', 'interface', name);
			put('network', name, 'device', newVid ? `${br}.${newVid}` : null);

			if (v.fw == 'isolate') {
				vlan.isolate(vui.io, name, vlan.zoneName(vui.io, name, newVid), { internet: v.inet, v6: v.v6 == 'pd' || v.v6 == 'share' });
			}
			else {
				const z = uci.sections('firewall', 'zone').filter((x) => x.name == v.zone)[0];

				if (z) put('firewall', z['.name'], 'network', L.toArray(z.network).concat([ name ]));
			}
		}

		/* the bridge VLAN: a new one goes to the Allow All ports; a changed ID keeps its section */
		if (vm && v.vlan !== undefined && newVid != oldVid) {
			const vd = uci.sections('network', 'device').filter((d) => d.type == '8021q' && d.name == uci.get('network', name, 'device'))[0];

			if (n && vd && newVid)
				put('network', vd['.name'], 'vid', String(newVid));
			else if (n)
				put('network', name, 'device', newVid ? `${br}.${newVid}` : null);

			if (oldVid != null && newVid != null)
				vlan.write(vui.io, vm, { renames: { [oldVid]: newVid } });
			else if (oldVid != null)
				vlan.write(vui.io, vm, { vids: vm.managed.filter((x) => x != oldVid || vm.nets.some((y) => y.vid == x && y.name != name)) });
			else
				vlan.write(vui.io, vlan.model(vui.io), {});
		}

		/* no VLAN: a bridge of its own, for the WiFi networks on every band */
		vlan.addOwnBridge(vui.io, name);
		vlan.dropOwnBridge(vui.io, oldDev);

		put('network', name, 'proto', 'static');
		put('network', name, 'ipaddr', m[1]);
		put('network', name, 'netmask', set.bits2mask(bits));
		put('network', name, 'ip6assign', v.v6 == 'pd' ? v.v6size : null);
		put('network', name, 'ip6hint', v.v6 == 'pd' && !v.v6hintauto && v.v6hint ? v.v6hint.toLowerCase() : null);
		put('network', name, 'ip6class', v.v6 == 'pd' && v.v6class ? [ v.v6class ] : null);
		put('network', name, 'cortex_ip6share', v.v6 == 'share' ? '1' : null);

		if (n) {
			put('network', name, 'gateway', v.gateway);
			put('network', name, 'dns', v.rdns.split(/\s+/).filter(Boolean));
		}

		const brd = n && v.mcsnoop !== undefined ? this.bridgeOf(uci.get('network', name)) : null;

		if (brd) set.putSnooping(brd['.name'], v.mcsnoop, v.mcquerier);

		let d = set.dhcpOf(name);
		let sid = d?.['.name'];

		if (!d && v.dhcp == 'none' && v.v6 == 'off')
			return;

		if (!d) {
			sid = uci.add('dhcp', 'dhcp', name);
			put('dhcp', sid, 'interface', name);
		}

		/* one that was off already stays off in its own way */
		put('dhcp', sid, 'ignore', v.dhcp == 'server' ? null : d && !set.dhcpOn(d) ? d.ignore : '1');

		if (v.dhcp == 'server') {
			const o = set.dhcpOpts(net, v.start, v.end);

			/* newer OpenWrt takes a section without it as DHCP off */
			put('dhcp', sid, 'dhcpv4', 'server');
			put('dhcp', sid, 'start', o.start);
			put('dhcp', sid, 'limit', o.limit);
			put('dhcp', sid, 'leasetime', v.lease);
			const list = (x) => data.splitList(x).join(',');
			/* an option the form left as it was keeps its entries byte for byte (spelling, order, duplicates);
			   only a changed one is rewritten, and options this form does not know are never touched */
			const next = {
				3: v.gwmode == 'manual' ? v.gw : '',
				6: v.dnsmode == 'manual' ? v.dns : '',
				43: v.o43on ? v.o43 : '',
				44: v.winsOn ? v.wins : '',
				66: v.bootOn ? v.bsrv : '',
				67: v.bootOn ? v.bfile : ''
			};
			const chg = {};

			[ 3, 6, 43, 44, 66, 67 ].forEach((k) => {
				const isList = k == 6 || k == 44;

				if (next[k] != set.dhcpOpt(d, k, isList ? ' ' : null))
					chg[k] = isList ? list(next[k]) : next[k];
			});
			set.putDhcpOpt(sid, chg);
		}

		/* Share LAN /64: RA of the shared prefix, not on-link (hosts send everything
		   to the router), and odhcpd's NDP relay with the LAN as master */
		const share = v.v6 == 'share';

		put('dhcp', sid, 'ra', (v.v6 == 'pd' && v.ra) || share ? 'server' : 'disabled');
		put('dhcp', sid, 'dhcpv6', v.v6 == 'pd' && v.dhcpv6 ? 'server' : 'disabled');
		put('dhcp', sid, 'ra_slaac', share ? '1' : d?.ra_slaac ?? null);
		put('dhcp', sid, 'ra_offlink', share ? '1' : null);
		put('dhcp', sid, 'ndp', share ? 'relay' : (d?.ndp == 'relay' ? null : d?.ndp ?? null));

		/* the LAN is the relay master while any network shares its prefix */
		const lanD = set.dhcpOf('lan');
		const others = uci.sections('network', 'interface').some((x) => x['.name'] != name && x['.name'] != 'lan' && x.cortex_ip6share == '1' && x.proto != 'wireguard');

		if (lanD && name != 'lan') {
			const on = share || others;

			put('dhcp', lanD['.name'], 'master', on ? '1' : null);
			put('dhcp', lanD['.name'], 'ndp', on ? 'relay' : (lanD.ndp == 'relay' ? null : lanD.ndp ?? null));
		}
	},

	remove(n) {
		const vm = vlan.model(vui.io);
		const vid = vm?.nets.filter((x) => x.name == n && !x.def)[0]?.vid;

		const dev = uci.get('network', n, 'device');

		vlan.unisolate(vui.io, n);
		uci.remove('network', n);
		vlan.dropOwnBridge(vui.io, dev);

		/* its bridge VLAN goes too, unless another network shares it */
		if (vid != null && !vm.nets.some((x) => x.vid == vid && x.name != n))
			vlan.write(vui.io, vm, { vids: vm.managed.filter((x) => x != vid) });

		const md = mdns(), left = L.toArray(md?.network).filter((x) => x != n);

		if (md && left.length != L.toArray(md.network).length) {
			set.put(MDNS, md['.name'], 'network', left);
			if (left.length < 2) set.put(MDNS, md['.name'], 'enabled', '0');
		}

		set.dhcpsOf(n).forEach((d) => uci.remove('dhcp', d['.name']));
		set.zonesOf(n).forEach((z) => {
			const r = L.toArray(z.network).filter((x) => x != n);

			if (r.length) uci.set('firewall', z['.name'], 'network', r); else uci.unset('firewall', z['.name'], 'network');
		});
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
