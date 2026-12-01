'use strict';
'require view';
'require dom';
'require uci';
'require cortex.set as set';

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

	list() {
		const fwds = uci.sections('firewall', 'redirect').filter((s) => (s.target || 'DNAT') == 'DNAT');

		dom.content(this.root, [
			set.box(_('Port Forwarding'), 'external-link', set.table([
				[ _('Name'), (s) => E('strong', {}, [ s.name || s['.name'] ]) ],
				[ _('From'), (s) => (s.src || 'wan').toUpperCase() ],
				[ _('Protocol'), (s) => pname(proto(s)) ],
				[ _('Port'), (s) => s.src_dport ],
				[ _('Forward IP'), (s) => s.dest_ip ],
				[ _('Forward Port'), (s) => s.dest_port || s.src_dport ],
				[ _('Status'), (s) => set.status(on(s)) ]
			], fwds, (s) => this.editFwd(s), _('No port forwards. Forward a port to make a device on your network reachable from the Internet.')),
			[ [ _('Create New'), () => this.editFwd(null) ] ], 'fwd'),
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

	editFwd(s) {
		const f = new set.Form();
		const zones = this.zones().map((z) => [ z, z.toUpperCase() ]);

		this.common(f, s);
		f.select('src', _('From'), s?.src || 'wan', zones, { help: _('Where the connections come from; normally the Internet (WAN).') });
		f.radios('proto', _('Protocol'), s ? proto(s) : 'tcp udp', [ [ 'tcp udp', 'TCP/UDP' ], [ 'tcp', 'TCP' ], [ 'udp', 'UDP' ] ]);
		f.input('src_dport', _('Port'), s?.src_dport || '', { placeholder: '8080', validate: (v) => set.vPort(v, true) });
		f.input('dest_ip', _('Forward IP'), s?.dest_ip || '', { placeholder: '192.168.1.20', validate: (v) => set.vIp(v, true) });
		f.input('dest_port', _('Forward Port'), s?.dest_port || '', { placeholder: _('same'), validate: (v) => set.vPort(v) });
		f.fold();
		f.select('dest', _('To Zone'), s ? (s.dest ?? '') : 'lan', [ [ '', _('Automatic') ] ].concat(zones), { adv: true });
		f.input('src_ip', _('Limit to Source IP'), L.toArray(s?.src_ip).join(' '), { adv: true, placeholder: _('any'),
			validate: (v) => !v || v.split(/\s+/).every((x) => /^[\d.]+(\/\d+)?$/.test(x)) ? null : _('IPv4 addresses or subnets.') });

		dom.content(this.root, set.editor({
			title: s ? (s.name || _('Port Forward')) : _('Create New Port Forward'),
			creating: !s,
			form: f,
			back: () => this.list(),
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
				put('src_ip', v.src_ip.split(/\s+/).filter(Boolean));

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
