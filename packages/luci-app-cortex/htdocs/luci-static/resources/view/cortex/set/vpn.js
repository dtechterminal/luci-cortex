'use strict';
'require view';
'require cortex.dom as dom';
'require uci';
'require cortex.set as set';
'require cortex.data as data';
'require cortex.renew as renew';
'require cortex.ui as cui';
'require cortex.wg as wg';
'require cortex.tailscale as tailscale';
'require cortex.awg as awg';
'require cortex.ikev2 as ikev2';
'require cortex.ipsec as ipsec';
'require cortex.e as E';

/*
 * Settings > VPN (UniFi Network 11.1): VPN Server (WireGuard servers on
 * this router and their clients), IKEv2 (cortex/ikev2.js), VPN Client and
 * Site-to-Site (cortex/ipsec.js, and the WireGuard
 * tunnels this router dials, listed). A server is a network interface with
 * proto wireguard in the LAN zone plus a rule opening its UDP port from the
 * WAN; each client is a wireguard_<iface> peer. Edits are staged as UCI.
 * Licensed to the public under the Apache License 2.0.
 */

const full = (p) => L.toArray(p.allowed_ips).some((a) => a == '0.0.0.0/0' || a == '::/0');
const enVal = (s, on) => on ? (s && s.disabled != '1' ? (s.disabled ?? null) : null) : '1';

return view.extend({
	load() {
		return Promise.all([ set.useStyles(), uci.load([ 'network', 'firewall' ]), wg.instances(), set.ifaces() ]);
	},

	take(live, ifaces) {
		const wan = ifaces.filter((i) => i.interface == 'wan' && i.up)[0];

		this.live = live || {};
		this.pfx6 = wg.lanPrefix(ifaces);
		/* behind CGNAT or a private WAN address nobody can reach the IPv4
		   address: clients connect to the router's IPv6 */
		const v4 = wan?.['ipv4-address']?.[0]?.address || '';
		const unreachable = data.isPrivate4(v4);

		this.wanIp = unreachable && this.pfx6 ? `${this.pfx6}::1` : v4;
		this.cgnat = unreachable;
	},

	render([ , , live, ifaces ]) {
		this.take(live, ifaces);
		this.tab = [ 'ikev2', 'client', 's2s', 'tailscale', 'amnezia' ].indexOf(location.hash.slice(1)) >= 0 ? location.hash.slice(1) : ikev2.fresh() ? 'ikev2' : 'server';
		this.root = E('div', { 'class': 'u-set' });
		this.draw();
		/* the state of the tunnels on the tab that shows: each has its own feed */
		renew.page(this, { on: 'net', every: 30, feed: () => ({ tailscale: 'tailscaled', amnezia: 'awg', ikev2: 'ikev2', s2s: ipsec.all().length && 'ikev2' })[this.tab] || 'wg', uci: [ 'network', 'firewall' ],
			load: () => this.tab == 'tailscale' ? tailscale.refresh() : this.tab == 'amnezia' ? awg.renew() : this.tab == 'ikev2' ? ikev2.renew() : this.tab == 's2s' ? ipsec.renew() :
				Promise.all([ wg.instances(), set.ifaces() ]).then((r) => this.take(...r)),
			draw: this.draw, keep: () => [ 'tailscale', 'amnezia', 'ikev2', 's2s' ].indexOf(this.tab) >= 0 });

		return this.root;
	},

	draw() {
		const tabs = [ { id: 'server', label: _('VPN Server') }, { id: 'ikev2', label: _('IKEv2') }, { id: 'client', label: _('VPN Client') }, { id: 's2s', label: _('Site-to-Site VPN') },
			{ id: 'tailscale', label: _('Tailscale') }, { id: 'amnezia', label: _('AmneziaWG') } ];
		if (this.tab != 'tailscale') tailscale.stop();

		dom.content(this.root, [
			cui.cap(tabs, this.tab, (t) => { this.tab = t; history.replaceState(null, '', `#${t}`); this.draw(); this.refeed?.(); }, 'u-stabs'),
			...(this.tab == 'server' ? this.serverTab() : this.tab == 'tailscale' ? tailscale.render(this) :
				this.tab == 'amnezia' ? awg.render(this) : this.tab == 'ikev2' ? ikev2.render(this) : this.tab == 's2s' ? ipsec.render(this, this.wire()) : this.clientTab())
		]);
	},

	handshake(iface, key) {
		const p = (this.live[iface]?.peers || []).filter((x) => x.public_key == key)[0];

		return wg.handshake(p?.latest_handshake);
	},

	serverTab() {
		const servers = wg.servers();
		const peers = [].concat(...servers.map((s) => wg.peers(s['.name']).map((p) => ({ p, srv: s['.name'] }))));

		return [
			set.box(_('VPN Server'), 'monitor-check', [
				E('p', { 'class': 'u-muted' }, [ _('Accept connections from remote clients.') ]),
				set.table([
					[ _('Name'), (s) => set.status(s.disabled != '1' && !!this.live[s['.name']], data.netLabel(s['.name'])) ],
					[ _('VPN Type'), () => 'WireGuard' ],
					[ _('Subnet'), (s) => wg.net(wg.v4(s)) || '-' ],
					[ _('IPv6 Subnet'), (s) => s.cortex_ip6share == '1' ? (this.pfx6 ? `${this.pfx6}::/64 (${_('LAN')})` : _('LAN /64 (no prefix now)')) : (wg.v6(s) || '-') ],
					[ _('Port'), (s) => s.listen_port ],
					[ _('Clients'), (s) => String(wg.peers(s['.name']).length) ]
				], servers, (s) => this.editServer(s), _('No VPN servers yet.'))
			], [ [ _('Create New'), () => this.editServer(null) ] ]),
			servers.length ? set.box(_('Clients'), 'users', [
				set.table([
					[ _('Name'), (r) => set.status(r.p.disabled != '1', r.p.description || _('Unnamed')) ],
					[ _('VPN Server'), (r) => data.netLabel(r.srv) ],
					[ _('Address'), (r) => L.toArray(r.p.allowed_ips).join(', ') || '-' ],
					[ _('Preshared Key'), (r) => r.p.preshared_key ? _('On') : _('Off') ],
					[ _('Last Handshake'), (r) => this.handshake(r.srv, r.p.public_key) ]
				], peers, (r) => this.editPeer(r.srv, r.p), _('No clients yet. Add one to get its configuration.'))
			], [ [ _('Create New'), () => this.editPeer(servers[0]['.name'], null) ] ]) : ''
		];
	},

	/* VPN Client: WireGuard tunnels whose peer takes all traffic; Site-to-Site: those that route remote subnets */
	tunnels: (client) => wg.tunnels().filter((s) => wg.peers(s['.name']).some(full) == client),
	peerOf: (s) => wg.peers(s['.name'])[0] || {},
	nameOf(s) { return set.status(s.disabled != '1' && !!this.live[s['.name']], data.netLabel(s['.name'])); },
	serverOf(s) { const p = this.peerOf(s); return p.endpoint_host ? `${p.endpoint_host}:${p.endpoint_port || wg.PORT}` : '-'; },

	/* the WireGuard rows of the Site-to-Site tab (cortex/ipsec.js) */
	wire() {
		return { rows: () => this.tunnels(false), name: (s) => this.nameOf(s), server: (s) => this.serverOf(s),
			nets: (s) => L.toArray(this.peerOf(s).allowed_ips).join(', ') || '-',
			renew: () => Promise.all([ wg.instances(), set.ifaces() ]).then((r) => this.take(...r)) };
	},

	clientTab() {
		return [ set.box(_('VPN Client'), 'globe', [
			E('p', { 'class': 'u-muted' }, [ _('Route traffic through an external provider.') ]),
			set.table([
				[ _('Name'), (s) => this.nameOf(s) ],
				[ _('VPN Type'), () => 'WireGuard' ],
				[ _('Server'), (s) => this.serverOf(s) ],
				[ _('Address'), (s) => L.toArray(s.addresses).join(', ') || '-' ]
			], this.tunnels(true), (s) => location.href = L.url('admin/network/network'), _('None configured.')),
			set.info(_('This page lists these tunnels; create and edit them under Network > Interfaces with the WireGuard protocol.'))
		], [ [ _('Manage'), L.url('admin/network/network') ] ]) ];
	},

	editServer(s) {
		const name = s?.['.name'];
		const f = new set.Form();

		if (!s)
			f.input('name', _('Name'), wg.freeName(), { help: _('Also the name of the network interface.'),
				validate: set.vNewNet });
		f.check('enabled', _('Enabled'), s ? s.disabled != '1' : true);
		f.input('port', _('Port'), s?.listen_port || wg.freePort(), { help: _('UDP port opened on the WAN for this server.'),
			validate: (v) => wg.vPort(v, name) });
		f.input('addr', _('Gateway IP/Subnet'), s ? wg.v4(s) : wg.freeSubnet(), { placeholder: wg.subnetAt(wg.SUBNET_FIRST),
			help: _('The router\'s address inside the VPN; clients get addresses from this subnet.'),
			validate: (v) => set.vCidr(v) || wg.clash(v, name) });
		f.check('v6', _('IPv6'), s ? s.cortex_ip6share == '1' : true, _('Give clients IPv6 from the LAN\'s /64'), {
			help: _('Each client gets an address from the LAN\'s IPv6 prefix and reaches the IPv6 Internet; the router answers neighbour discovery for it on the LAN (NDP proxy). Works with an ISP that delegates a single /64.') });
		f.input('dns', _('DNS Server'), s?.cortex_dns || '', { placeholder: _('The router'),
			help: _('Given to clients in their configuration.'),
			validate: (v) => data.splitList(v).every(data.isIp) ? null : _('Enter IP addresses.') });
		f.input('endpoint', _('Public Address'), s?.cortex_endpoint || '', { placeholder: this.wanIp || 'vpn.example.com',
			help: this.cgnat ? _('The WAN\'s IPv4 address is behind the ISP\'s NAT (CGNAT) and cannot be reached from the Internet, so clients connect over IPv6 to the router\'s address. That address changes if the ISP changes the prefix: a Dynamic DNS name is better.')
				: _('The address or host name clients connect to. Empty: the current WAN address.'),
			validate: (v) => !v || /^[A-Za-z0-9.:-]+$/.test(v) ? null : _('Enter an address or host name.') });

		const done = (close) => () => { close(); this.draw(); };

		cui.drawer(s ? name : _('Create New VPN Server'), (close) => set.editor({
			title: s ? name : _('Create New VPN Server'),
			creating: !s,
			applyLabel: s ? null : _('Create'),
			form: f,
			back: done(close),
			saved: done(close),
			save: async (v) => {
				/* clients reach the LAN and, through lan->wan, the Internet */
				const sid = s ? name : await wg.createServer({ name: v.name, port: v.port, addr: v.addr, zone: 'lan' });

				wg.setPort(sid, v.port);
				if (v.addr != wg.v4(s))
					set.put('network', sid, 'addresses', [ v.addr ].concat(L.toArray(s?.addresses).filter((a) => a.indexOf(':') >= 0)));
				set.put('network', sid, 'cortex_ip6share', v.v6 ? '1' : null);
				/* clients created before IPv6 was on get their id now; addresses follow on Apply */
				if (v.v6)
					wg.peers(sid).filter((p) => !p.cortex_v6_id).forEach((p) => {
						const id = wg.nextV6Id(uci.get('network', sid) || { '.name': sid });

						if (id) set.put('network', p['.name'], 'cortex_v6_id', String(id));
					});
				set.put('network', sid, 'cortex_dns', v.dns);
				set.put('network', sid, 'cortex_endpoint', v.endpoint);
				set.put('network', sid, 'disabled', enVal(s, v.enabled));
			},
			remove: s ? () => wg.removeServer(name) : null,
			removeLabel: _('Remove VPN Server'),
			removeText: _('Remove this VPN server and all of its clients?')
		}));
	},

	editPeer(srvName, p) {
		const f = new set.Form();
		const servers = wg.servers();
		const srvOf = (n) => servers.filter((s) => s['.name'] == n)[0];
		const inNet = (ip, n) => { const r = wg.range(wg.v4(srvOf(n))), x = data.ip2n(ip); return r && x > r[0] && x < r[0] + r[1] - 1; };
		const cur = L.toArray(p?.allowed_ips)[0] || '';

		f.input('name', _('Name'), p?.description || '', { validate: (v) => v ? null : _('Enter a name.') });
		if (!p)
			f.select('server', _('VPN Server'), srvName, servers.map((s) => [ s['.name'], data.netLabel(s['.name']) ]));
		f.check('enabled', _('Enabled'), p ? p.disabled != '1' : true);
		f.input('addr', _('Address'), cur.replace(/\/32$/, ''), { placeholder: _('Automatic'),
			help: _('The client\'s address in the VPN subnet.'),
			validate: (v, all) => {
				const n = p ? srvName : all.server;

				if (!v || (p && v == cur.replace(/\/32$/, ''))) return null;
				if (!data.IP4.test(v) || !inNet(v, n)) return _('Enter a free address in the server\'s subnet.');

				return wg.used(srvOf(n)).indexOf(data.ip2n(v)) >= 0 ? _('This address is already in use.') : null;
			} });
		/* new clients get a preshared key by default, made when they are
		   created (wg.pskFor); an edit never makes or drops one by itself */
		const usePsk = (v) => !!p || v.usePsk;
		if (!p)
			f.check('usePsk', _('Preshared Key'), true, _('Use a preshared key'), {
				help: _('On by default. A second, symmetric key mixed into the handshake: it protects the tunnel against traffic recorded now and decrypted later by a quantum computer. The router makes it when you create the client. Turn it off only for a device that cannot use one: its traffic then has no such protection.') });
		const psk = f.input('psk', p ? _('Preshared Key') : '', p?.preshared_key || '', { password: true,
			placeholder: p ? '' : _('Made when the client is created'),
			help: p ? (p.preshared_key ? _('A second, symmetric key mixed into the handshake: it protects the tunnel against traffic recorded now and decrypted later. Changing or clearing it cuts the device off until it imports its configuration again.')
				: p.private_key ? _('Off for this client, so its tunnel has no protection against traffic recorded now and decrypted later. To add one: Generate Preshared Key, apply, then import the configuration again on the device.')
				: _('Off for this client, so its tunnel has no protection against traffic recorded now and decrypted later. The router has no configuration to show for this client: to add one, Generate Preshared Key, show it with the eye button and type it into the tunnel settings on the device, then apply.')) : null,
			show: usePsk,
			validate: (v) => !v || wg.KEY.test(v) ? null : _('Enter a WireGuard key (44 characters).') });
		if (!p)
			psk.ctl.querySelector('input')?.setAttribute('aria-label', _('Preshared Key'));
		const gen = E('button', { 'type': 'button', 'class': 'btn', 'click': () => {
			gen.disabled = true;
			wg.psk().then((k) => { psk.set(k); f.changed(); }, (e) => dom.content(psk.err, e.message))
				.finally(() => gen.disabled = false);
		} }, [ _('Generate Preshared Key') ]);
		f.text('', gen, { show: usePsk });
		if (p?.private_key)
			f.text('', E('button', { 'type': 'button', 'class': 'u-link', 'click': () => this.showConf(srvName, {
				priv: p.private_key, address: cur, id6: p.cortex_v6_id, psk: p.preshared_key, name: p.description }) }, [ _('Show Configuration') ]));

		let made = null;
		const title = p ? (p.description || _('Client')) : _('Create New Client');

		cui.drawer(title, (close) => set.editor({
			title, form: f, creating: !p,
			applyLabel: p ? null : _('Create'),
			back: () => { close(); this.draw(); },
			saved: () => { this.draw(); made ? this.showConf(made.srv, made) : close(); },
			save: async (v) => {
				/* keys, address and preshared key (wg.savePeer): the
				   configuration shown next has the same key as UCI */
				const r = await wg.savePeer(p, v, this.pfx6);
				const sid = r.sid;

				made = r.made;

				set.put('network', sid, 'description', v.name);
				set.put('network', sid, 'disabled', enVal(p, v.enabled));
			},
			remove: p ? () => uci.remove('network', p['.name']) : null,
			removeLabel: _('Remove Client')
		}));
	},

	/* the client's configuration, in the drawer */
	async showConf(srvName, c) {
		const s = uci.get('network', srvName) || {};
		const pub = await wg.pub(s.private_key || '');
		const host = s.cortex_endpoint || this.wanIp;
		const gw = wg.v4(s).split('/')[0];
		const a6 = s.cortex_ip6share == '1' ? wg.v6addr(this.pfx6, c.id6) : '';
		const gw6 = a6 ? wg.gw6(this.pfx6) : '';
		const node = !pub ? set.info(_('The server\'s public key is not available yet. Apply the changes and open this client again.')) :
			!host ? set.info(_('Enter the server\'s Public Address first: the WAN has no address now.')) :
			wg.confNode(wg.conf({ priv: c.priv, address: [ c.address ].concat(a6 ? [ `${a6}/128` ] : []).join(', '),
				dns: s.cortex_dns || [ gw ].concat(gw6 ? [ gw6 ] : []).join(', '), pub, psk: c.psk, host, port: s.listen_port }),
				`${(c.name || 'client').replace(/[^\w.-]+/g, '_').slice(0, 32)}.conf`);

		cui.drawer(_('Configuration of %s').format(c.name || _('Client')), () => node);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
