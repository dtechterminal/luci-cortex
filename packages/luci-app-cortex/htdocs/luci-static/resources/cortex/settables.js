'use strict';
'require baseclass';
'require uci';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.vlanui as vlanui';
'require cortex.netlists as lists';
'require cortex.e as E';

/*
 * The tables that Settings > Overview and the page of their own both show:
 * WiFi networks, local networks, VPN servers, Network Lists. Each is a list of columns for
 * set.table(), k the page's { snap, live: interface -> netifd's answer, leases:
 * of the DHCP server, devs: name -> device, relay: the repeater's section }. The columns stand in one grid of
 * 1300 px (cortex/set.css .u-grid). Licensed to the public under the Apache
 * License 2.0.
 */

/* the widths of the columns, in parts of that grid */
const W = { xs: 'c100', s: 'c150', m: 'c200', l: 'c250', xl: 'c450' };

/* an address that may be longer than its column */
const long = (text) => text ? E('span', { 'class': 'u-clip', 'data-tip': text.length > 28 ? text : null }, [ text ]) : null;

/* a number of clients, which leads to them */
const count = (n, rest) => E('span', {}, [ n ? E('a', { 'class': 'u-count', 'href': L.url('admin/clients'), 'click': (ev) => ev.stopPropagation() },
	[ data.icon('monitor-smartphone'), String(n) ]) : '0', rest ?? '' ]);

/* "Guests (VLAN 20)", once there is more than one VLAN */
function netName(n) {
	const vm = vlanui.model(), v = vm?.vidOfNet(n);

	return v != null && vm.nets.length > 1 ? _('%s (VLAN %s)').format(vlanui.label(n), v) : vlanui.label(n);
}

/* the WiFi networks: one for each name, which several radios may have; ap: without
   the stations (the WiFi Internet connection, the repeater) */
function wifiGroups(ap) {
	const by = {};

	uci.sections('wireless', 'wifi-iface').forEach((s) => {
		const mode = s.mode || 'ap', k = mode == 'ap' ? `ap\0${s.ssid}` : `x\0${s['.name']}`;

		if (!ap || mode != 'sta')
			(by[k] ??= { ssid: s.ssid || '?', mode, ifaces: [] }).ifaces.push(s);
	});

	return Object.values(by);
}

/* rows: wifiGroups() */
function wifi(k) {
	const off = (x) => x?.disabled == '1';
	/* match the live interface by its UCI section, not by ssid or mode: once an AP is up,
	 * iwinfo overwrites both with runtime values */
	const live = (g) => (k.snap?.wifaces || []).filter((w) => g.ifaces.some((s) => s['.name'] == w.section));
	const air = (g) => live(g).some((w) => w.up), wait = (fn) => (g) => k.snap?.late ? '…' : fn(g);

	return [
		[ _('Name'), (g) => set.status(air(g), g.ssid), W.m ],
		[ _('Network'), (g) => L.toArray(g.ifaces[0].network).map(netName).join(', ') || null, W.m ],
		[ _('Broadcasting APs'), wait((g) => g.mode != 'ap' ? null : air(g) ? _('This router') : _('None')), W.m ],
		/* a band whose radio is off is grey */
		[ _('Radio Band'), (g) => E('span', { 'class': 'u-chips-ro' }, g.ifaces.map((s) => {
			const d = uci.get('wireless', s.device);

			return set.chip(data.BAND[data.bandOf(d)] || _('WiFi'), off(s) || off(d) ? 'plain off' : 'plain', { 'data-tip': off(d) ? _('Radio Off') : null });
		})), W.l ],
		[ _('Clients'), wait((g) => g.mode == 'ap' ? count(live(g).reduce((n, w) => n + w.clients.length, 0)) : null), W.m ],
		/* a station joins another network: the WiFi Internet connection */
		[ _('Security'), (g) => g.mode == 'ap' ? [ ...new Set(g.ifaces.map((s) => set.SEC_NAME[set.enc(s)] || set.enc(s))) ].join(', ') :
			g.mode == 'sta' ? g.ifaces.some((x) => x['.name'] == k.relay) ? _('WiFi Repeater') : _('Internet connection') : `${_('Mode')}: ${g.mode}`, W.l ]
	];
}

/* the network's own range; a VPN's or Tailscale's: this router's address on it, live, else
   as configured. fam: 4 or 6 */
function subnet(s, k, fam) {
	const live = k.live[s['.name']], dev = live?.l3_device || live?.device || s.device, v6 = (x) => data.isIp6(String(x).split('/')[0]);
	const p = fam == 6 ? live?.['ipv6-prefix-assignment']?.[0] : null, own = fam == 4 ? set.subnet(s) : p ? `${p.address}/${p.mask}` : null;

	if (own)
		return long(own);

	if (set.VPN_PROTO.test(s.proto || '')) {
		const now = (live?.[fam == 4 ? 'ipv4-address' : 'ipv6-address'] || []).map((x) => `${x.address}/${x.mask}`);
		const all = (now.length ? now : L.toArray(s.addresses).filter((x) => v6(x) == (fam == 6))).join(', ');

		return all ? E('span', { 'class': 'u-clip', 'data-tip': _('This router\'s address on the tunnel') }, [ all ]) : null;
	}

	/* the network device tailscaled creates (cortex-tailscale: tailscale0), which sets its addresses itself */
	if (!/^tailscale/.test(dev || ''))
		return null;

	const a = (k.devs?.[dev]?.[fam == 4 ? 'ipaddrs' : 'ip6addrs'] || []).map((x) => x.address).find((x) => !data.isLinkLocal(x));

	return E('span', { 'class': 'u-clip', 'data-tip': a ? _('This router: %s').format(a) : null }, [ fam == 4 ? data.TAILNET4 : data.TAILNET6 ]);
}

/* the addresses dnsmasq gives out in s, and how many are taken: { start, size, used } or null */
function pool(s, leases, d = set.dhcpOf(s['.name'])) {
	const sub = set.subnet(s);

	if (!sub || !set.dhcpOn(d))
		return null;

	const { first, size } = set.dhcpPool(data.ip2n(sub.split('/')[0]), d);

	if (!Number.isFinite(first) || !(size >= 1))
		return null;

	return { start: first, size, used: (leases || []).filter((l) => { const n = data.ip2n(l.ipaddr || ''); return n != null && n >= first && n < first + size; }).length };
}

/* rows: set.lans() */
function networks(k) {
	const host = uci.get('system', '@system[0]', 'hostname') || _('This router'), vlans = vlanui.model();

	return [
		[ _('Name'), (s) => set.status(k.live[s['.name']]?.up, data.netLabel(s['.name'])), W.m ],
		[ _('VLAN ID'), (s) => vlans?.vidOfNet(s['.name']), W.xs ],
		[ _('Router'), () => host, W.s ],
		[ _('Subnet'), (s) => subnet(s, k, 4), W.s ],
		[ _('IPv6 Subnet'), (s) => subnet(s, k, 6), W.l ],
		[ _('DHCP'), (s) => set.dhcpOn(set.dhcpOf(s['.name'])) ? _('Server') : _('None'), W.s ],
		[ _('IP Leases'), (s) => { const p = pool(s, k.leases); return p && count(p.used, ` / ${p.size}`); }, W.s ],
		[ _('Available'), (s) => { const p = pool(s, k.leases); return p && Math.max(0, p.size - p.used); }, W.s ]
	];
}

/* rows: wg.servers(), wg: cortex/wg.js, from a page that has it; k.pfx6: the LAN's IPv6 prefix. A server listens at every address of the router */
const vpnServers = (k, wg) => [
	[ _('Name'), (s) => set.status(s.disabled != '1' && k.live[s['.name']]?.up, data.netLabel(s['.name'])), W.m ],
	[ _('VPN Type'), () => 'WireGuard', W.m ],
	[ _('Subnet'), (s) => wg.net(wg.v4(s)), W.m ],
	[ _('IPv6 Subnet'), (s) => s.cortex_ip6share != '1' ? long(wg.v6(s)) : long(k.pfx6 ? `${k.pfx6}::/64 (${_('LAN')})` : _('LAN /64 (no prefix now)')), W.m ],
	[ _('Address'), (s) => wg.v4(s)?.split('/')[0], W.s ],
	[ _('Port'), (s) => s.listen_port, W.xs ],
	[ _('Interface'), () => _('All'), W.xs ],
	[ _('Active Clients'), (s) => String(wg.peers(s['.name']).filter((p) => p.disabled != '1').length), W.s ]
];

/* rows: the ipset sections; most: as many members as fit */
const netlists = (k, most) => [
	[ _('Name'), (s) => s.name || s['.name'], W.m ],
	[ _('Type'), (s) => lists.KNAME[lists.kindOf(s)], W.m ],
	[ _('Source'), (s) => s.loadfile ? _('File') : _('Static'), W.m ],
	[ _('Values'), (s) => lists.values(s, k.leases, most), W.xl ]
];

return baseclass.extend({ W, long, netName, wifiGroups, wifi, pool, networks, vpnServers, netlists });
