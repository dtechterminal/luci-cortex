'use strict';
'require view';
'require dom';
'require uci';
'require cortex.set as set';
'require cortex.data as data';
'require cortex.vlan as vlan';
'require cortex.vlanui as vui';

/*
 * Settings > Networks: the local networks (static interfaces outside the
 * WAN zone) with their DHCP server, IPv6, VLAN ID (a bridge VLAN on the LAN
 * bridge, cortex/vlan.js) and, for new networks, an isolated firewall zone
 * or an existing one. Edits are staged as UCI changes.
 * Licensed to the public under the Apache License 2.0.
 */

const WAN_PROTO = /^(dhcp|dhcpv6|pppoe|pppoa|3g|qmi|ncm|mbim|wwan|modemmanager|wireguard|openvpn|l2tp|pptp|6in4|6to4|6rd|dslite|map|gre|vxlan)$/;

function label(n) {
	return n.length <= 4 ? n.toUpperCase() : n;
}

return view.extend({
	load() {
		return Promise.all([ set.useStyles(), uci.load([ 'network', 'dhcp', 'firewall', 'system' ]), set.ifaces(), set.leases() ]);
	},

	render([ , , ifaces, leases ]) {
		this.live = {};
		ifaces.forEach((i) => this.live[i.interface] = i);
		this.leases = leases.dhcp_leases || [];
		this.root = E('div', { 'class': 'u-set' });
		if (location.hash == '#new') this.edit(null); else this.list();

		return this.root;
	},

	zoneOf(n) {
		return uci.sections('firewall', 'zone').filter((z) => L.toArray(z.network).indexOf(n) >= 0)[0];
	},

	/* local networks: not loopback, not WAN-type, not in the wan zone */
	nets() {
		return uci.sections('network', 'interface').filter((s) => s['.name'] != 'loopback' && !WAN_PROTO.test(s.proto || '') && this.zoneOf(s['.name'])?.name != 'wan');
	},

	/* the network whose subnet holds this browser's address (cx-remote), else the page's host */
	sessNet() {
		const ip = String(vui.remote() || '').replace(/^::ffff:/i, '');
		const find = (a) => this.nets().filter((s) => {
			const sb = this.sub(s), x = set.ip2n(a);

			return sb && x != null && ((x & ((0xffffffff << (32 - sb.bits)) >>> 0)) >>> 0) == sb.net;
		})[0]?.['.name'];

		return find(ip) || find(location.hostname) || null;
	},

	dhcpOf(n) {
		return uci.sections('dhcp', 'dhcp').filter((d) => (d.interface || d['.name']) == n)[0];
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

		const bits = +m[2], ip = set.ip2n(m[1]);
		const net = bits ? (ip & ((0xffffffff << (32 - bits)) >>> 0)) >>> 0 : 0;

		return { ip: m[1], bits, net, cidr: `${set.n2ip(net)}/${bits}` };
	},

	pool(s, d) {
		const sb = this.sub(s);

		if (!sb || !d || d.ignore == '1') return null;

		const start = sb.net + (+d.start || 100);
		const size = +d.limit || 150;
		const used = this.leases.filter((l) => { const n = set.ip2n(l.ipaddr); return n >= start && n < start + size; }).length;

		return { start, size, used };
	},

	list() {
		history.replaceState(null, '', location.pathname);
		const host = uci.get('system', '@system[0]', 'hostname') || _('This router');
		const vm = this.vm = vlan.model(vui.io);
		const vids = vm ? vm.nets.filter((n) => !n.def).length : 0;

		dom.content(this.root, [
			set.box(null, null, set.table([
				[ _('Name'), (s) => E('span', {}, [ set.status(this.live[s['.name']]?.up, label(s['.name'])) ]) ],
				/* UniFi shows the VLAN ID column once a second VLAN exists */
				vids ? [ _('VLAN ID'), (s) => { const v = vm.vidOfNet(s['.name']); return v != null ? E('span', { 'class': 'u-vid' }, [ String(v) ]) : null; } ] : null,
				[ _('Router'), () => host ],
				[ _('Subnet'), (s) => this.sub(s)?.cidr ],
				[ _('IPv6 Subnet'), (s) => { const p = (this.live[s['.name']]?.['ipv6-prefix-assignment'] || [])[0]; return p ? `${p.address}/${p.mask}` : null; } ],
				[ _('DHCP'), (s) => { const d = this.dhcpOf(s['.name']); return d && d.ignore != '1' ? _('Server') : _('None'); } ],
				[ _('IP Leases'), (s) => { const p = this.pool(s, this.dhcpOf(s['.name'])); return p ? `${p.used} / ${p.size}` : null; } ],
				[ _('Available'), (s) => { const p = this.pool(s, this.dhcpOf(s['.name'])); return p ? String(p.size - p.used) : null; } ]
			].filter(Boolean), this.nets(), (s) => this.edit(s), _('No local networks.')), [ [ _('Create New'), () => this.edit(null) ] ]),
			vm && !vm.filtering && vids ? set.info(_('VLAN filtering is off on the LAN bridge, so every port carries every VLAN. The first change in a port profile turns it on.')) : '',
			set.links([
				vm ? [ _('Manage port VLAN assignments'), L.url('admin/ports') ] : null,
				[ _('Interfaces (LuCI)'), L.url('admin/network/network') ],
				[ _('DHCP and DNS (LuCI)'), L.url('admin/network/dhcp') ],
				[ _('Routing (LuCI)'), L.url('admin/network/routes') ]
			])
		]);
	},

	edit(s) {
		const n = s ? s['.name'] : null;
		const d = n ? this.dhcpOf(n) : null;
		const sb = s ? this.sub(s) : null;
		const f = new set.Form();
		const taken = uci.sections('network', 'interface').map((x) => x['.name']);
		const dns = L.toArray(d?.dhcp_option).filter((o) => /^(6|option:dns-server),/.test(o)).map((o) => o.split(',').slice(1).join(' '))[0] || '';
		const zones = uci.sections('firewall', 'zone').map((z) => [ z.name, z.name ]);
		const vm = vlan.model(vui.io);
		const net = vm?.nets.filter((x) => x.name == n)[0];
		const vidNow = net && !net.def ? net.vid : null;
		const sess = this.sessNet();
		const used = vm ? vm.managed.concat(vm.unmanaged).filter((x) => x != vidNow) : [];
		const allow = vm ? vm.bridge.ports.filter((p) => vm.ports[p].mode == 'all').map((p) => data.portLabel(p)) : [];
		const vVlan = (v, all) => {
			if (!v) return null;
			if (!/^\d+$/.test(v) || +v < 1 || +v > 4094) return _('Enter 2-4094.');
			if (+v == (vm?.defVid ?? 1)) return _('VLAN %d is the Default network.').format(+v);
			if (used.indexOf(+v) >= 0) return vm.netOf(+v) ? _('VLAN %d is used by %s.').format(+v, label(vm.netOf(+v).name)) : _('VLAN %d is already set up on the LAN bridge.').format(+v);
			if (n && n == sess && String(v) != String(vidNow ?? '') && !all.override) return _('This browser reaches the router through this network; changing its VLAN would cut this page off.');

			return null;
		};
		const inSub = (v, all) => {
			const c = /^([\d.]+)\/(\d+)$/.exec(all.cidr || ''), x = set.ip2n(v);

			if (!v) return null;	/* empty = auto (.100, 150 addresses), as save() writes it */
			if (!c || x == null) return _('Enter a valid IPv4 address.');

			const m = (0xffffffff << (32 - +c[2])) >>> 0;

			return ((x & m) >>> 0) == ((set.ip2n(c[1]) & m) >>> 0) ? null : _('The address must be inside %s.').format(all.cidr);
		};
		const startIp = sb && d ? set.n2ip(sb.net + (+d.start || 100)) : '';
		const endIp = sb && d ? set.n2ip(sb.net + (+d.start || 100) + (+d.limit || 150) - 1) : '';

		if (n)
			f.text(_('Name'), label(n));
		else
			f.input('name', _('Name'), '', { placeholder: 'guest', validate: (v) => set.vName(v) || (taken.indexOf(v) >= 0 ? _('This name is already used.') : null) });

		f.input('cidr', _('Gateway IP/Subnet'), sb ? `${sb.ip}/${sb.bits}` : '', { placeholder: '192.168.10.1/24', validate: (v) => set.vCidr(v),
			helpPopover: true, help: _('The address of this router on the network, with the subnet size.') });

		const vlanHelp = !vm ? _('Device br-lan.ID. Leave empty for a WiFi-only network.') : allow.length
			? _('Carried tagged on the ports set to Allow All (%s); change ports under Port Profiles. Leave empty for a WiFi-only network.').format(allow.join(', '))
			: _('No port is set to Allow All; add it to ports under Port Profiles. Leave empty for a WiFi-only network.');

		if (!n || vidNow != null || (vm && !s.device)) {
			f.input('vlan', _('VLAN ID'), vidNow != null ? String(vidNow) : '', { placeholder: _('none'), validate: vVlan, help: vlanHelp });
			f.check('override', '', false, _('I have another way in; change it anyway'), { show: (v) => n && n == sess && String(v.vlan) != String(vidNow ?? '') });
		}
		else if (net?.def) {
			f.text(_('VLAN ID'), E('span', { 'class': 'u-vid' }, [ `${net.vid} (${_('Default, untagged')})` ]));
		}

		if (!n) {
			f.radios('fw', _('Firewall'), 'isolate', [ [ 'isolate', _('Isolate Network') ], [ 'zone', _('Join a zone') ] ], {
				help: _('Isolated: its own zone (net_<VLAN ID>) that reaches the Internet but not your other networks; the router answers only DHCP and DNS. Fine-tune it in the Policy Engine.') });
			f.check('inet', _('Internet Access'), true, _('Allow Internet Access'), { show: (v) => v.fw == 'isolate' });
			f.select('zone', _('Firewall Zone'), 'lan', zones, { show: (v) => v.fw == 'zone', help: _('"lan" can reach the Internet and the other local networks.') });
		}

		f.radios('dhcp', _('DHCP Mode'), d && d.ignore != '1' ? 'server' : (n ? 'none' : 'server'), [ [ 'server', _('DHCP Server') ], [ 'none', _('None') ] ]);
		f.input('start', _('DHCP Range Start'), startIp, { show: (v) => v.dhcp == 'server', validate: inSub, placeholder: _('auto') });
		f.input('end', _('DHCP Range End'), endIp, { show: (v) => v.dhcp == 'server', placeholder: _('auto'),
			validate: (v, all) => inSub(v, all) || (set.ip2n(v) < set.ip2n(all.start) ? _('The range ends before it starts.') : null) });
		f.input('lease', _('Lease Time'), d?.leasetime || '12h', { show: (v) => v.dhcp == 'server',
			validate: (v) => /^(\d+[smhdw]?|infinite)$/.test(v) ? null : _('E.g. 12h, 30m, 7d or infinite.') });
		f.radios('dnsmode', _('DNS Server'), dns ? 'manual' : 'auto', [ [ 'auto', _('Auto') ], [ 'manual', _('Manual') ] ], { show: (v) => v.dhcp == 'server' });
		f.input('dns', '', dns, { show: (v) => v.dhcp == 'server' && v.dnsmode == 'manual', placeholder: '1.1.1.1 8.8.8.8',
			validate: (v) => v.split(/[\s,]+/).filter(Boolean).length && v.split(/[\s,]+/).filter(Boolean).every((x) => set.IP4.test(x)) ? null : _('Enter one or more IPv4 addresses.') });
		f.fold();
		f.radios('v6', _('IPv6'), s?.ip6assign ? 'pd' : 'off', [ [ 'off', _('Off') ], [ 'pd', _('Prefix Delegation') ] ], {
			adv: true, helpPopover: true, help: _('Assign part of an IPv6 prefix delegated to this router to the network.') });
		f.select('v6size', _('IPv6 Prefix Size'), s?.ip6assign || '64', [ 64, 63, 62, 60, 56 ].map((x) => [ String(x), `/${x}` ]), { adv: true, show: (v) => v.v6 == 'pd' });
		f.check('ra', _('Router Advertisement'), !d || d.ra == 'server', _('SLAAC'), { adv: true, show: (v) => v.v6 == 'pd',
			helpPopover: true, help: _('Advertise the prefix so clients can configure their own IPv6 addresses.') });
		f.check('dhcpv6', _('DHCPv6 Server'), d?.dhcpv6 == 'server', null, { adv: true, show: (v) => v.v6 == 'pd',
			helpPopover: true, help: _('Offer IPv6 addressing and other settings to clients that request DHCPv6.') });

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

		dom.content(this.root, set.editor({
			title: n ? label(n) : _('Create New Network'),
			creating: !n,
			form: f,
			back: () => this.list(),
			save: (v) => this.save(n, v),
			note: n && n == sess ? _('This browser reaches the router through this network.') : null,
			remove: n && n != 'lan' && n != sess ? () => this.remove(n) : null,
			removeLabel: _('Remove Network'),
			removeText: _('Remove the network %s, its DHCP server and its firewall zone membership?').format(n)
		}));
	},

	save(n, v) {
		const name = n || v.name;
		const m = /^([\d.]+)\/(\d+)$/.exec(v.cidr);
		const bits = +m[2], net = (set.ip2n(m[1]) & ((0xffffffff << (32 - bits)) >>> 0)) >>> 0;
		const put = set.put;
		const vm = vlan.model(vui.io);
		const br = vm?.bridge.name || 'br-lan';
		const oldVid = vm?.nets.filter((x) => x.name == n && !x.def)[0]?.vid ?? null;
		const newVid = v.vlan ? +v.vlan : null;

		if (!n) {
			uci.add('network', 'interface', name);
			put('network', name, 'device', newVid ? `${br}.${newVid}` : null);

			if (v.fw == 'isolate') {
				vlan.isolate(vui.io, name, vlan.zoneName(vui.io, name, newVid), { internet: v.inet, v6: v.v6 == 'pd' });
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

		put('network', name, 'proto', 'static');
		put('network', name, 'ipaddr', m[1]);
		put('network', name, 'netmask', set.bits2mask(bits));
		put('network', name, 'ip6assign', v.v6 == 'pd' ? v.v6size : null);

		if (n) {
			put('network', name, 'gateway', v.gateway);
			put('network', name, 'dns', v.rdns.split(/\s+/).filter(Boolean));
		}

		/* an explicit '0' when off, so the firmware default (uci-defaults) leaves it off after an upgrade */
		const brd = n && v.mcsnoop !== undefined ? this.bridgeOf(uci.get('network', name)) : null;

		if (brd) {
			put('network', brd['.name'], 'igmp_snooping', v.mcsnoop ? '1' : '0');

			if (v.mcsnoop)
				put('network', brd['.name'], 'multicast_querier', v.mcquerier ? '1' : '0');
		}

		let d = this.dhcpOf(name);
		let sid = d?.['.name'];

		if (!d && v.dhcp == 'none' && v.v6 != 'pd')
			return;

		if (!d) {
			sid = uci.add('dhcp', 'dhcp', name);
			put('dhcp', sid, 'interface', name);
		}

		put('dhcp', sid, 'ignore', v.dhcp == 'server' ? null : '1');

		if (v.dhcp == 'server') {
			const a = set.ip2n(v.start), b = set.ip2n(v.end);

			put('dhcp', sid, 'start', a != null ? String(a - net) : '100');
			put('dhcp', sid, 'limit', a != null && b != null ? String(b - a + 1) : '150');
			put('dhcp', sid, 'leasetime', v.lease);
			put('dhcp', sid, 'dhcp_option', L.toArray(d?.dhcp_option).filter((o) => !/^(6|option:dns-server),/.test(o))
				.concat(v.dnsmode == 'manual' ? [ `6,${v.dns.split(/[\s,]+/).filter(Boolean).join(',')}` ] : []));
		}

		put('dhcp', sid, 'ra', v.v6 == 'pd' && v.ra ? 'server' : 'disabled');
		put('dhcp', sid, 'dhcpv6', v.v6 == 'pd' && v.dhcpv6 ? 'server' : 'disabled');
	},

	remove(n) {
		const vm = vlan.model(vui.io);
		const vid = vm?.nets.filter((x) => x.name == n && !x.def)[0]?.vid;

		vlan.unisolate(vui.io, n);
		uci.remove('network', n);

		/* its bridge VLAN goes too, unless another network shares it */
		if (vid != null && !vm.nets.some((x) => x.vid == vid && x.name != n))
			vlan.write(vui.io, vm, { vids: vm.managed.filter((x) => x != vid) });

		uci.sections('dhcp', 'dhcp').filter((d) => (d.interface || d['.name']) == n).forEach((d) => uci.remove('dhcp', d['.name']));
		uci.sections('firewall', 'zone').forEach((z) => {
			const l = L.toArray(z.network);

			if (l.indexOf(n) >= 0) {
				const r = l.filter((x) => x != n);

				if (r.length) uci.set('firewall', z['.name'], 'network', r); else uci.unset('firewall', z['.name'], 'network');
			}
		});
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
