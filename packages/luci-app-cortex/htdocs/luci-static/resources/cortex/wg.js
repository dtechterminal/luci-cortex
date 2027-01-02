'use strict';
'require baseclass';
'require cortex.dom as dom';
'require rpc';
'require uci';
'require cortex.set as set';
'require cortex.data as data';
'require cortex.e as E';

/*
 * WireGuard helpers for Settings > VPN: keys through luci-proto-wireguard's
 * rpc (luci.wireguard), the UCI model of servers, tunnels and peers, free
 * subnets and addresses, and the client configuration (text, download,
 * copy, QR code drawn with luci-lib-uqr, MIT). Licensed to the public under
 * the Apache License 2.0.
 */

const callKeys = rpc.declare({ object: 'luci.wireguard', method: 'generateKeyPair', expect: { keys: {} } });
const callPub = rpc.declare({ object: 'luci.wireguard', method: 'getPublicAndPrivateKeyFromPrivate', params: [ 'privkey' ], expect: { keys: {} } });
const callPsk = rpc.declare({ object: 'luci.wireguard', method: 'generatePsk', expect: { psk: '' } });
const callInst = rpc.declare({ object: 'luci.wireguard', method: 'getWgInstances', expect: { '': {} } });

const KEY = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/;

/* netifd's protocol name; a server's peers are sections of type
   wireguard_<iface> (luci-proto-wireguard). cortex-ip6share reads the
   same names from /usr/share/cortex/ip6plan.sh (tests/vpn checks them). */
const PROTO = 'wireguard';
const peerType = (iface) => `${PROTO}_${iface}`;

/* the default listen port, the first one offered to a new server */
const PORT = 51820;

/* new servers get 192.168.<n>.1/24, from n = SUBNET_FIRST up */
const SUBNET_FIRST = 7;
const subnetAt = (n) => `192.168.${n}.1/24`;

/* IPv6 from the LAN's /64 (cortex-ip6share, ip6plan.sh IP6_WG): a client
   gets <prefix>::f:0:<hex id>, the server <prefix>::f:0:0 */
const V6_WG = 'f:0';

/* the firewall rule that opens a server's port from the WAN: found again by
   this name, so servers made by older versions keep theirs */
const RULE = (n) => `Allow-WireGuard-${n}`;

/* "a.b.c.d/n" (or a bare address, /32) -> [ first, size ] of the network, or null */
function range(cidr) {
	const m = /^([0-9.]+)(?:\/([0-9]+))?$/.exec(cidr || '');
	const n = m && data.ip2n(m[1]);

	if (n == null || (m[2] != null && +m[2] > 32))
		return null;

	const b = m[2] == null ? 32 : +m[2];

	return [ data.netOf(n, b), 2 ** (32 - b) ];
}

const overlap = (a, b) => a && b && a[0] < b[0] + b[1] && b[0] < a[0] + a[1];

return baseclass.extend({
	KEY, PROTO, PORT, SUBNET_FIRST, V6_WG,
	range, overlap, peerType, subnetAt, RULE,

	/* a failed call (RPC error, expired session) gets the same plain
	   sentence as a bad answer; the raw error goes to the console */
	keys() {
		const no = () => new Error(_('The router could not generate a WireGuard key pair.'));

		return callKeys().then((k) => {
			if (!KEY.test(k?.priv || '') || !KEY.test(k?.pub || ''))
				throw no();

			return k;
		}, (e) => { console.warn(e); throw no(); });
	},

	psk() {
		const no = () => new Error(_('The router could not generate a preshared key.'));

		return callPsk().then((k) => {
			if (!KEY.test(k || ''))
				throw no();

			return k;
		}, (e) => { console.warn(e); throw no(); });
	},

	/*
	 * The preshared key a client's save stores. An edit keeps the field as
	 * it is and never makes a new key (that would cut the device off until
	 * it imports its configuration again). A new client gets the key typed,
	 * or a new one from the router, unless "Use a preshared key" is off
	 * (v.usePsk). A failed generation rejects, so the create stops.
	 */
	pskFor(v, creating) {
		if (!creating)
			return Promise.resolve(v.psk || '');
		if (!v.usePsk)
			return Promise.resolve('');

		return v.psk ? Promise.resolve(v.psk) : this.psk();
	},

	pub: (priv) => set.quiet(callPub(priv), {}).then((k) => KEY.test(k?.pub || '') ? k.pub : ''),
	instances: () => set.quiet(callInst(), {}),

	/* WireGuard interfaces: servers listen on a port, tunnels dial out */
	isServer: (s) => s?.proto == PROTO && !!s.listen_port,
	all: () => uci.sections('network', 'interface').filter((s) => s.proto == PROTO),
	servers() { return this.all().filter(this.isServer); },
	tunnels() { return this.all().filter((s) => !s.listen_port); },
	peers: (iface) => uci.sections('network', peerType(iface)),
	v4: (s) => L.toArray(s?.addresses).filter((a) => a.indexOf(':') < 0)[0] || '',
	v6: (s) => L.toArray(s?.addresses).filter((a) => a.indexOf(':') >= 0)[0] || '',

	/* "192.168.7.0/24" for "192.168.7.1/24" */
	net(cidr) {
		const r = range(cidr);

		return r ? `${data.n2ip(r[0])}/${32 - Math.log2(r[1])}` : null;
	},

	/* error text when cidr overlaps a local network or another VPN */
	clash(cidr, skip) {
		const r = range(cidr);
		const lan = set.lans().filter((s) => s.proto == 'static' && overlap(r, range(set.subnet(s))))[0];
		const vpn = uci.sections('network', 'interface').filter((s) => set.VPN_PROTO.test(s.proto || '') && s['.name'] != skip && [ ...L.toArray(s.addresses), ...L.toArray(s.remote_nets) ].some((a) => overlap(r, range(a))))[0];

		if (lan) return _('This subnet overlaps the network %s.').format(data.netLabel(lan['.name']));
		if (vpn) return _('This subnet overlaps the VPN %s.').format(data.netLabel(vpn['.name']));

		return null;
	},

	freeSubnet() {
		for (let i = SUBNET_FIRST; i < 255; i++)
			if (!this.clash(subnetAt(i)))
				return subnetAt(i);

		return '';
	},

	freeName: () => set.nextIfName('wg'),

	/* is the port taken by a server other than skip? */
	portUsed(port, skip) {
		return this.servers().some((s) => s['.name'] != skip && String(s.listen_port) == String(port));
	},

	/* the first port from PORT up that no server uses */
	freePort(skip) {
		let p = PORT;

		while (p < 65535 && this.portUsed(p, skip)) p++;

		return String(p);
	},

	/* a server's listen port: one port, not taken by another server */
	vPort(v, skip) {
		return set.vPort(v, true) || (String(v).indexOf('-') >= 0 ? _('Enter one port.') : null) ||
			(this.portUsed(v, skip) ? _('Another VPN server uses this port.') : null);
	},

	/* the server's WAN rule, found by its name */
	rule: (n) => uci.sections('firewall', 'rule').filter((r) => r.name == RULE(n))[0],

	/*
	 * Stage a new server (async: it asks the router for a key pair): the
	 * interface with its key, port and address, its membership of a
	 * firewall zone (clients are treated like it; default lan, so they
	 * reach the LAN and, through lan->wan, the Internet) and the rule that
	 * opens its UDP port from the WAN. Returns the interface name.
	 */
	async createServer(o) {
		const k = await this.keys();
		const z = uci.sections('firewall', 'zone').filter((x) => x.name == (o.zone || 'lan'))[0];
		const sid = uci.add('network', 'interface', o.name);

		uci.set('network', sid, 'proto', PROTO);
		uci.set('network', sid, 'private_key', k.priv);
		uci.set('network', sid, 'listen_port', String(o.port));
		if (o.addr) uci.set('network', sid, 'addresses', [ o.addr ]);
		if (o.mtu) uci.set('network', sid, 'mtu', o.mtu);
		if (z)
			uci.set('firewall', z['.name'], 'network', L.toArray(z.network).concat(sid));

		const r = uci.add('firewall', 'rule');

		[ [ 'name', RULE(sid) ], [ 'src', 'wan' ], [ 'proto', 'udp' ], [ 'dest_port', String(o.port) ], [ 'target', 'ACCEPT' ] ]
			.forEach(([ key, val ]) => uci.set('firewall', r, key, val));

		return sid;
	},

	/*
	 * Stage a new client of server o.srv (async: it asks the router for a
	 * key pair and, by default, a preshared key; nothing is staged when
	 * either fails). o: { srv, ip, a6, id6, name, usePsk, psk }. Returns
	 * what its configuration shows, with the same preshared key as the one
	 * stored: { sid, srv, priv, address, id6, psk, name }.
	 */
	async createPeer(o) {
		const k = await this.keys();
		const psk = await this.pskFor(o, true);
		const sid = uci.add('network', peerType(o.srv));

		uci.set('network', sid, 'public_key', k.pub);
		/* kept so the configuration can be shown again, as LuCI does */
		uci.set('network', sid, 'private_key', k.priv);
		uci.set('network', sid, 'allowed_ips', [ `${o.ip}/32` ].concat(o.a6 ? [ `${o.a6}/128` ] : []));
		if (o.id6)
			uci.set('network', sid, 'cortex_v6_id', String(o.id6));
		if (psk)
			uci.set('network', sid, 'preshared_key', psk);

		return { sid, srv: o.srv, priv: k.priv, address: `${o.ip}/32`, id6: o.id6, psk, name: o.name };
	},

	/*
	 * A client's save, the part about its keys and address, so the
	 * preshared key decision is made here and tested on the host. New
	 * client (p unset): created on server v.server by createPeer (a
	 * preshared key by default, v.usePsk / v.psk). Edit: the address moves
	 * if it changed, and the preshared key field is stored as it is
	 * (pskFor: never made or dropped). pfx6: the LAN IPv6 prefix. Returns
	 * { sid, made } (made: the new client's configuration, else null).
	 */
	async savePeer(p, v, pfx6) {
		if (p) {
			const sid = p['.name'], cur = L.toArray(p.allowed_ips)[0] || '';

			if (v.addr && v.addr != cur.replace(/\/32$/, ''))
				set.put('network', sid, 'allowed_ips', [ `${v.addr}/32` ].concat(L.toArray(p.allowed_ips).filter((a) => a.indexOf(':') >= 0)));
			set.put('network', sid, 'preshared_key', await this.pskFor(v, false));

			return { sid, made: null };
		}

		const srv = this.servers().filter((s) => s['.name'] == v.server)[0];
		const ip = v.addr || this.nextIp(srv);

		if (!ip)
			throw new Error(_('The server\'s subnet has no free address.'));

		const id6 = srv?.cortex_ip6share == '1' ? this.nextV6Id(srv) : null;
		const made = await this.createPeer({ srv: v.server, ip, a6: this.v6addr(pfx6, id6), id6, name: v.name, usePsk: v.usePsk, psk: v.psk });

		return { sid: made.sid, made };
	},

	/* a server's port, and its WAN rule with it */
	setPort(name, port) {
		set.put('network', name, 'listen_port', port);
		if (this.rule(name)) set.put('firewall', this.rule(name)['.name'], 'dest_port', port);
	},

	/* stage the removal of a server: its peers, the interface, its WAN rule
	   and its zone memberships */
	removeServer(name) {
		this.peers(name).forEach((p) => uci.remove('network', p['.name']));
		uci.remove('network', name);
		if (this.rule(name)) uci.remove('firewall', this.rule(name)['.name']);
		set.zonesOf(name).forEach((z) => set.put('firewall', z['.name'], 'network', L.toArray(z.network).filter((n) => n != name)));
	},

	/* a peer's latest handshake (Unix time) as text */
	handshake: (t) => +(t || 0) ? _('%t ago').format(Math.max(0, Date.now() / 1000 - +t)) : _('Never'),

	/* addresses in the server's subnet already taken (router and peers) */
	used(srv) {
		return [ this.v4(srv) ].concat(...this.peers(srv['.name']).map((p) => L.toArray(p.allowed_ips)))
			.map((a) => data.ip2n(a.split('/')[0])).filter((n) => n != null);
	},

	/* IPv6 from the LAN's /64 (cortex-ip6share): the LAN's current global
	   prefix ("2001:db8:1:2"), from the interface dump, or '' */
	lanPrefix(ifaces) {
		const l = (ifaces || []).filter((i) => i.interface == 'lan')[0];
		const a = (l?.['ipv6-address'] || []).concat(...(l?.['ipv6-prefix-assignment'] || []).map((p) => p['local-address'] ? [ p['local-address'] ] : []))
			.filter((x) => x.mask == 64 && !data.isULA(x.address))[0];

		return a ? data.v6expand(a.address).split(':').slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':') : '';
	},

	/* the next free cortex_v6_id of a server's peers */
	nextV6Id(srv) {
		const used = this.peers(srv['.name']).map((p) => +p.cortex_v6_id).filter((n) => n > 0);

		for (let n = 1; n < 65536; n++)
			if (used.indexOf(n) < 0)
				return n;

		return null;
	},

	/* a peer's IPv6 address from the LAN prefix, <prefix>::f:0:<hex id>,
	   and the server's, <prefix>::f:0:0 ('' without a prefix or id) */
	v6addr: (pfx, id) => pfx && id ? `${pfx}::${V6_WG}:${(+id).toString(16)}` : '',
	gw6: (pfx) => pfx ? `${pfx}::${V6_WG}:0` : '',

	nextIp(srv) {
		const r = range(this.v4(srv));
		const used = this.used(srv);

		for (let n = r ? r[0] + 1 : 0; r && n < r[0] + r[1] - 1; n++)
			if (used.indexOf(n) < 0)
				return data.n2ip(n);

		return null;
	},

	/* the client's wg-quick configuration */
	conf(o) {
		return [
			'[Interface]',
			`PrivateKey = ${o.priv}`,
			`Address = ${o.address}`,
			o.dns ? `DNS = ${o.dns}` : null,
			'',
			'[Peer]',
			`PublicKey = ${o.pub}`,
			o.psk ? `PresharedKey = ${o.psk}` : null,
			`AllowedIPs = ${o.allowed || '0.0.0.0/0, ::/0'}`,
			`Endpoint = ${o.host.indexOf(':') >= 0 ? `[${o.host}]` : o.host}:${o.port}`,
			'PersistentKeepalive = 25',
			''
		].filter((l) => l != null).join('\n');
	},

	/* the configuration with Download, Copy and its QR code */
	confNode(text, file) {
		const ta = E('textarea', { 'class': 'u-mono', 'readonly': '', 'rows': 11, 'spellcheck': 'false', 'style': 'width:100%;font-size:11px' }, [ text ]);
		const qr = E('div', { 'style': 'max-width:240px;margin:12px auto 0;background:#fff;padding:8px;border-radius:4px' });
		const msg = E('span', { 'class': 'u-muted', 'role': 'status' });

		L.require('uqr').then((uqr) => {
			const svg = uqr.renderSVG(text, { pixelSize: 4, whiteColor: 'white', blackColor: 'black' });

			dom.content(qr, E('img', { 'src': `data:image/svg+xml,${encodeURIComponent(svg)}`, 'alt': _('QR code of the configuration'),
				'style': 'width:100%;height:auto;display:block' }));
		}).catch(() => qr.remove());

		return E('div', {}, [
			set.info(_('Import this into the WireGuard app on the device, or scan the QR code. It holds the client\'s private key: share it only with that device.')),
			ta,
			E('div', { 'class': 'u-slinks' }, [
				E('button', { 'type': 'button', 'class': 'u-link', 'click': () => {
					const url = URL.createObjectURL(new Blob([ text ], { type: 'text/plain' }));
					const a = E('a', { 'href': url, 'download': file });

					document.body.appendChild(a);
					a.click();
					a.remove();
					setTimeout(() => URL.revokeObjectURL(url), 1000);
				} }, [ _('Download') ]),
				E('button', { 'type': 'button', 'class': 'u-link', 'click': () => {
					const done = () => dom.content(msg, _('Copied'));

					if (navigator.clipboard && window.isSecureContext)
						return navigator.clipboard.writeText(text).then(done);

					ta.select();
					if (document.execCommand('copy')) done();
				} }, [ _('Copy') ]),
				msg
			]),
			qr
		]);
	},

	/* the table of VPN servers, for Settings > VPN and the overview. rows: servers(); k: the page's { live: interface -> netifd's answer,
	   pfx6: the LAN's IPv6 prefix }. A server listens at every address of the router */
	serverTable(k) {
		const { W, long } = set;

		return [
			[ _('Name'), (s) => set.status(s.disabled != '1' && k.live[s['.name']]?.up, data.netLabel(s['.name'])), W.m ],
			[ _('VPN Type'), () => 'WireGuard', W.m ],
			[ _('Subnet'), (s) => this.net(this.v4(s)), W.m ],
			[ _('IPv6 Subnet'), (s) => s.cortex_ip6share != '1' ? long(this.v6(s)) : long(k.pfx6 ? `${k.pfx6}::/64 (${_('LAN')})` : _('LAN /64 (no prefix now)')), W.m ],
			[ _('Address'), (s) => this.v4(s)?.split('/')[0], W.s ],
			[ _('Port'), (s) => s.listen_port, W.xs ],
			[ _('Interface'), () => _('All'), W.xs ],
			[ _('Active Clients'), (s) => String(this.peers(s['.name']).filter((p) => p.disabled != '1').length), W.s ]
		];
	}
});
