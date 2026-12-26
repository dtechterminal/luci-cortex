'use strict';
'require baseclass';
'require uci';
'require cortex.set as set';
'require cortex.vlan as vlan';
'require cortex.vlanui as vui';

/*
 * WAN connections (DHCP, static, PPPoE) on a port of this router, in the
 * "wan" firewall zone: the UCI staging shared by Settings › Internet and
 * the setup wizard. Everything here only stages UCI changes; applying is
 * LuCI's Save & Apply. Licensed to the public under the Apache License 2.0.
 *
 * read(s) turns a connection into the editor's values and save(n, v)
 * writes them back field by field: a field equal to what read() gave is
 * not written at all, so an untouched connection stages nothing, values
 * kept in an equivalent form (keepalive "5,1", "a.b.c.d/nn" addresses, an
 * unset default) stay as written, and keys the caller leaves out of v (the
 * setup wizard) leave the configuration alone. Changing the protocol
 * rewrites everything and drops the old protocol's options.
 *
 * Besides the interface itself a connection may own:
 *   "<name>6"     IPv6 companion: dhcpv6 (DHCPv6, SLAAC) or static, on the
 *                 same device or on "@<name>" (PPPoE static IPv6);
 *                 a static connection may instead carry its static IPv6
 *                 itself (ip6addr on the interface, as LuCI writes it):
 *                 that is read and kept in place;
 *   "<name>_ip"   additional IPv4 addresses: static on "@<name>";
 *   device <dev>  "mtu 1508" for PPPoE at 1500 bytes (RFC 4638);
 *   "mv-<name>"   a macvlan device with a MAC address of its own, for a
 *                 second PPPoE session (or DHCP lease) on a port or VLAN
 *                 that already carries one: providers tell sessions apart
 *                 by MAC, and a second login from the same MAC replaces
 *                 the first. The MAC is random and locally administered
 *                 (marked cortex_auto) unless the editor's MAC clone sets
 *                 one. The connection joins WAN Mode (cortex-multiwan).
 *
 * A phone-only connection ("voice": the provider's separate VoIP VLAN)
 * keeps its routes in a table of its own (ip4table/ip6table), so only
 * traffic from its own address uses it. In the main table its default
 * route carried the devices whenever the Internet connection was down
 * (g2425g-openwrt#172). It is no member of WAN Mode.
 */

/* the upstream protocols and the wan zone are cortex/set.js's */
const WAN_PROTO = set.WAN_PROTO;
/* PPPoE at the full 1500 bytes (RFC 4638): the connection's MTU, and the
   frames its port (and VLAN) must carry: 1500 + 8 bytes of PPPoE header.
   UCI keeps both as strings. */
const PPPOE_MTU = '1500', PPPOE_DEV_MTU = '1508';
const is1500 = (s) => s?.proto == 'pppoe' && s.mtu == PPPOE_MTU;
const KEYS = {
	static: [ 'ipaddr', 'netmask', 'gateway' ],
	pppoe: [ 'username', 'password', 'ipv6', 'reqprefix', 'service', 'ac', 'host_uniq', 'keepalive', 'keepalive_adaptive', 'demand',
		'padi_attempts', 'padi_timeout', 'pppd_options' ],
	dhcp: [ 'hostname', 'vendorid', 'clientid', 'sendopts' ]
};
/* a typed list of servers or addresses: "a, b c" -> [ 'a', 'b', 'c' ] */
const dnsServers = set.splitList;
const empty = (x) => x == null || x === '' || (Array.isArray(x) && !x.length);
const same = (a, b) => L.toArray(a).join(' ') === L.toArray(b).join(' ');
const one = (l) => l.length > 1 ? l : (l[0] || null);
const slaac = (c) => c.reqaddress == 'none' && c.reqprefix == 'no';
/* a static connection with its static IPv6 on the interface itself */
const inline6 = (s) => s?.proto == 'static' && L.toArray(s.ip6addr).length > 0;
/* a phone-only connection's routing table, the number the firmware gives a
   voice VLAN it sets up itself (g2425g-cwmp cwmp.uc voip_table()) */
const voiceTable = (vid) => String(1000 + (+vid || 0));
/* protocols that can run twice on one port/VLAN, each from its own MAC */
const SHARED = [ 'pppoe', 'dhcp' ];

/* a random locally administered unicast MAC address */
function randMac() {
	const b = new Uint8Array(6);

	crypto.getRandomValues(b);
	b[0] = (b[0] & 0xfc) | 0x02;
	return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(':');
}

/* uci set/unset unless the current value is equivalent (an unset option counts as def) */
function putEq(sid, opt, val, def) {
	const cur = uci.get('network', sid, opt);
	const a = empty(cur) ? def : cur;
	const b = empty(val) ? def : val;

	if (empty(a) && empty(b) || !empty(a) && !empty(b) && same(a, b))
		return;

	set.put('network', sid, opt, empty(val) ? null : val);
}

return baseclass.extend({
	WAN_PROTO: WAN_PROTO,
	PPPOE_MTU, PPPOE_DEV_MTU, is1500,
	dnsServers: dnsServers,

	wanZone: () => set.wanZone(),

	/* WAN connections: interfaces in the wan zone with a WAN protocol,
	   without the companions and address aliases a connection owns */
	wans() {
		const zn = L.toArray(this.wanZone()?.network);
		const all = uci.sections('network', 'interface').filter((s) => zn.indexOf(s['.name']) >= 0 && WAN_PROTO.test(s.proto || ''));
		const owned = new Set();

		all.forEach((s) => { if (this.companion(s['.name'])?.ours) owned.add(`${s['.name']}6`); });

		return all.filter((s) => !owned.has(s['.name']) && String(s.device || '')[0] != '@');
	},

	/* the LAN bridge's device section (cortex/vlan.js lanBridge()), or null */
	bridge() {
		return vlan.lanBridge(vui.io);
	},

	/*
	 * Why a connection is down, from netifd's error codes (pppd exit codes,
	 * named by ppp.sh): [ short, long ] or null.
	 */
	downWhy(st) {
		if (!st || st.up)
			return null;

		const codes = (st.errors || []).map((e) => e.code);
		const second = this.mvSec(uci.get('network', st.interface, 'device'));

		if (codes.indexOf('AUTH_TOPEER_FAILED') >= 0)
			return [ _('Login refused'), second ?
				_('The provider refused the login. An additional session is refused when the login has reached its session limit; a session that just ended can still count for a few minutes.') :
				_('The provider refused the login. Check the username and password.') ];
		if (codes.indexOf('CONNECT_FAILED') >= 0)
			return [ _('No answer'), _('The provider did not answer the PPPoE discovery. Check the port and VLAN. After many attempts in a row a provider may stop answering for a few minutes.') ];
		if (codes.indexOf('PEER_DEAD') >= 0)
			return [ _('Lost'), _('The provider stopped answering on the connection.') ];
		return null;
	},

	/* the macvlan device of an additional session (see the header) */
	mvName(n) {
		return `mv-${n}`.slice(0, 15);
	},

	mvSec(d) {
		const s = this.devSec(d);

		return s?.type == 'macvlan' ? s : null;
	},

	/* the port or VLAN a connection's device sits on (through its macvlan) */
	baseDev(d) {
		return String(this.mvSec(d)?.ifname || d || '');
	},

	/* the other connections of protocol proto on port/VLAN dev */
	sharers(dev, proto, n) {
		return this.wans().filter((w) => w['.name'] != n && w.proto == proto && this.baseDev(w.device) == dev);
	},

	/* would connection n (null: new) with values v be an additional session? */
	shared(n, v) {
		const dev = v.tagged ? `${v.port}.${v.vlan}` : v.port;
		const mv = n ? this.mvSec(uci.get('network', n, 'device')) : null;

		return SHARED.indexOf(v.proto) >= 0 && !!dev && dev[0] != '@' &&
			(this.sharers(dev, v.proto, n).some((w) => w.device == dev) || mv?.ifname == dev);
	},

	/* the macvlan section of session name on base; mac: undefined keeps the
	   MAC, '' a random one (kept while it stays random), else that MAC */
	mvPut(name, base, sec, mac) {
		const put = (k, x) => set.put('network', sid, k, x);
		let sid = sec?.['.name'];

		if (!sid) {
			sid = uci.add('network', 'device');
			put('type', 'macvlan');
		}
		put('name', this.mvName(name));
		put('ifname', base);
		put('mode', 'private');
		if (mac === undefined && sec?.macaddr)
			return;
		put('macaddr', mac ? String(mac).toLowerCase() : sec?.cortex_auto == '1' && sec.macaddr || randMac());
		put('cortex_auto', mac ? null : '1');
	},

	/* a new additional session joins WAN Mode (if cortex-multiwan is loaded) */
	mwanJoin(name) {
		const M = 'cortex-multiwan';

		if (!uci.get(M, 'main') || uci.get(M, name))
			return;

		const prio = uci.sections(M, 'wan').reduce((a, w) => Math.max(a, +w.priority || 0), 0) + 1;

		uci.add(M, 'wan', name);
		set.put(M, name, 'priority', String(Math.min(prio, 99)));
		set.put(M, name, 'weight', '50');
	},

	/* a free name for a new connection and its IPv6 companion: wan, wan2, ... */
	freeName() {
		const taken = new Set(uci.sections('network', 'interface').map((x) => x['.name']));
		let name = 'wan';

		for (let suffix = 2; taken.has(name) || taken.has(`${name}6`); suffix++)
			name = `wan${suffix}`;

		return name;
	},

	/* "<n>6": { s, ours }; ours when it is a DHCPv6 or static interface on
	   the connection's device or on "@<n>" */
	companion(n) {
		const s = n ? uci.get('network', `${n}6`) : null;
		const dev = uci.get('network', n, 'device');

		return s ? { s, ours: s['.type'] == 'interface' && /^(dhcpv6|static)$/.test(s.proto || '') && !!s.device && (s.device == dev || s.device == `@${n}`) } : null;
	},

	/* the static interface on "@<n>" that carries additional IPv4 addresses */
	alias(n) {
		return uci.sections('network', 'interface').filter((x) => x['.name'] != `${n}6` && x.proto == 'static' &&
			x.device == `@${n}` && L.toArray(x.ipaddr).length)[0] || null;
	},

	aliasIps(a) {
		const bits = a?.netmask ? set.mask2bits(a.netmask) ?? 32 : 32;

		return L.toArray(a?.ipaddr).map((ip) => ip.indexOf('/') > 0 ? ip : `${ip}/${bits}`);
	},

	/* devices that need "mtu 1508" for PPPoE at 1500: the port, its VLAN,
	   and a session's macvlan */
	mtuDevs(dev) {
		const base = this.baseDev(dev);
		const port = base.split('.')[0];
		const l = !port || port[0] == '@' ? [] : (base == port ? [ port ] : [ port, base ]);

		return l.length && base != dev ? l.concat([ dev ]) : l;
	},

	/*
	 * The editor's values for connection s (null: a new one). Field names
	 * are the keys of save()'s v.
	 */
	read(s) {
		const n = s?.['.name'];
		const proto = s?.proto || 'dhcp';
		const ppp = proto == 'pppoe';
		const [ port, vid ] = this.baseDev(s?.device).split('.');
		const mv = this.mvSec(s?.device);
		const comp = n ? this.companion(n) : null;
		const c6 = comp?.ours ? comp.s : null;
		const in6 = !ppp && !c6 && inline6(s);
		const st6 = c6?.proto == 'static' ? c6 : in6 ? s : null;
		const dns = L.toArray(s?.dns);
		const d4 = ppp || in6 ? dns.filter((a) => a.indexOf(':') < 0) : dns;
		const d6 = ppp || in6 ? dns.filter((a) => a.indexOf(':') >= 0) : L.toArray(c6?.dns);
		const ka = set.splitList(s?.keepalive);
		const [ addr, bits ] = proto == 'static' ? (set.cidr(s) || '').split('/') : [];
		const pd = String((ppp && !c6 ? s?.reqprefix : c6?.reqprefix) || '');
		/* phone only: peerdns 0 is part of it, not a choice of servers */
		const voice = !!s && !set.isMainTable(s.ip4table);
		let mode = s ? 'off' : 'dhcpv6';

		if (ppp && s.ipv6 != '0')
			mode = c6 ? (c6.proto == 'static' ? 'static' : slaac(c6) ? 'slaac' : 'dhcpv6') : s.ipv6 == '1' ? 'off' : s.reqprefix == 'no' ? 'slaac' : 'dhcpv6';
		else if (!ppp && c6)
			mode = c6.proto == 'static' ? 'static' : slaac(c6) ? 'slaac' : 'dhcpv6';
		else if (in6)
			mode = 'static';

		return {
			port: port || '', tagged: !!vid, vlan: vid || '', proto, voice,
			address: addr || '', netmask: bits ? set.bits2mask(+bits) : '', gateway: s?.gateway || '',
			user: s?.username || '', pass: s?.password || '',
			/* a session's random MAC is not a clone */
			macaddr: mv ? (mv.cortex_auto == '1' ? '' : mv.macaddr || '') : this.devSec(s?.device)?.macaddr || s?.macaddr || '',
			mtu: s?.mtu || '', mtu1500: ppp && s.mtu == PPPOE_MTU,
			service: s?.service || '', ac: s?.ac || '', hostuniq: s?.host_uniq || '',
			lcpfail: ka[0] ?? '5', lcpint: ka[1] ?? (ka.length ? '5' : '1'), lcpadaptive: s?.keepalive_adaptive != '0',
			demand: s?.demand || '', padiattempts: s?.padi_attempts || '', paditimeout: s?.padi_timeout || '', pppdopts: s?.pppd_options || '',
			hostname: s?.hostname || '', vendorid: s?.vendorid || '', clientid: s?.clientid || '', sendopts: L.toArray(s?.sendopts),
			dns4auto: proto != 'static' && !(d4.length || s?.peerdns == '0' && !voice && !(ppp && d6.length)),
			dns1: d4[0] || '', dns2: d4.slice(1).join(' '),
			extraips: n ? this.aliasIps(this.alias(n)) : [],
			v6mode: mode, v6opts: L.toArray(c6?.proto == 'dhcpv6' ? c6.sendopts : null),
			pdauto: !/^\d+$/.test(pd), pdsize: /^\d+$/.test(pd) ? pd : '',
			dns6auto: !(d6.length || !ppp && !voice && c6?.peerdns == '0'),
			dns6a: d6[0] || '', dns6b: d6.slice(1).join(' '),
			ip6addr: L.toArray(st6?.ip6addr).join(' '),
			ip6gw: st6?.ip6gw || '',
			ip6prefix: L.toArray(st6?.ip6prefix).join(' ')
		};
	},

	/* the setup wizard's keys: dnsmode/dns and a v6 boolean */
	compat(v, was) {
		const o = Object.assign({}, v);

		if (o.dnsmode !== undefined && o.dns4auto === undefined) {
			const l = dnsServers(o.dns).filter((a) => o.proto != 'pppoe' || a.indexOf(':') < 0);
			/* "manual" with only IPv6 servers (PPPoE): IPv4 stays as read */
			const auto = o.dnsmode != 'manual' || !l.length && o.proto == was.proto && was.dns4auto;

			Object.assign(o, { dns4auto: o.proto != 'static' && auto, dns1: l[0] || '', dns2: l.slice(1).join(' ') });
		}

		/* v6: a DHCPv6 companion or PPPoE IPv6; any other IPv6 setup stays */
		if (o.v6 !== undefined && o.v6mode === undefined)
			o.v6mode = o.v6 ? (was.v6mode != 'off' ? was.v6mode : 'dhcpv6') : (was.v6mode == 'static' && o.proto != 'pppoe' ? 'static' : 'off');

		return o;
	},

	/*
	 * Stage connection n (null: a new one named v.name).
	 * v: read()'s fields, or the wizard's { port, tagged, vlan, proto,
	 *    address, netmask, gateway, user, pass, dnsmode, dns, v6, mtu, name },
	 *    plus v6after4 (the IPv6 companion on @<name>, as set.jioFiber())
	 * ports: the router's built-in Ethernet port names.
	 */
	save(n, v, ports) {
		const name = n || v.name;
		const put = (sid, k, x) => set.put('network', sid, k, x);
		const was = this.read(n ? uci.get('network', n) : null);
		const oldDev = n ? uci.get('network', n, 'device') : null;
		const c6 = n ? this.companion(n) : null;
		/* static IPv6 kept on the interface itself (read() shows it as Static) */
		const wasIn6 = !!n && !c6?.ours && was.proto == 'static' && inline6(uci.get('network', n));
		const al = n ? this.alias(n) : null;
		const z = this.wanZone();
		const join = (x) => { if (z && L.toArray(z.network).indexOf(x) < 0) set.put('firewall', z['.name'], 'network', L.toArray(z.network).concat([ x ])); };

		v = this.compat(v, was);

		const protoCh = !n || was.proto != v.proto;
		const ch = (...ks) => ks.some((k) => v[k] !== undefined && (protoCh || JSON.stringify(v[k]) !== JSON.stringify(was[k])));
		const val = (k) => v[k] !== undefined ? v[k] : was[k];
		const ppp = v.proto == 'pppoe';
		/* phone only (not offered for PPPoE) */
		const own = !ppp && !!val('voice');
		const base = v.tagged ? `${v.port}.${v.vlan}` : v.port;
		const oldMv = n ? this.mvSec(oldDev) : null;
		/* a second session/lease on the port or VLAN: its own macvlan */
		const shared = this.shared(n, v);
		const dev = shared ? this.mvName(name) : base;
		const devCh = !!n && oldDev != dev;
		const was1500 = was.proto == 'pppoe' && was.mtu1500;
		/* before the macvlan section may go */
		const oldDevs = was1500 ? this.mtuDevs(oldDev) : [];

		if (!n) {
			uci.add('network', 'interface', name);
			join(name);
		}

		put(name, 'proto', v.proto);
		put(name, 'device', dev);

		/* the old protocol's options go */
		if (n && protoCh) {
			(KEYS[was.proto] || []).forEach((k) => put(name, k, null));
			if (wasIn6) [ 'ip6addr', 'ip6gw', 'ip6prefix' ].forEach((k) => put(name, k, null));
			if (v.proto == 'static') put(name, 'peerdns', null);
		}

		if (v.proto == 'static') {
			/* IPv4 may be left empty when IPv6 is static (an IPv6-only voice VLAN) */
			if (ch('address', 'netmask')) {
				put(name, 'ipaddr', v.address || null);
				put(name, 'netmask', v.address ? v.netmask : null);
			}
			if (ch('gateway')) put(name, 'gateway', v.gateway);
		}
		else if (ppp) {
			if (ch('user')) put(name, 'username', v.user);
			if (ch('pass')) put(name, 'password', v.pass);
			[ [ 'service', 'service' ], [ 'ac', 'ac' ], [ 'hostuniq', 'host_uniq' ], [ 'demand', 'demand' ], [ 'padiattempts', 'padi_attempts' ],
				[ 'paditimeout', 'padi_timeout' ], [ 'pppdopts', 'pppd_options' ] ].forEach(([ k, o ]) => { if (ch(k)) putEq(name, o, v[k]); });
			if (ch('lcpfail', 'lcpint')) putEq(name, 'keepalive', `${val('lcpfail')} ${val('lcpint')}`, '5 1');
			if (ch('lcpadaptive')) putEq(name, 'keepalive_adaptive', v.lcpadaptive ? '1' : '0', '1');
		}
		else if (v.proto == 'dhcp') {
			[ 'hostname', 'vendorid', 'clientid', 'sendopts' ].forEach((k) => { if (ch(k)) putEq(name, k, v[k]); });
		}

		if (shared) {
			const old = devCh && !oldMv ? this.devSec(oldDev) : null;

			if (old?.macaddr) set.put('network', old['.name'], 'macaddr', null);
			if (uci.get('network', name, 'macaddr') != null) put(name, 'macaddr', null);
			this.mvPut(name, base, oldMv, !oldMv || ch('macaddr') ? val('macaddr') : undefined);
			if (!n) {
				/* behind the other WANs: a new session must not take the default route */
				const top = this.wans().filter((w) => w['.name'] != name).reduce((a, w) => Math.max(a, +w.metric || 0), 0);

				put(name, 'metric', String(top + 10));
				if (!own) this.mwanJoin(name);
			}
		}
		else {
			if (ch('macaddr') || devCh || uci.get('network', name, 'macaddr') != null)
				this.devMac(name, oldMv ? null : oldDev, dev, val('macaddr'));
			if (oldMv) uci.remove('network', oldMv['.name']);
		}

		/* MTU; "Use 1500 MTU" over PPPoE needs 1508-byte frames on the port */
		const now1500 = ppp && (v.mtu1500 !== undefined ? !!v.mtu1500 : String(val('mtu')) == PPPOE_MTU);

		if (ch('mtu', 'mtu1500')) putEq(name, 'mtu', now1500 ? PPPOE_MTU : v.mtu);

		const newDevs = now1500 ? this.mtuDevs(dev) : [];

		if (oldDevs.join() != newDevs.join()) {
			oldDevs.filter((d) => newDevs.indexOf(d) < 0).forEach((d) => this.devMtu(d, false, name));
			newDevs.forEach((d) => this.devMtu(d, true, name));
		}

		/* DNS: IPv4 servers on the interface; over PPPoE the IPv6 ones too */
		const mode = val('v6mode');
		const l4 = [ val('dns1'), ...dnsServers(val('dns2')) ].filter(Boolean);
		const l6 = [ val('dns6a'), ...dnsServers(val('dns6b')) ].filter(Boolean);
		const man4 = v.proto == 'static' || !val('dns4auto');
		/* the static IPv6 stays on the interface while the mode stays static */
		const in6 = wasIn6 && v.proto == 'static';

		if (ppp && ch('dns4auto', 'dns1', 'dns2', 'dns6auto', 'dns6a', 'dns6b', 'v6mode')) {
			const man6 = mode != 'off' && l6.length > 0 && (mode == 'static' || !val('dns6auto'));

			putEq(name, 'peerdns', man4 || man6 ? '0' : null, '1');
			putEq(name, 'dns', (man4 ? l4 : []).concat(man6 ? l6 : []));
		}
		else if (in6) {
			/* IPv4 and IPv6 servers share the interface's list */
			if (ch('dns1', 'dns2', 'dns6a', 'dns6b', 'v6mode')) putEq(name, 'dns', l4.concat(mode == 'static' ? l6 : []));
		}
		else if (!ppp && ch('dns4auto', 'dns1', 'dns2', 'voice')) {
			if (v.proto != 'static') putEq(name, 'peerdns', man4 || own ? '0' : null, '1');
			putEq(name, 'dns', man4 ? l4 : null);
		}

		/* additional IPv4 addresses */
		if (ch('extraips')) this.aliasSave(name, val('extraips'), al, join);

		/* IPv6: PPPoE runs DHCPv6 itself (ipv6 auto); otherwise "<name>6" */
		const six = `${name}6`;
		const cs = c6?.ours ? c6.s : null;
		const csProto = cs?.proto;
		const csDev = cs?.device;
		const want = ppp ? (mode == 'static' ? 'static' : null) : (mode == 'off' ? null : mode == 'static' ? 'static' : 'dhcpv6');
		const v6ch = ch('v6mode', 'pdauto', 'pdsize');
		const pd = val('pdauto') ? 'auto' : String(val('pdsize'));

		if (ppp && (v6ch || protoCh)) {
			/* written out for a new PPPoE connection, as the wizard always did */
			(protoCh ? (sid, k, x) => put(sid, k, x) : putEq)(name, 'ipv6', mode == 'off' ? '0' : mode == 'static' ? '1' : 'auto', 'auto');
			putEq(name, 'reqprefix', mode == 'slaac' ? 'no' : mode == 'dhcpv6' ? pd : null, 'auto');
		}

		if (in6) {
			if (want == 'static' && ch('ip6addr', 'ip6gw', 'ip6prefix')) {
				putEq(name, 'ip6addr', one(dnsServers(val('ip6addr'))));
				putEq(name, 'ip6gw', val('ip6gw'));
				putEq(name, 'ip6prefix', one(dnsServers(val('ip6prefix'))));
			}
			else if (want != 'static' && v6ch)
				[ 'ip6addr', 'ip6gw', 'ip6prefix' ].forEach((k) => put(name, k, null));
		}

		if (in6 && want == 'static') {
			/* kept on the interface, above */
		}
		else if (c6 && !c6.ours) {
			/* another interface has the name: left alone (the editor refuses) */
		}
		else if (!want) {
			if (cs && (v6ch || protoCh)) this.drop(six);
		}
		else {
			if (!cs) {
				uci.add('network', 'interface', six);
				join(six);
			}

			/* v.v6after4: DHCPv6 on the connection (@name), so it starts once IPv4 is up */
			const on4 = ppp || !!v.v6after4 || csDev == `@${name}`;

			if (!cs || v6ch || protoCh || devCh || (v.v6after4 && csDev != `@${name}`)) {
				put(six, 'proto', want);
				put(six, 'device', on4 ? `@${name}` : dev);
				if (cs && csProto != want)
					(want == 'static' ? [ 'reqaddress', 'reqprefix', 'sendopts', 'peerdns' ] : [ 'ip6addr', 'ip6gw', 'ip6prefix' ]).forEach((k) => put(six, k, null));
				if (want == 'dhcpv6') {
					putEq(six, 'reqaddress', mode == 'slaac' ? 'none' : 'try', 'try');
					putEq(six, 'reqprefix', mode == 'slaac' ? 'no' : pd, 'auto');
				}
			}

			const fresh = !cs || csProto != want;

			if (want == 'dhcpv6' && (fresh || ch('v6opts'))) putEq(six, 'sendopts', val('v6opts'));
			if (want == 'static' && (fresh || ch('ip6addr', 'ip6gw', 'ip6prefix'))) {
				putEq(six, 'ip6addr', one(dnsServers(val('ip6addr'))));
				putEq(six, 'ip6gw', val('ip6gw'));
				putEq(six, 'ip6prefix', one(dnsServers(val('ip6prefix'))));
			}
			if (!ppp && (fresh || v6ch || ch('dns6auto', 'dns6a', 'dns6b', 'voice'))) {
				const man6 = want == 'static' || !val('dns6auto');

				if (want != 'static') putEq(six, 'peerdns', man6 || own ? '0' : null, '1');
				putEq(six, 'dns', man6 ? l6 : null);
			}
		}

		/* phone only: the routing table, and out of WAN Mode */
		if (own && (ch('voice') || want && !cs && !in6)) {
			const cur = uci.get('network', name, 'ip4table');

			this.ownTable(name, set.isMainTable(cur) ? voiceTable(v.tagged ? v.vlan : 0) : cur);
			if (uci.get('cortex-multiwan', name)?.['.type'] == 'wan') uci.remove('cortex-multiwan', name);
		}
		else if (!own && was.voice && (protoCh || ch('voice')))
			this.ownTable(name, null);

		/* the port leaves the LAN bridge */
		this.lanOut(v.port);
	},

	/* the routing table of connection name and its IPv6 companion (null: main) */
	ownTable(name, table) {
		putEq(name, 'ip4table', table);
		putEq(name, 'ip6table', table);
		if (this.companion(name)?.ours) putEq(`${name}6`, 'ip6table', table);
	},

	/* port p leaves the LAN bridge and every bridge VLAN (cortex/vlan.js).
	   -> { ports: the bridge's ports before, profile: p's VLAN profile
	   (with VLAN filtering) } or null when p was not in it */
	lanOut(p) {
		const b = this.bridge();

		if (!b || L.toArray(b.ports).indexOf(p) < 0)
			return null;

		const vm = vlan.model(vui.io);	/* before the port list changes */
		const was = L.toArray(b.ports);
		const rest = was.filter((x) => x != p);

		set.put('network', b['.name'], 'ports', rest);
		if (vm?.filtering)
			vlan.write(vui.io, vm, { ports: rest });

		return { ports: was, profile: vm?.filtering && vm.ports?.[p] ? vm.ports[p] : null };
	},

	/* port p back into the LAN bridge: at its place in order (the ports
	   lanOut() gave) when the others are as they were, else last; with
	   VLAN filtering with profile pr, else Default untagged + Allow All */
	lanIn(p, order, pr) {
		const b = this.bridge();

		if (!b || L.toArray(b.ports).indexOf(p) >= 0)
			return;

		const vm = vlan.model(vui.io);
		const cur = L.toArray(b.ports);
		const o = L.toArray(order);
		const all = o.indexOf(p) >= 0 && same(o.filter((x) => x != p), cur) ? o : cur.concat([ p ]);

		set.put('network', b['.name'], 'ports', all);
		if (vm?.filtering)
			vlan.write(vui.io, vm, pr ? { ports: all, profiles: { [p]: pr } } : { ports: all });
	},

	/* is VLAN vid one of the LAN bridge's (a network on it, or a bridge VLAN)? */
	lanVlan(vid) {
		const m = vlan.model(vui.io);

		return !!m && m.managed.concat(m.unmanaged).indexOf(+vid) >= 0;
	},

	/* does anything in the network config use device d (its own section aside)? */
	devUsed(d) {
		return uci.sections('network').some((x) => x['.type'] == 'interface' ? x.device == d :
			x['.type'] == 'device' && (x.ifname == d || L.toArray(x.ports).indexOf(d) >= 0));
	},

	/* additional addresses: "<name>_ip" (or a free name) on "@<name>" */
	aliasSave(name, list, al, join) {
		if (!list.length) {
			if (al) this.drop(al['.name']);
			return;
		}

		if (al && same(this.aliasIps(al), list))
			return;

		let sid = al?.['.name'];

		if (!sid) {
			sid = `${name}_ip`;
			for (let i = 2; uci.get('network', sid); i++)
				sid = `${name}_ip${i}`;
			uci.add('network', 'interface', sid);
			join(sid);
			set.put('network', sid, 'proto', 'static');
			set.put('network', sid, 'device', `@${name}`);
		}

		set.put('network', sid, 'ipaddr', list);
		set.put('network', sid, 'netmask', null);
	},

	/* the "config device" section of device d, if any */
	devSec(d) {
		return d ? uci.sections('network', 'device').filter((x) => x.name == d)[0] || null : null;
	},

	/* a new "config device" section for dev (an 802.1q one for "port.vid") -> its id */
	addDev(dev) {
		const [ port, vid ] = dev.split('.');
		const sid = uci.add('network', 'device');

		if (vid) {
			set.put('network', sid, 'type', '8021q');
			set.put('network', sid, 'ifname', port);
			set.put('network', sid, 'vid', vid);
		}
		set.put('network', sid, 'name', dev);

		return sid;
	},

	/*
	 * MAC clone. netifd ignores "macaddr" on an interface whose device is a
	 * VLAN (pon0.4051): it goes on the device's own section, reused or
	 * created (an 802.1q one for a VLAN). A macaddr left on the interface by
	 * an older version moves there; a device change takes it along.
	 */
	devMac(name, oldDev, dev, mac) {
		set.put('network', name, 'macaddr', null);
		const old = oldDev != dev ? this.devSec(oldDev) : null;

		if (old?.macaddr) set.put('network', old['.name'], 'macaddr', null);
		if (!dev || dev[0] == '@') return;

		const sec = this.devSec(dev);

		if (!mac) {
			if (sec?.macaddr) set.put('network', sec['.name'], 'macaddr', null);
			return;
		}

		set.put('network', sec?.['.name'] || this.addDev(dev), 'macaddr', String(mac).toLowerCase());
	},

	/* "mtu 1508" on device d: a "config device" section, reused or created;
	   released only when no other PPPoE connection at 1500 uses d */
	devMtu(d, on, self) {
		const sec = uci.sections('network', 'device').filter((x) => x.name == d)[0];

		if (on) {
			const sid = sec?.['.name'] || uci.add('network', 'device');

			if (!sec) set.put('network', sid, 'name', d);
			if (!(+uci.get('network', sid, 'mtu') >= +PPPOE_DEV_MTU)) set.put('network', sid, 'mtu', PPPOE_DEV_MTU);
			return;
		}

		if (!sec || sec.mtu != PPPOE_DEV_MTU || this.wans().some((w) => w['.name'] != self && is1500(w) && this.mtuDevs(w.device).indexOf(d) >= 0))
			return;

		if (Object.keys(sec).some((k) => k[0] != '.' && k != 'name' && k != 'mtu'))
			set.put('network', sec['.name'], 'mtu', null);
		else
			uci.remove('network', sec['.name']);
	},

	/* an interface and its firewall zone membership */
	drop(sid) {
		uci.remove('network', sid);
		uci.sections('firewall', 'zone').forEach((z) => {
			const l = L.toArray(z.network);

			if (l.indexOf(sid) >= 0) set.put('firewall', z['.name'], 'network', l.filter((x) => x != sid));
		});
	},

	remove(n, ports) {
		const s = uci.get('network', n);
		const port = this.baseDev(s?.device).split('.')[0];
		const al = this.alias(n);
		const mv = this.mvSec(s?.device);

		if (is1500(s))
			this.mtuDevs(s.device).forEach((d) => this.devMtu(d, false, n));
		if (this.companion(n)?.ours) this.drop(`${n}6`);
		if (al) this.drop(al['.name']);
		this.drop(n);
		if (mv) {
			uci.remove('network', mv['.name']);
			if (uci.get('cortex-multiwan', n)?.['.type'] == 'wan') uci.remove('cortex-multiwan', n);
		}

		/* give the port back to the LAN when nothing else uses it
		   (back as Default untagged + Allow All) */
		const used = uci.sections('network', 'interface').some((x) => this.baseDev(x.device).split('.')[0] == port);

		if (port && (ports || []).indexOf(port) >= 0 && !used)
			this.lanIn(port);
	}
});
