'use strict';
'require baseclass';
'require cortex.dom as dom';
'require rpc';
'require uci';
'require cortex.set as set';
'require cortex.ui as cui';
'require cortex.data as data';
'require cortex.wg as wg';
'require cortex.ikev2 as ikev2';
'require cortex.e as E';

/*
 * Settings > VPN > Site-to-Site VPN: tunnels between this router and another
 * gateway with IPsec (IKEv2). A tunnel is an interface with proto ipsec, with
 * a firewall zone of its own; both are staged as UCI. The pre-shared key goes
 * to the router by itself (cortex.ikev2 key) and cannot be read again: UCI only
 * has the name of its file. Choices, defaults and limits, and what is wrong
 * with a tunnel, come from the router (cortex.ikev2 status; module cortex.ipsec).
 * Licensed to the public under the Apache License 2.0.
 */

const callKey = rpc.declare({ object: 'cortex.ikev2', method: 'key', params: [ 'tag', 'key' ] });

const PROTO = ikev2.SITE;
const all = () => uci.sections('network', 'interface').filter((s) => s.proto == PROTO);
const title = (s) => s.cortex_name || data.netLabel(s['.name']);
const random = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)));

/* what a person can do about it; the words are cortex.ipsec's problem() and why() */
const PROBLEM = {
	nets: _('A network of one of the sides is missing or cannot be used.'),
	overlap_self: _('Both sides use the same addresses, so nothing can tell them apart. One side needs another subnet.'),
	overlap_own: _('This router has a network with the same addresses as the other side. One side needs another subnet.'),
	overlap_other: _('Another tunnel already leads to the same network.'),
	remote: _('The remote address is not an address or host name.'),
	remote_inside: _('The remote address lies inside the remote networks. List only the networks behind it.'),
	both_shared: _('This router is behind its provider\'s shared address (CGNAT), so the other side cannot start the connection. Enter the address of the other side. If it is behind CGNAT too, this tunnel cannot work: use Tailscale.'),
	remote_id: _('The remote ID is missing or has characters that cannot be used.'),
	local_id: _('This router is behind its provider\'s shared address (CGNAT) and needs a local ID, so that the other side knows who it is.'),
	same_id: _('Another tunnel has the same remote ID. Each needs its own.'),
	key: _('The pre-shared key is missing. Enter it again.')
};
const WHY = {
	name: _('The name of the other side has no address at the moment.'),
	key: _('The pre-shared keys are not the same on both sides.'),
	id: _('The other side goes by another ID. Compare the local and remote ID on both sides: here and there they are the other way round.'),
	nets: _('The networks do not match. Each side must list the same networks, local here is remote there.'),
	ike: _('Both sides have no common encryption for the connection (IKE). Set %s, %s and DH group %s on the other side. SHA-1, which some gateways have as their default, is not safe and not offered.'),
	esp: _('Both sides have no common encryption for the data (ESP). Set %s, %s and DH group %s on the other side. SHA-1, which some gateways have as their default, is not safe and not offered.'),
	quiet: _('The other side has stopped answering. When it is back, the tunnel goes on by itself.'),
	silent: _('The other side does not answer. Check its address, and that it lets UDP ports %s in.')
};

return baseclass.extend({
	PROTO, all, title, PROBLEM, WHY,

	/* wire: the WireGuard tunnels that are listed beside (view set/vpn): { rows, renew() } */
	render(host, wire) {
		this.host = host;
		this.wire = wire;
		this.root = E('div', { 'data-own': '' }, [ E('div', { 'class': 'u-sempty' }, [ _('Loading…') ]) ]);
		L.resolveDefault(ikev2.status(), {}).then((s) => { this.st = s || {}; this.draw(); });
		return [ this.root ];
	},

	live(s) { return this.st?.sites?.[s['.name']] || {}; },

	/* in a few words, for the list; say() has the sentence */
	state(s) {
		const l = this.live(s);

		return s.disabled == '1' ? _('Off') : l.quiet ? _('Not answering') : l.since != null ? _('for %t').format(l.since) : l.problem ? _('Not set up completely') : !this.st?.running ? _('Starting…') :
			l.why ? _('Not connected') : this.starts(s) ? _('Connecting…') : _('Waiting for the other side');
	},

	starts: (s) => !!s.cortex_remote && s.cortex_start != '0',

	say(s) {
		const l = this.live(s), c = this.st?.ipsec;

		if (s.disabled == '1') return null;
		if (l.since != null) return l.quiet ? WHY.quiet : null;
		if (l.problem) return PROBLEM[l.problem];
		/* what this router likes best, for the page of the other side */
		const best = (list, k) => (c[list].filter((x) => x[0] == c.defaults[`${l.why}_${k}`])[0] || [])[1];
		const args = l.why == 'ike' || l.why == 'esp' ? [ best('enc', 'enc'), best('hash', 'hash'), best('dh', 'dh') ] : [ (this.st?.ports || []).join(', ') ];

		return WHY[l.why]?.format(...args) ?? null;
	},

	draw() {
		const st = this.st || {}, rows = all(), more = this.wire.rows();
		const ours = (s) => s.proto == PROTO;
		const both = (a, b) => (s) => ours(s) ? a(s) : b(s);
		const w = this.wire, nets = (v) => L.toArray(v).join(', ') || '-';

		dom.content(this.root, [ set.box(_('Site-to-Site VPN'), 'waypoints', [
			E('p', { 'class': 'u-muted' }, [ _('Connect your home network with the network behind another router or gateway.') ]),
			!st.installed ? set.info(_('IPsec is not in this firmware. It comes with a newer one.')) : '',
			rows.length && st.error ? set.info(_('The VPN reports: %s').format(st.error)) : '',
			...rows.map((s) => [ s, this.say(s) ]).filter((x) => x[1]).map(([ s, t ]) => set.info(_('%s: %s').format(title(s), t))),
			set.table([
				[ _('Name'), both((s) => set.status(this.live(s).since != null && !this.live(s).quiet, title(s)), w.name) ],
				[ _('VPN Type'), both(() => 'IPsec (IKEv2)', () => 'WireGuard') ],
				[ _('Remote Address'), both((s) => this.live(s).from || s.cortex_remote || _('Any'), w.server) ],
				[ _('Remote Networks'), both((s) => nets(s.remote_nets), w.nets) ],
				[ _('Connected'), both((s) => this.state(s), () => '-') ],
				[ _('Traffic'), both((s) => this.live(s).since != null ? `↓ ${data.fmtBytes(this.live(s).rx)} ↑ ${data.fmtBytes(this.live(s).tx)}` : '-', () => '-') ]
			], [ ...rows, ...more ], (s) => ours(s) ? this.edit(s) : (location.href = L.url('admin/network/network')), _('None configured.')),
			set.info(_('This page also lists WireGuard tunnels; create and edit them under Network > Interfaces with the WireGuard protocol.'))
		], [ st.installed && rows.length < (st.ipsec?.max || 0) ? [ _('Create New'), () => this.edit(null) ] : null, [ _('Manage'), L.url('admin/network/network') ] ]) ]);
	},

	/* the networks that this router has: [[subnet, label, zone]] */
	own() {
		const zone = (n) => set.zoneOf(n)?.name || 'lan';
		const list = set.lans().filter((s) => s.proto == 'static').map((s) => [ wg.net(set.subnet(s)), s['.name'] ])
			.concat([ ...wg.servers(), ...uci.sections('network', 'interface').filter((s) => s.proto == ikev2.PROTO) ].map((s) => [ wg.net(wg.v4(s)), s['.name'] ]));

		return list.filter((x) => x[0]).map(([ net, n ]) => [ net, `${data.netLabel(n)} (${net})`, zone(n) ]);
	},

	/* a network as text: "192.168.20.0/24", "2001:db8:20::/48" or one address */
	vNets(list) {
		for (const n of list) {
			const [ a, b, more ] = n.split('/'), v4 = data.IP4.test(a);

			if (more != null || !data.isIp(a) || (b != null && (!/^\d{1,3}$/.test(b) || +b > (v4 ? 32 : 128) || +b < 8)))
				return _('Enter networks like 192.168.20.0/24, separated by commas.');
		}
		return null;
	},

	overlap(a, b) {
		const r = (n) => wg.range(n.indexOf('/') < 0 ? `${n}/32` : n);

		return !!wg.overlap(r(a), r(b));
	},

	vRemote(list, local, skip) {
		const hit = (nets) => nets.filter((n) => list.some((r) => this.overlap(r, n)))[0];
		const own = this.own().filter(([ net ]) => hit([ net ]))[0];
		const other = all().filter((s) => s['.name'] != skip && hit(L.toArray(s.remote_nets)))[0];

		return !list.length ? _('Enter at least one network of the other side.') : this.vNets(list) ||
			(own ? _('This router has the same addresses in %s. Both sides need different subnets: change one of them first.').format(own[1]) :
			hit(local) ? _('Both sides have %s. They need different subnets.').format(hit(local)) :
			other ? _('The tunnel %s already leads there.').format(title(other)) : null);
	},

	/* letters and digits only: every maker's page takes them */
	newKey() {
		const set62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
		let k = '';

		while (k.length < 40)
			k += random(64).filter((n) => n < 248).map((n) => set62[n % 62]).join('');
		return k.slice(0, 40);
	},

	edit(s) {
		const st = this.st || {}, c = st.ipsec, name = s?.['.name'], d = c?.defaults || {};

		if (!c) return;

		const ID = new RegExp(c.id_re), KEY = new RegExp(c.key_re);
		const f = new set.Form(), own = this.own(), mine = own.map((x) => x[0]);
		const local = s ? L.toArray(s.local_nets) : own.filter((x) => x[2] == 'lan').map((x) => x[0]).slice(0, 1);
		const locals = (v) => [ ...v.lans || [], ...set.splitList(v.more) ];
		const val = (k) => s?.[`cortex_${k}`] ?? String(d[k] ?? '');
		const between = (v, [ lo, hi ], off) => /^\d+$/.test(v) && (off && v == '0' || +v >= lo && +v <= hi) ? null : _('Enter a number from %d to %d.').format(lo, hi);
		const chip = c.chip, fast = (i, v) => !chip || chip.esp.some((x) => x[i] == v);
		const slow = chip ? _('%s (not sped up by the crypto chip)') : '%s';
		const marked = (list, i) => list.map(([ v, t ]) => [ v, !fast(i, v) ? slow.format(t) : v == 'aes256' ? _('%s (slower)').format(t) : t ]);

		f.input('name', _('Name'), s?.cortex_name || '', { placeholder: _('Office'), validate: (v) => v && v.length <= 64 ? null : _('Enter a name.') });
		f.check('enabled', _('Enabled'), s ? s.disabled != '1' : true);
		if (st.shared)
			f.text('', set.info(_('Your provider shares one public address among its customers (CGNAT), so this router must start the connection, and the other side needs a public address. If both sides are behind CGNAT, this tunnel cannot work: use Tailscale.')));
		f.input('remote', _('Remote Address'), s?.cortex_remote || '', { placeholder: 'office.example.net',
			help: st.shared ? _('The public address or host name of the other side.') : _('The public address or host name of the other side. Leave it empty when the other side is behind CGNAT or has no fixed address: it must start the connection then.'),
			validate: (v) => !v ? (st.shared ? PROBLEM.both_shared : null) : data.isIp(v) || /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(v) ? null : _('Enter an address or host name.') });
		const key = f.input('key', _('Pre-Shared Key'), '', { password: true, trim: false, placeholder: s ? _('Unchanged') : '',
			help: _('The same key on both sides. Copy it to the other side before you apply: the router does not show it again.'),
			validate: (v) => !v ? (s ? null : _('Enter a key, or have one made.')) : v.length < c.key_min || v.length > c.key_max || !KEY.test(v) ?
				_('Use %d to %d letters, digits and signs.').format(c.key_min, c.key_max) : null });
		f.text('', E('button', { 'type': 'button', 'class': 'btn', 'click': () => {
			const i = key.ctl.querySelector('input'), eye = key.ctl.querySelector('button');

			key.set(this.newKey());
			if (i?.type == 'password') eye?.click();
			f.changed();
		} }, [ _('Generate Key') ]));
		f.multi('lans', _('Local Networks'), local.filter((n) => mine.indexOf(n) >= 0), own.map(([ n, t ]) => [ n, t ]), {
			help: _('What the other side can reach here.'),
			validate: (v, x) => locals(x).length ? null : _('Choose at least one network.') });
		f.input('remotes', _('Remote Networks'), L.toArray(s?.remote_nets).join(', '), { placeholder: '192.168.20.0/24',
			help: _('The networks behind the other side, separated by commas. They must differ from all networks here.'),
			validate: (v, x) => this.vRemote(set.splitList(v), locals(x), name) });

		const vId = (v) => !v || ID.test(v) && v.length <= c.id_max ? null : _('Use letters, digits, dots, dashes, @ and colons.');
		const lid = (v) => vId(v) || (!v && st.shared ? PROBLEM.local_id : null);

		const local_id = (o) => f.input('local_id', _('Local ID'), s?.cortex_local_id || '', { ...o, placeholder: st.shared ? 'home' : _('This router\'s address'),
			help: _('How this router calls itself. The other side must have the same as its remote ID.'), validate: lid });

		/* behind CGNAT there is no way without it */
		if (st.shared) local_id();
		f.input('remote_id', _('Remote ID'), s?.cortex_remote_id || '', { placeholder: _('The remote address'),
			help: _('How the other side calls itself: its local ID there. UniFi, FortiGate and MikroTik use their own Internet address when nothing else is set.'),
			validate: (v, x) => vId(v) || (!v && !x.remote ? _('Without a remote address, the other side needs an ID.') : null) });

		f.fold();
		f.input('more', _('Other Local Networks'), local.filter((n) => mine.indexOf(n) < 0).join(', '), { adv: true, placeholder: '2001:db8:10::/64',
			help: _('More networks behind this router, also IPv6, separated by commas.'),
			validate: (v) => this.vNets(set.splitList(v)) });
		if (!st.shared) local_id({ adv: true });
		f.select('start', _('Connection'), s?.cortex_start == '0' ? '0' : '1', [ [ '1', _('This router starts it') ], [ '0', _('Wait for the other side') ] ], { adv: true, show: (v) => !!v.remote && !st.shared });
		f.select('selectors', _('Networks in the Tunnel'), s?.cortex_selectors || 'list', [ [ 'list', _('All in one') ], [ 'pairs', _('One pair for each (FortiGate, MikroTik)') ], [ 'any', _('Everything, routes decide (UniFi and others, route-based)') ] ], { adv: true,
			help: _('Both sides must do the same. All in one is the usual way; gateways that only know one network for each side need pairs.') });
		f.select('manual', _('Encryption'), s?.cortex_manual == '1' ? '1' : '0', [ [ '0', _('Automatic') ], [ '1', _('Manual') ] ], { adv: true,
			help: _('Automatic offers everything that is safe, the fastest for this router first. Set it by hand when the other side does not connect.') });

		const man = { adv: true, show: (v) => v.manual == '1' };

		f.select('ike_enc', _('IKE Encryption'), val('ike_enc'), c.enc, man);
		f.select('ike_hash', _('IKE Hash'), val('ike_hash'), c.hash, man);
		f.select('ike_dh', _('IKE DH Group'), val('ike_dh'), c.dh, man);
		f.select('esp_enc', _('ESP Encryption'), val('esp_enc'), marked(c.enc, 0), { ...man,
			help: chip ? _('This router has a crypto chip (%s). AES-128 with SHA-256 is the fastest, AES-256 takes about a third longer.').format(chip.name) : _('This router has no crypto chip that helps. AES-128 is the fastest.') });
		f.select('esp_hash', _('ESP Hash'), val('esp_hash'), marked(c.hash, 1), { adv: true, show: (v) => v.manual == '1' && !/gcm/.test(v.esp_enc) });
		f.select('esp_dh', _('ESP DH Group (PFS)'), val('esp_dh'), [ [ 'none', _('Off') ], ...c.dh ], { ...man, help: _('Perfect Forward Secrecy: a new key exchange for the keys of the data, too.') });
		f.input('ike_life', _('IKE Lifetime (Seconds)'), val('ike_life'), { adv: true, validate: (v) => between(v, c.life) });
		f.input('esp_life', _('ESP Lifetime (Seconds)'), val('esp_life'), { adv: true, validate: (v) => between(v, c.life) });
		f.input('dpd', _('Dead Peer Detection (Seconds)'), val('dpd'), { adv: true, help: _('How often this router looks whether the other side is still there. 0: never.'), validate: (v) => between(v, c.dpd, true) });
		f.input('mtu', _('MTU'), s?.mtu || String(d.mtu ?? ''), { adv: true, help: _('The largest packet inside the tunnel. TCP connections follow it by themselves (MSS).'), validate: (v) => between(v, c.mtu) });
		f.check('router', _('Access to This Router'), s ? set.zoneOf(name)?.input == 'ACCEPT' : false, _('The other side can open this router\'s page and use its DNS'), { adv: true });

		const done = (close) => () => { close(); this.refresh(); };
		const head = s ? title(s) : _('Create New Site-to-Site VPN');

		cui.drawer(head, (close) => set.editor({
			title: head, form: f, creating: !s,
			applyLabel: s ? null : _('Create'),
			back: done(close),
			saved: done(close),
			save: async (v) => {
				const sid = name || set.nextIfName(PROTO, null, 1);
				let tag = s?.cortex_key;

				if (v.key) {
					tag = random(8).map((n) => n.toString(16).padStart(2, '0')).join('');
					const r = await callKey(tag, v.key);
					if (!r?.ok) throw new Error(r?.error || _('The key could not be saved.'));
				}
				this.stage(sid, v, tag, locals(v), d);
			},
			remove: s ? () => this.drop(name) : null,
			removeLabel: _('Remove Tunnel'),
			removeText: _('Remove this tunnel? The networks of both sides do not reach each other any more.')
		}));
	},

	/* the settings of a tunnel; a default is not written, so a better one of a newer firmware counts */
	stage(sid, v, tag, local, d) {
		if (!uci.get('network', sid)) {
			uci.add('network', 'interface', sid);
			uci.set('network', sid, 'proto', PROTO);
		}

		const before = this.zones(L.toArray(uci.get('network', sid, 'local_nets')));
		const put = (k, x) => set.put('network', sid, `cortex_${k}`, x);
		const manual = v.manual == '1';

		for (const k of [ 'name', 'remote', 'local_id', 'remote_id' ]) put(k, v[k]);
		put('key', tag);
		put('start', v.start == '0' && v.remote ? '0' : null);
		put('selectors', v.selectors == 'list' ? null : v.selectors);
		put('manual', manual ? '1' : null);
		/* chosen by hand stays as chosen */
		for (const k of [ 'ike_enc', 'ike_hash', 'ike_dh', 'esp_enc', 'esp_hash', 'esp_dh' ]) put(k, manual ? v[k] : null);
		for (const k of [ 'ike_life', 'esp_life', 'dpd' ]) put(k, v[k] == String(d[k]) ? null : v[k]);
		set.put('network', sid, 'mtu', v.mtu == String(d.mtu) ? null : v.mtu);
		set.put('network', sid, 'local_nets', local);
		set.put('network', sid, 'remote_nets', set.splitList(v.remotes));
		set.put('network', sid, 'disabled', v.enabled ? null : '1');
		this.wall(sid, before, this.zones(local), v.router);
		ikev2.ports(this.st?.ports);
	},

	/* the firewall zones of these networks of ours */
	zones(nets) {
		const hit = this.own().filter(([ net ]) => nets.some((n) => this.overlap(n, net))).map((x) => x[2]).filter((z) => !set.isWanZone(z));

		return nets.length ? [ ...new Set(hit.length ? hit : [ 'lan' ]) ] : [];
	},

	/* a zone of its own, both ways open to the zones of the local networks.
	   No masquerading: the other side sees who it talks to. What a person added stays */
	wall(sid, before, now, router) {
		let z = set.zoneOf(sid)?.['.name'];

		if (!z) {
			z = uci.add('firewall', 'zone');
			[ [ 'name', sid ], [ 'output', 'ACCEPT' ], [ 'forward', 'REJECT' ], [ 'mtu_fix', '1' ], [ 'network', [ sid ] ] ].forEach(([ k, x ]) => uci.set('firewall', z, k, x));
		}
		set.put('firewall', z, 'input', router ? 'ACCEPT' : 'REJECT');

		const zone = uci.get('firewall', z, 'name');
		const ways = (n) => [ [ n, zone ], [ zone, n ] ];
		const find = ([ a, b ]) => uci.sections('firewall', 'forwarding').filter((x) => x.src == a && x.dest == b)[0];

		before.filter((n) => now.indexOf(n) < 0).forEach((n) => ways(n).forEach((w) => { const x = find(w); if (x) uci.remove('firewall', x['.name']); }));
		now.forEach((n) => ways(n).forEach((w) => {
			if (find(w)) return;
			const x = uci.add('firewall', 'forwarding');
			uci.set('firewall', x, 'src', w[0]);
			uci.set('firewall', x, 'dest', w[1]);
		}));
	},

	drop(sid) {
		const z = set.zoneOf(sid);

		uci.remove('network', sid);
		if (z?.name == sid) {
			uci.sections('firewall', 'forwarding').filter((x) => x.src == sid || x.dest == sid).forEach((x) => uci.remove('firewall', x['.name']));
			uci.remove('firewall', z['.name']);
		}
		else if (z)
			set.put('firewall', z['.name'], 'network', L.toArray(z.network).filter((n) => n != sid));
		ikev2.ports(this.st?.ports);
	},

	/* the tunnels' state, for the tab that shows it (view set/vpn) */
	renew() {
		return Promise.all([ ikev2.status(), this.wire?.renew() ]).then(([ s ]) => { this.st = s || {}; if (this.root?.isConnected) this.draw(); });
	},

	refresh() {
		return Promise.all([ uci.load([ 'network', 'firewall' ]), L.resolveDefault(ikev2.status(), {}) ]).then(([ , s ]) => { this.st = s || {}; this.draw(); });
	}
});
