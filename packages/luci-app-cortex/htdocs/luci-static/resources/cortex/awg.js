'use strict';
'require baseclass';
'require cortex.dom as dom';
'require rpc';
'require uci';
'require cortex.modal as ui';
'require cortex.set as set';
'require cortex.ui as cui';
'require cortex.data as data';
'require cortex.wg as wg';
'require cortex.e as E';

/*
 * Settings > VPN > AmneziaWG: client tunnels (the router dials a server) from
 * an Amnezia config. Import a .conf file, paste its text, or paste a vpn://
 * key from the Amnezia app (base64url: 4-byte length + zlib JSON, decoded
 * here in the browser). The obfuscation and key part is kept verbatim on the
 * router (rpcd cortex.awg keeps it in a file per tunnel); the interface
 * (proto amneziawg), its firewall zone and the LAN forwarding are staged
 * as UCI, so Apply Changes and its rollback cover them.
 * Licensed to the public under the Apache License 2.0.
 */

const callStatus = rpc.declare({ object: 'cortex.awg', method: 'status' });
const callParse = rpc.declare({ object: 'cortex.awg', method: 'parse', params: [ 'text' ] });
const callSave = rpc.declare({ object: 'cortex.awg', method: 'save', params: [ 'name', 'text' ] });
const callRemove = rpc.declare({ object: 'cortex.awg', method: 'remove', params: [ 'name' ] });

const tunnels = () => uci.sections('network', 'interface').filter((s) => s.proto == 'amneziawg');

/* a tunnel name rpcd cortex.awg accepts (its NAME; status sends it as
   name_re): this copy is for a router that does not send it yet, and
   cortex-amneziawg tests/run.sh checks the two are the same */
const NAME_RE = '^[a-z][a-z0-9_]{0,14}$';

/* vpn://... from the Amnezia app -> the wg-quick text of its AmneziaWG container */
async function fromVpnKey(key) {
	let b = key.trim().replace(/^vpn:\/\//, '').replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
	b += '='.repeat((4 - b.length % 4) % 4);
	const raw = Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
	let text;

	try {
		/* Qt qCompress: big-endian length, then a zlib stream */
		const s = new Blob([ raw.slice(4) ]).stream().pipeThrough(new DecompressionStream('deflate'));
		text = await new Response(s).text();
	}
	catch (e) {
		text = new TextDecoder().decode(raw);	/* older keys: plain JSON */
	}

	const j = JSON.parse(text);
	const found = [];
	const walk = (o) => {
		if (!o || typeof o != 'object') return;
		for (const [ k, v ] of Object.entries(o)) {
			if (k == 'last_config' && typeof v == 'string') {
				try { const c = JSON.parse(v); if (c.config) found.push(c.config); } catch (e) {}
			}
			else if (k == 'config' && typeof v == 'string' && /\[Interface\]/.test(v))
				found.push(v);
			else walk(v);
		}
	};
	walk(j.containers?.filter((c) => /awg|amnezia/i.test(c.container || '')) || j);

	if (!found.length)
		throw new Error(_('This key has no AmneziaWG configuration. In the Amnezia app, share the connection as "AmneziaWG native format" or as a full-access key.'));

	return { text: found[0], name: j.description || j.hostName || '' };
}

return baseclass.extend({
	render(host) {
		this.host = host;
		this.root = E('div', { 'class': 'u-fold', 'data-own': '' }, [ E('div', { 'class': 'u-sempty' }, [ _('Loading…') ]) ]);
		L.resolveDefault(callStatus(), {}).then((s) => { this.st = s || {}; this.draw(); });
		return [ this.root ];
	},

	draw() {
		const st = this.st || {}, live = st.tunnels || {};
		const rows = tunnels();
		const peer = (n) => live[n]?.peers?.[0];

		dom.content(this.root, [ set.box(_('AmneziaWG'), 'shield', [
			!st.installed ? set.info(_('AmneziaWG is not installed in this firmware.')) : '',
			set.table([
				[ _('Name'), (s) => set.status(s.disabled != '1' && !!live[s['.name']], data.netLabel(s['.name'])) ],
				[ _('Server'), (s) => peer(s['.name'])?.endpoint || '-' ],
				[ _('Address'), (s) => L.toArray(s.addresses).join(', ') || '-' ],
				[ _('Last Handshake'), (s) => wg.handshake(peer(s['.name'])?.latest_handshake) ],
				[ _('Traffic'), (s) => peer(s['.name']) ? `↓ ${data.fmtBytes(peer(s['.name']).rx)} ↑ ${data.fmtBytes(peer(s['.name']).tx)}` : '-' ]
			], rows, (s) => this.edit(s), _('No AmneziaWG tunnels yet. Import the configuration from your Amnezia server or provider.')),
			st.installed ? E('div', { 'class': 'u-slinks' }, [ E('button', { 'type': 'button', 'class': 'u-link', 'click': () => this.edit(null) }, [ _('Import') ]),
				st.version ? E('span', { 'class': 'u-muted' }, [ st.version ]) : '' ]) : ''
		]) ]);
	},

	freeName: () => set.nextIfName('awg'),

	/* the interface name is also its firewall zone's name (fw4: at most
	   set.ZONE_NAME_MAX characters) and the name of its file on the router */
	vName(v) {
		const re = new RegExp(this.st?.name_re || NAME_RE);

		return set.vName(v) || (!re.test(v) ? _('Start with a lowercase letter; use lowercase letters, digits and underscores.') : null) ||
			(v.length > set.ZONE_NAME_MAX ? _('Use at most %d characters: the name is also the firewall zone\'s.').format(set.ZONE_NAME_MAX) : null) ||
			set.vNewNet(v);
	},

	edit(s) {
		const name = s?.['.name'];
		const f = new set.Form();
		const file = E('input', { 'type': 'file', 'accept': '.conf,.txt,.vpn', 'style': 'display:none', 'change': (ev) => {
			const fl = ev.target.files[0];
			if (fl) fl.text().then((t) => { f.rows.filter((r) => r.key == 'conf')[0].set(t.trim()); f.changed(); });
		} });

		if (!s)
			f.input('name', _('Name'), this.freeName(), { help: _('Also the name of the network interface.'),
				validate: (v) => this.vName(v) });
		f.check('enabled', _('Enabled'), s ? s.disabled != '1' : true);

		const ta = E('textarea', { 'class': 'cbi-input-textarea', 'rows': 10, 'spellcheck': 'false', 'style': 'width:100%;font-family:monospace',
			'placeholder': s ? _('Unchanged. Paste a new configuration to replace it.') : '[Interface]\nPrivateKey = …\nAddress = …\nJc = …\n\n[Peer]\n…\n\nvpn://…',
			'input': () => f.changed() });
		f.add({ key: 'conf', ctl: E('div', {}, [ ta, E('div', {}, [ E('button', { 'type': 'button', 'class': 'u-link', 'click': () => file.click() }, [ _('Load from File…') ]), file ]) ]),
			get: () => ta.value.trim(), set: (v) => { ta.value = v ?? ''; },
			help: _('A .conf file or its text (with Jc, Jmin, S1, H1… from the Amnezia app or server), or a vpn:// key.'),
			validate: (v) => !s && !v ? _('Paste or load a configuration.') : null }, _('Configuration'));
		f.check('all', _('Route All Traffic'), s ? s.route_allowed_ips != '0' : true, _('Send all Internet traffic through this tunnel'),
			{ help: _('Off: only the networks in the configuration\'s AllowedIPs use it (Site-to-Site).') });

		const done = (close) => () => { close(); this.refresh(); };

		cui.drawer(s ? name : _('Import AmneziaWG Tunnel'), (close) => set.editor({
			title: s ? name : _('Import AmneziaWG Tunnel'),
			creating: !s,
			applyLabel: s ? null : _('Import'),
			form: f,
			back: done(close),
			saved: done(close),
			save: async (v) => {
				const sid = name || v.name;
				let text = v.conf;

				if (/^vpn:\/\//.test(text)) text = (await fromVpnKey(text)).text;

				if (text) {
					const p = await callParse(text);
					if (!p?.ok) throw new Error(p?.error || _('The configuration could not be read.'));
					const r = await callSave(sid, text);
					if (!r?.ok) throw new Error(r?.error || _('The configuration could not be stored.'));

					if (!s) {
						uci.add('network', 'interface', sid);
						uci.set('network', sid, 'proto', 'amneziawg');
						/* own zone: masquerade towards the tunnel, nothing in */
						const z = uci.add('firewall', 'zone');
						[ [ 'name', sid ], [ 'input', 'REJECT' ], [ 'output', 'ACCEPT' ], [ 'forward', 'REJECT' ], [ 'masq', '1' ], [ 'mtu_fix', '1' ] ]
							.forEach(([ k, val ]) => uci.set('firewall', z, k, val));
						uci.set('firewall', z, 'network', [ sid ]);
						const fw = uci.add('firewall', 'forwarding');
						uci.set('firewall', fw, 'src', 'lan');
						uci.set('firewall', fw, 'dest', sid);
					}
					set.put('network', sid, 'addresses', p.addresses);
					set.put('network', sid, 'dns', p.dns?.length ? p.dns : null);
					set.put('network', sid, 'mtu', p.mtu ? String(p.mtu) : null);
				}
				else if (!s)
					throw new Error(_('Paste or load a configuration.'));

				set.put('network', sid, 'route_allowed_ips', v.all ? null : '0');
				set.put('network', sid, 'disabled', v.enabled ? null : '1');
			},
			remove: s ? async () => {
				await callRemove(name);
				uci.remove('network', name);
				const z = set.zoneOf(name);
				if (z) {
					uci.sections('firewall', 'forwarding').filter((x) => x.dest == z.name || x.src == z.name)
						.forEach((x) => uci.remove('firewall', x['.name']));
					uci.remove('firewall', z['.name']);
				}
			} : null,
			removeLabel: _('Remove Tunnel'),
			removeText: _('Remove this AmneziaWG tunnel?')
		}));
	},

	/* the tunnels' state, for the page's tab that shows it (view set/vpn) */
	renew() {
		return callStatus().then((s) => { this.st = s || {}; if (this.root?.isConnected) this.draw(); });
	},

	refresh() {
		return Promise.all([ uci.load([ 'network', 'firewall' ]), L.resolveDefault(callStatus(), {}) ]).then(([ , s ]) => { this.st = s || {}; this.draw(); });
	}
});
