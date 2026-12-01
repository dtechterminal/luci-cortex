'use strict';
'require view';
'require dom';
'require uci';
'require cortex.set as set';
'require cortex.ui as cui';

/*
 * Settings > Firewall & Security: port forwards (redirect, DNAT) and links
 * to the common zone and rule editor. Port-forward edits are staged as UCI.
 * Licensed to the public under the Apache License 2.0.
 */

const PROTO = [ [ 'tcp udp', 'TCP/UDP' ], [ 'tcp', 'TCP' ], [ 'udp', 'UDP' ], [ 'icmp', 'ICMP' ], [ 'all', _('Any') ] ];

const proto = (s) => L.toArray(s.proto).join(' ').toLowerCase() || 'tcp udp';
const pname = (p) => (PROTO.filter((x) => x[0] == p)[0] || [ p, p.toUpperCase() ])[1];
const on = (s) => s.enabled != '0';

/* the stored value when the choice did not change, so no change is staged */
const protoVal = (s, p) => s && proto(s) == p ? (s.proto ?? null) : (p == 'tcp udp' ? [ 'tcp', 'udp' ] : p);
const enVal = (s, en) => en ? (s?.enabled == '1' ? '1' : null) : '0';

return view.extend({
	load() {
		return Promise.all([ set.useStyles(), uci.load([ 'firewall', 'network' ]) ]);
	},

	render() {
		this.root = E('div', { 'class': 'u-set' });
		this.list();

		return this.root;
	},

	zones() {
		return uci.sections('firewall', 'zone').map((z) => z.name).filter(Boolean);
	},

	/*
	 * SC02: port forwards in the 10.6 policy-table columns (Name, Action,
	 * IP Version, Protocol, Src. Zone, Src., Src. Port, Dst. Zone, Dst.,
	 * Dst. Port). A DNAT redirect matches the external port on the source
	 * side and forwards to Dst./Dst. Port. The header stays when the list is
	 * empty, with the empty line and Create New under it.
	 */
	list() {
		const fwds = uci.sections('firewall', 'redirect').filter((s) => (s.target || 'DNAT') == 'DNAT');
		const zl = (z) => z ? z.toUpperCase() : '-';
		const any = (v) => L.toArray(v).join(', ') || _('Any');
		const fam = (s) => s.family == 'ipv6' ? 'IPv6' : s.family == 'any' ? _('Both') : 'IPv4';

		history.replaceState(null, '', location.pathname);
		dom.content(this.root, [
			set.box(_('Port Forwarding'), 'external-link', [
				set.table([
					[ _('Name'), (s) => E('span', { 'class': `u-sc-name${on(s) ? '' : ' u-muted'}` }, [ s.name || s['.name'] ]) ],
					[ _('Action'), () => _('Forward') ],
					[ _('IP Version'), fam ],
					[ _('Protocol'), (s) => pname(proto(s)) ],
					[ _('Src. Zone'), (s) => zl(s.src || 'wan') ],
					[ _('Src.'), (s) => any(s.src_ip) ],
					[ _('Src. Port'), (s) => s.src_dport || _('Any') ],
					[ _('Dst. Zone'), (s) => s.dest ? zl(s.dest) : _('Auto') ],
					[ _('Dst.'), (s) => s.dest_ip || '-' ],
					[ _('Dst. Port'), (s) => s.dest_port || s.src_dport || _('Any') ]
				], fwds, (s) => this.editFwd(s)),
				fwds.length ? '' : E('div', { 'class': 'u-sempty u-sc-none' }, [ _('No port forwards. Forward a port to make a device on your network reachable from the Internet.') ])
			], [ [ _('Create New'), () => this.editFwd(null) ], [ _('Manage'), L.url('admin/network/firewall/forwards') ] ], 'fwd'),
			set.box(_('Traffic policy'), 'shield', set.info(_('Zones and traffic rules use the Policy Engine.')),
				[ [ _('Zones and policies'), L.url('admin/settings/policy/zones') ],
					[ _('Firewall Policies'), L.url('admin/settings/policy/policies') ] ]),
			set.box(_('Detection services'), 'activity', set.info(_('Intrusion detection and application inspection are unavailable on this router. Use local rules and port forwarding to control network access.')))
		]);
	},

	common(f, s) {
		f.input('name', _('Name'), s?.name || '', { validate: (v) => v ? null : _('Enter a name.') });
		f.check('enabled', _('Enabled'), s ? on(s) : true);
	},

	/*
	 * SC03: the port-forward editor in the drawer, in the 10.6 policy order:
	 * Name, Source Zone (any or IP) with its port, Action, Destination
	 * (forward IP and port), then IP version and protocol. Values fw4's DNAT
	 * cannot match (devices, apps, domains, regions, port lists) are shown
	 * disabled. Saving stages the same redirect options as before.
	 */
	editFwd(s) {
		const f = new set.Form();
		const zones = this.zones().map((z) => [ z, z.toUpperCase() ]);
		const NA = true;

		this.common(f, s);

		f.head(_('Source Zone'));
		f.select('src', '', s?.src || 'wan', zones, { help: _('Where the connections come from; normally the Internet (WAN).') });
		f.radios('src_kind', '', L.toArray(s?.src_ip).length ? 'ip' : 'any', [ [ 'any', _('Any') ], [ 'device', _('Device'), NA ], [ 'ip', _('IP') ] ]);
		f.input('src_ip', '', L.toArray(s?.src_ip).join(' '), { show: (v) => v.src_kind == 'ip', placeholder: '203.0.113.0/24',
			validate: (v, all) => all.src_kind != 'ip' || (v && v.split(/\s+/).every((x) => /^[\d.]+(\/\d+)?$/.test(x))) ? null : _('IPv4 addresses or subnets.') });
		f.radios('src_pk', _('Port'), 'specific', [ [ 'any', _('Any'), NA ], [ 'specific', _('Specific') ], [ 'list', _('List'), NA ] ],
			{ help: _('A port forward always matches one external port or range.') });
		f.input('src_dport', '', s?.src_dport || '', { placeholder: '8080', validate: (v) => set.vPort(v, true) });

		f.head(_('Action'));
		f.radios('action', '', 'fwd', [ [ 'fwd', _('Forward') ] ]);

		f.head(_('Destination'));
		f.input('dest_ip', _('Forward IP'), s?.dest_ip || '', { placeholder: '192.168.1.20', validate: (v) => set.vIp(v, true) });
		f.input('dest_port', _('Forward Port'), s?.dest_port || '', { placeholder: _('same'), validate: (v) => set.vPort(v) });

		f.head('');
		f.radios('family', _('IP Version'), 'ipv4', [ [ 'any', _('Both'), NA ], [ 'ipv4', 'IPv4' ], [ 'ipv6', 'IPv6', NA ] ],
			{ help: _('Port forwarding (DNAT) applies to IPv4.') });
		f.radios('proto', _('Protocol'), s ? proto(s) : 'tcp udp', [ [ 'tcp udp', 'TCP/UDP' ], [ 'tcp', 'TCP' ], [ 'udp', 'UDP' ] ]);

		f.fold();
		f.select('dest', _('Destination Zone'), s ? (s.dest ?? '') : 'lan', [ [ '', _('Automatic') ] ].concat(zones), { adv: true });

		cui.drawer(s ? (s.name || _('Port Forward')) : _('Create New Port Forward'), (close) => set.editor({
			title: s ? (s.name || _('Port Forward')) : _('Create New Port Forward'),
			creating: !s,
			applyLabel: !s ? _('Create') : null,
			form: f,
			back: () => { close(); this.list(); },
			saved: () => { close(); this.list(); },
			save: (v) => {
				const sid = s ? s['.name'] : uci.add('firewall', 'redirect');
				const put = (k, val) => set.put('firewall', sid, k, val);

				put('name', v.name);
				put('enabled', enVal(s, v.enabled));
				put('target', s && !s.target ? null : 'DNAT');
				put('src', v.src);
				put('dest', v.dest || null);
				put('proto', protoVal(s, v.proto));
				put('src_dport', v.src_dport);
				put('dest_ip', v.dest_ip);
				put('dest_port', v.dest_port);
				put('src_ip', v.src_kind == 'ip' ? v.src_ip.split(/\s+/).filter(Boolean) : []);

				if (!s) put('family', 'ipv4');
			},
			remove: s ? () => uci.remove('firewall', s['.name']) : null,
			removeLabel: _('Remove Port Forward')
		}));
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
