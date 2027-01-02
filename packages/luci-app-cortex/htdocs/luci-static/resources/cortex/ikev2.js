'use strict';
'require baseclass';
'require cortex.dom as dom';
'require rpc';
'require uci';
'require cortex.set as set';
'require cortex.modal as ui';
'require cortex.ui as cui';
'require cortex.data as data';
'require cortex.net as net';
'require cortex.wg as wg';
'require cortex.e as E';

/*
 * Settings > VPN > IKEv2: the VPN that iPhone, iPad, Mac, Windows and
 * Android have built in. The server is an interface with proto ikev2 in the
 * LAN zone, its devices are sections of type ikev2_<interface>; both are
 * staged as UCI. The keys are made on the router (rpcd cortex.ikev2): a
 * device's own key is in its profile, which can be downloaded once.
 * Licensed to the public under the Apache License 2.0.
 */

const callStatus = rpc.declare({ object: 'cortex.ikev2', method: 'status' });
const callMake = rpc.declare({ object: 'cortex.ikev2', method: 'make', params: [ 'sid', 'type' ] });
const callTake = rpc.declare({ object: 'cortex.ikev2', method: 'take', params: [ 'sid' ] });

/* the protocol, which is also the name of the one server there is, and its
   rules in the firewall. cortex-ikev2's module has the same names (its tests compare) */
const PROTO = 'ikev2', IFACE = 'ikev2';
/* the site-to-site tunnels (cortex/ipsec.js): the same daemon, and the same two rules. Also the start of their names */
const SITE = 'ipsec';
const DEVICE = `${PROTO}_${IFACE}`;
const RULES = [ [ 'Allow-IKEv2', 'udp' ], [ 'Allow-IKEv2-ESP', 'esp' ] ];

/* sessionStorage: a new device whose profile is to be made once the page is back
   after Apply */
const NEW = 'cortex.ikev2.new';
const fresh = (sid) => {
	try {
		if (sid === undefined) return sessionStorage.getItem(NEW);
		if (sid) sessionStorage.setItem(NEW, sid); else sessionStorage.removeItem(NEW);
	} catch (e) {}
	return null;
};

const server = () => { const s = uci.get('network', IFACE); return s?.proto == PROTO ? s : null; };
const devices = () => uci.sections('network', DEVICE);
const addr = (s) => L.toArray(s?.addresses).filter((a) => a.indexOf(':') < 0)[0] || '';
const rule = (name) => uci.sections('firewall', 'rule').filter((r) => r.name == name)[0];

const TYPE = { apple: _('iPhone, iPad or Mac'), windows: _('Windows'), android: _('Android'), other: _('Another device') };

const HOW = {
	apple: () => [
		_('Get the file onto the device: open this page on it, or send the file with AirDrop.'),
		_('Open the file. On an iPhone or iPad, then go to Settings > Profile Downloaded and choose Install. On a Mac: System Settings > General > Device Management.'),
		_('The device says the profile is not signed: it comes from this router and not from a company.'),
		_('Turn the VPN on in Settings > VPN.')
	],
	windows: () => [
		_('Right-click the file and choose Run with PowerShell. Windows asks for permission: the certificates and the VPN are for the whole computer.'),
		_('Connect with the network symbol next to the clock, under VPN.'),
		_('Delete the file: it holds the key of this computer.')
	],
	android: (p) => [
		_('Open the file on the phone and enter the password below. Choose VPN and apps as the use, and keep the name.'),
		_('Go to Settings > Network and Internet > VPN and add one with the type IKEv2/IPSec RSA.'),
		_('Server address: %s. IPSec identifier: %s.').format(p.server, p.id),
		_('User certificate and CA certificate: the one you have just installed. Server certificate: received from server.')
	],
	other: (p) => [
		_('The file is a PKCS#12 container with the key of the device, its certificate and the certificate of this router. It opens with the password below.'),
		_('Server: %s. Identity of the server: %s. Identity of the device: %s.').format(p.server, p.router, p.id),
		_('Sign in with the certificate (RSA). Use AES-256 with SHA-256 for the connection and AES-128 with SHA-256 for the data, and ask for an address from the server.')
	]
};

function save(p, name) {
	const raw = Uint8Array.from(atob(p.data), (c) => c.charCodeAt(0));
	const url = URL.createObjectURL(new Blob([ raw ], { type: p.mime }));
	const a = E('a', { 'href': url, 'download': `${(name || 'vpn').replace(/[^\w.-]+/g, '_').slice(0, 32)}.${p.ext}` });

	document.body.appendChild(a);
	a.click();
	a.remove();
	setTimeout(() => URL.revokeObjectURL(url), 60000);
}

return baseclass.extend({
	PROTO, IFACE, DEVICE, RULES, SITE, fresh, status: () => callStatus(),

	render(host) {
		this.host = host;
		this.root = E('div', { 'data-own': '' }, [ E('div', { 'class': 'u-sempty' }, [ _('Loading…') ]) ]);
		L.resolveDefault(callStatus(), {}).then((s) => { this.st = s || {}; this.draw(); this.next(); });
		return [ this.root ];
	},

	/* a device was added and applied: now its profile */
	next() {
		const sid = fresh(), d = devices().filter((x) => x['.name'] == sid)[0];

		if (!sid || (d && !this.st?.devices?.[sid])) return;
		fresh(null);
		if (d) this.profile(sid, d.type, d.description);
	},

	/* what the server is doing, in words */
	state(s) {
		const st = this.st || {};

		return s.disabled == '1' ? _('Off') : st.running ? _('On') : st.error ? _('Not running') : st.ready ? _('Starting…') : _('Making the keys of the router…');
	},

	draw() {
		const st = this.st || {}, live = st.devices || {}, s = server(), rows = devices();
		const at = (d) => live[d['.name']] || {};

		dom.content(this.root, [
			set.box(_('IKEv2'), 'shield', [
				E('p', { 'class': 'u-muted' }, [ _('Reach your home network from a phone or computer with the VPN that iPhone, iPad, Mac, Windows and Android have built in. No app is needed.') ]),
				!st.installed ? set.info(_('IKEv2 is not in this firmware. It comes with a newer one.')) : '',
				s && st.error ? set.info(_('The VPN reports: %s').format(st.error)) : '',
				st.installed && !s?.cortex_endpoint ? this.reach(s) : '',
				!s && !st.installed ? '' : set.table([
					[ _('Status'), (x) => set.status(x.disabled != '1' && !!st.running, this.state(x)) ],
					[ _('Subnet'), (x) => wg.net(addr(x)) || '-' ],
					[ _('Public Address'), (x) => x.cortex_endpoint || st.server || '-' ],
					[ _('Traffic'), (x) => x.cortex_all == '0' ? _('Home network only') : _('Everything') ],
					[ _('Connected'), () => `${rows.filter((d) => at(d).since != null).length} / ${rows.length}` ]
				], s ? [ s ] : [], () => this.edit(), _('The IKEv2 VPN is not set up. Nothing of it runs.'))
			], st.installed && !s ? [ [ _('Set Up'), () => this.edit() ] ] : null),
			s ? set.box(_('Devices'), 'users', [
				set.table([
					[ _('Name'), (d) => set.status(at(d).since != null, d.description || _('Unnamed')) ],
					[ _('Type'), (d) => TYPE[d.type] || TYPE.other ],
					[ _('Address'), (d) => d.address || '-' ],
					[ _('Connected'), (d) => at(d).since != null ? _('for %t').format(at(d).since) : d.disabled == '1' ? _('Disabled') : at(d).profile ? _('No') : _('No profile yet') ],
					[ _('From'), (d) => at(d).from || '-' ],
					[ _('Traffic'), (d) => at(d).since != null ? `↓ ${data.fmtBytes(at(d).tx)} ↑ ${data.fmtBytes(at(d).rx)}` : '-' ]
				], rows, (d) => this.device(d), _('No devices yet. Add one to get its profile.'))
			], st.installed && rows.length < (st.max || 0) ? [ [ _('Add Device'), () => this.device(null) ] ] : null) : ''
		]);
	},

	/* can anybody reach this router from outside? Said before somebody sets it all up */
	reach(s) {
		const st = this.st || {};

		return !st.server ? set.info(_('Devices cannot reach this router from outside: your provider shares one public address among its customers (CGNAT), or the router is behind another one. Use Tailscale instead, or a WireGuard tunnel to a server of yours.')) :
			st.shared ? set.info(_('Your provider shares one public IPv4 address among its customers (CGNAT). Only devices that have IPv6 where they are can connect. Tailscale works from everywhere.')) :
			!s ? '' : set.info(_('Your public address can change. Give a name from Settings > Internet > Dynamic DNS as the Public Address, or the profiles stop working when it does.'));
	},

	edit() {
		const s = server(), st = this.st || {};
		const f = new set.Form();

		f.check('enabled', _('Enabled'), s ? s.disabled != '1' : true);
		f.input('addr', _('Gateway IP/Subnet'), s ? addr(s) : wg.freeSubnet(), { placeholder: wg.subnetAt(wg.SUBNET_FIRST),
			help: _('The router\'s address inside the VPN. Each device gets an address of its own from this subnet.'),
			validate: (v) => set.vCidr(v) || wg.clash(v, IFACE) || (s && devices().some((d) => !this.inside(d.address, v)) ? _('The devices have addresses outside this subnet. Remove them first.') : null) });
		f.input('endpoint', _('Public Address'), s?.cortex_endpoint || '', { placeholder: st.server || 'vpn.example.com',
			help: _('The name or address that devices connect to. It is part of every profile: with a Dynamic DNS name they keep working when your address changes.'),
			validate: (v) => !v || data.isIp(v) || /^[A-Za-z0-9.-]+$/.test(v) ? null : _('Enter an address or host name, without a port.') });
		f.check('all', _('Route All Traffic'), s ? s.cortex_all != '0' : true, _('Send all Internet traffic of the devices through home'), {
			help: _('Off: only traffic for your home network goes through the VPN. Devices read this from their profile: make new ones after a change.') });
		f.check('v6', _('IPv6'), s ? s.cortex_ip6share == '1' : true, _('Give devices IPv6 from the LAN\'s /64'), {
			show: (v) => v.all,
			help: _('Each device gets an address from the LAN\'s IPv6 prefix. Without it, a device uses only IPv4 while it is connected.') });
		f.input('dns', _('DNS Server'), s?.cortex_dns || '', { placeholder: _('The router'),
			validate: (v) => data.splitList(v).every(data.isIp) ? null : _('Enter IP addresses.') });

		const title = s ? _('IKEv2 VPN') : _('Set Up the IKEv2 VPN');
		const done = (close) => () => { close(); this.refresh(); };

		cui.drawer(title, (close) => set.editor({
			title, form: f, creating: !s,
			note: s || st.server ? null : _('Devices cannot reach this router from outside (CGNAT). Go on only if you have a name or address that leads here, such as a forwarded port.'),
			applyLabel: s ? null : _('Create'),
			back: done(close),
			saved: done(close),
			save: async (v) => {
				if (!s) this.create();
				set.put('network', IFACE, 'addresses', [ v.addr ]);
				set.put('network', IFACE, 'cortex_endpoint', v.endpoint);
				set.put('network', IFACE, 'cortex_all', v.all ? null : '0');
				set.put('network', IFACE, 'cortex_ip6share', v.all && v.v6 ? '1' : null);
				set.put('network', IFACE, 'cortex_dns', v.dns);
				set.put('network', IFACE, 'disabled', v.enabled ? null : '1');
				this.ports();
			},
			remove: s ? () => this.drop() : null,
			removeLabel: _('Remove VPN Server'),
			removeText: _('Remove the IKEv2 VPN and all of its devices?')
		}));
	},

	/* the interface, in the LAN's zone as WireGuard's servers */
	create() {
		const z = uci.sections('firewall', 'zone').filter((x) => x.name == 'lan')[0];

		uci.add('network', 'interface', IFACE);
		uci.set('network', IFACE, 'proto', PROTO);
		if (z) uci.set('firewall', z['.name'], 'network', L.toArray(z.network).concat(IFACE));
		this.ports();
	},

	/* the two rules, key exchange (UDP) and data without NAT in between (ESP):
	   there while the VPN of devices or a tunnel between sites is set up, and
	   open while one of them is on */
	ports(ports) {
		const users = uci.sections('network', 'interface').filter((s) => s.proto == PROTO || s.proto == SITE);

		for (const [ name, proto ] of RULES) {
			let r = rule(name)?.['.name'];

			if (!users.length) {
				if (r) uci.remove('firewall', r);
				continue;
			}
			if (!r) {
				r = uci.add('firewall', 'rule');
				[ [ 'name', name ], [ 'src', 'wan' ], [ 'proto', proto ], [ 'target', 'ACCEPT' ] ].forEach(([ k, v ]) => uci.set('firewall', r, k, v));
				if (proto == 'udp') uci.set('firewall', r, 'dest_port', (ports || this.st?.ports || []).join(' '));
			}
			set.put('firewall', r, 'enabled', users.some((s) => s.disabled != '1') ? null : '0');
		}
	},

	drop() {
		devices().forEach((d) => uci.remove('network', d['.name']));
		uci.remove('network', IFACE);
		this.ports();
		set.zonesOf(IFACE).forEach((z) => set.put('firewall', z['.name'], 'network', L.toArray(z.network).filter((n) => n != IFACE)));
	},

	inside(ip, cidr) {
		const r = wg.range(cidr), n = data.ip2n(ip);

		return !!r && n != null && n > r[0] && n < r[0] + r[1] - 1;
	},

	/* the next free address of the server's subnet */
	nextIp() {
		const r = wg.range(addr(server())), used = [ addr(server()).split('/')[0], ...devices().map((d) => d.address) ].map(data.ip2n);

		for (let n = r ? r[0] + 1 : 0; r && n < r[0] + r[1] - 1; n++)
			if (used.indexOf(n) < 0) return data.n2ip(n);

		return null;
	},

	nextV6Id() {
		const used = devices().map((d) => +d.cortex_v6_id);
		let n = 1;

		while (used.indexOf(n) >= 0) n++;
		return String(n);
	},

	/* a section name that the router's side takes: it is in the file names of
	   the device's certificate and in its identity. Never one used before: a
	   device that was removed stays out */
	freeSid(name) {
		const word = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 12) || 'device';
		const end = Array.from(crypto.getRandomValues(new Uint8Array(2)), (b) => b.toString(16).padStart(2, '0')).join('');

		return uci.get('network', `${PROTO}_${word}_${end}`) ? this.freeSid(name) : `${PROTO}_${word}_${end}`;
	},

	device(d) {
		const f = new set.Form(), live = d ? this.st?.devices?.[d['.name']] || {} : {};
		const title = d ? (d.description || _('Device')) : _('Add Device');
		let made = null;

		f.input('name', _('Name'), d?.description || '', { placeholder: _('My phone'), validate: (v) => v ? null : _('Enter a name.') });
		f.select('type', _('Type'), d?.type || 'apple', (this.st?.types || Object.keys(TYPE)).map((t) => [ t, TYPE[t] || t ]), {
			help: _('Each device needs a profile of its own. Two devices with the same one would push each other out.') });
		f.check('enabled', _('Enabled'), d ? d.disabled != '1' : true);
		if (d) {
			f.text(_('Address'), d.address || '-');
			if (live.since != null)
				f.text(_('Connected'), _('for %t from %s').format(live.since, live.from));
			f.text(_('Profile'), E('button', { 'type': 'button', 'class': 'btn', 'click': () => {
				/* what is typed here counts after Apply, and a profile goes by what counts */
				if (f.dirty()) ui.addNotification(null, E('p', {}, [ _('Apply your changes first.') ]), 'info');
				else this.profile(d['.name'], d.type, d.description);
			} }, [ live.profile ? _('Make a New Profile') : _('Make the Profile') ]), {
				help: live.profile ? _('The router does not keep the key of a device, so a profile cannot be shown again. A new one ends the one the device has now.') : null });
		}

		cui.drawer(title, (close) => set.editor({
			title, form: f, creating: !d,
			applyLabel: d ? null : _('Add'),
			back: () => { close(); this.refresh(); },
			saved: () => { if (made) fresh(made); close(); this.refresh(); },
			save: async (v) => {
				let sid = d?.['.name'];

				if (!d) {
					const ip = this.nextIp();

					if (!ip) throw new Error(_('The server\'s subnet has no free address.'));
					sid = uci.add('network', DEVICE, this.freeSid(v.name));
					uci.set('network', sid, 'address', ip);
					uci.set('network', sid, 'cortex_v6_id', this.nextV6Id());
					made = sid;
				}
				set.put('network', sid, 'description', v.name);
				set.put('network', sid, 'type', v.type);
				set.put('network', sid, 'disabled', v.enabled ? null : '1');
			},
			remove: d ? () => uci.remove('network', d['.name']) : null,
			removeLabel: _('Remove Device'),
			removeText: _('Remove this device? Its profile stops working, also if you add the device again.')
		}));
	},

	/* have a profile made and offer it: once, as the router forgets it then */
	profile(sid, type, name) {
		const box = E('div', { 'data-own': '' }, [ E('div', { 'class': 'u-sempty', 'role': 'status' }, [ _('The router is making a key for this device. This can take a minute.') ]) ]);
		const say = (text) => dom.content(box, [ set.info(text), E('div', { 'class': 'u-slinks' }, [
			E('button', { 'type': 'button', 'class': 'u-link', 'click': () => this.profile(sid, type, name) }, [ _('Try Again') ]) ]) ]);
		const poll = () => callStatus().then((s) => {
			const at = s?.devices?.[sid];

			if (!box.isConnected) return null;
			this.st = s || this.st;
			if (at?.making) return net.next('ikev2', 2000).then(poll);
			if (!at?.made) return say(s?.error || _('The router could not make the profile.'));

			return callTake(sid).then((r) => r?.profile ? dom.content(box, this.offer(r.profile, name)) : say(_('The router could not make the profile.')));
		});

		cui.drawer(_('Profile of %s').format(name || _('Device')), () => box);

		return callMake(sid, type).then((r) => r?.ok ? poll() : say(r?.error || _('The router could not make the profile.')))
			.catch((e) => { console.warn(e); say(_('The router did not answer. Try again.')); });
	},

	offer(p, name) {
		return [
			set.info(_('This file holds the key of this device: install it on this device only. The router does not keep the key, so download the file now.')),
			E('p', {}, [ E('button', { 'type': 'button', 'class': 'btn cbi-button-positive important', 'click': () => save(p, name) }, [ _('Download Profile') ]) ]),
			E('ol', { 'class': 'u-steps-list' }, (HOW[p.type] || HOW.other)(p).map((t) => E('li', {}, [ t ]))),
			p.password ? E('p', {}, [ _('Password of the file:'), ' ', E('code', {}, [ p.password ]) ]) : ''
		];
	},

	/* the devices' state, for the tab that shows it (view set/vpn) */
	renew() {
		return callStatus().then((s) => { this.st = s || {}; if (this.root?.isConnected) this.draw(); });
	},

	refresh() {
		return Promise.all([ uci.load([ 'network', 'firewall' ]), L.resolveDefault(callStatus(), {}) ]).then(([ , s ]) => { this.st = s || {}; this.draw(); });
	}
});
