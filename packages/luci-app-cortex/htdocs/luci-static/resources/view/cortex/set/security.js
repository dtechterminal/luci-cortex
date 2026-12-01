'use strict';
'require view';
'require dom';
'require uci';
'require cortex.set as set';

/*
 * Settings > Firewall & Security: port forwards (redirect, DNAT), simple
 * traffic rules (rule) and an overview of the zones. Edits are staged as
 * UCI changes; anything this page does not show is kept as it is.
 * Licensed to the public under the Apache License 2.0.
 */

const PROTO = [ [ 'tcp udp', 'TCP/UDP' ], [ 'tcp', 'TCP' ], [ 'udp', 'UDP' ], [ 'icmp', 'ICMP' ], [ 'all', _('Any') ] ];
const ACT = { ACCEPT: _('Allow'), REJECT: _('Reject'), DROP: _('Drop'), MARK: _('Mark'), NOTRACK: _('No tracking') };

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

	where(zone, ip, mac, port, self) {
		const z = zone == '*' ? _('Any zone') : zone ? zone.toUpperCase() : self;

		return [ z, L.toArray(ip).join(', '), L.toArray(mac).join(', '), port ? `:${port}` : '' ].filter(Boolean).join(' ').replace(' :', ':');
	},

	list() {
		const fwds = uci.sections('firewall', 'redirect').filter((s) => (s.target || 'DNAT') == 'DNAT');
		const rules = uci.sections('firewall', 'rule');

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
			set.box(_('Traffic Rules'), 'shield', set.table([
				[ _('Name'), (s) => E('strong', {}, [ s.name || s['.name'] ]) ],
				[ _('Action'), (s) => E('span', { 'class': s.target == 'ACCEPT' ? 'u-ok' : (s.target == 'REJECT' || s.target == 'DROP') ? 'u-bad' : null }, [ ACT[s.target] || s.target || '-' ]) ],
				[ _('Protocol'), (s) => pname(proto(s)) ],
				[ _('Source'), (s) => this.where(s.src, s.src_ip, s.src_mac, s.src_port, _('This router')) ],
				[ _('Destination'), (s) => this.where(s.dest, s.dest_ip, null, s.dest_port, _('This router')) ],
				[ _('Status'), (s) => set.status(on(s)) ]
			], rules, (s) => this.editRule(s), _('No traffic rules.')), [ [ _('Create New'), () => this.editRule(null) ] ], 'rules'),
			set.box(_('Zones'), 'layers', set.table([
				[ _('Zone'), (z) => E('strong', {}, [ z.name.toUpperCase() ]) ],
				[ _('Networks'), (z) => L.toArray(z.network).join(', ').toUpperCase() || '-' ],
				[ _('Incoming'), (z) => ACT[z.input] || z.input ],
				[ _('Forward'), (z) => ACT[z.forward] || z.forward ],
				[ _('Masquerading'), (z) => z.masq == '1' ? _('Yes') : _('No') ]
			], uci.sections('firewall', 'zone'), null), [ [ _('Zones and NAT (LuCI)'), L.url('admin/network/firewall/zones') ] ], 'zones')
		]);
	},

	common(f, s) {
		f.input('name', _('Name'), s?.name || '', { validate: (v) => v ? null : _('Enter a name.') });
		f.check('enabled', _('Enabled'), s ? on(s) : true);
	},

	protoField(f, s, adv) {
		const p = s ? proto(s) : 'tcp udp';

		return f.select('proto', _('Protocol'), p, PROTO.some((x) => x[0] == p) ? PROTO : PROTO.concat([ [ p, p.toUpperCase() ] ]), { adv });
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

	editRule(s) {
		const f = new set.Form();
		const zones = this.zones().map((z) => [ z, z.toUpperCase() ]);
		const ports = (v) => /tcp|udp/.test(v.proto);

		this.common(f, s);
		f.radios('target', _('Action'), s?.target || 'REJECT', [ [ 'ACCEPT', _('Allow') ], [ 'REJECT', _('Reject') ], [ 'DROP', _('Drop') ] ]);
		this.protoField(f, s);
		f.select('src', _('Source'), s ? (s.src ?? '') : '*', [ [ '*', _('Any zone') ], [ '', _('This router') ] ].concat(zones), { help: _('Zone the traffic comes from.') });
		f.input('src_ip', _('Source IP'), L.toArray(s?.src_ip).join(' '), { placeholder: _('any'),
			validate: (v) => !v || v.split(/\s+/).every((x) => /^[\d.:a-fA-F]+(\/\d+)?$/.test(x)) ? null : _('IP addresses or subnets.') });
		f.input('src_mac', _('Source MAC'), L.toArray(s?.src_mac).join(' '), { placeholder: _('any'),
			validate: (v) => !v || v.split(/\s+/).every((x) => /^([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}$/.test(x)) ? null : _('MAC addresses like 02:00:00:00:00:01.') });
		f.select('dest', _('Destination'), s?.dest ?? '', [ [ '', _('This router') ], [ '*', _('Any zone') ] ].concat(zones));
		f.input('dest_ip', _('Destination IP'), L.toArray(s?.dest_ip).join(' '), { placeholder: _('any'),
			validate: (v) => !v || v.split(/\s+/).every((x) => /^[\d.:a-fA-F]+(\/\d+)?$/.test(x)) ? null : _('IP addresses or subnets.') });
		f.input('dest_port', _('Destination Port'), s?.dest_port || '', { placeholder: _('any'), show: ports, validate: (v) => !v || v.split(/[\s,]+/).every((p) => !set.vPort(p)) ? null : _('Ports or ranges.') });
		f.fold();
		f.radios('family', _('IP Version'), s?.family || 'any', [ [ 'any', _('Both') ], [ 'ipv4', 'IPv4' ], [ 'ipv6', 'IPv6' ] ], { adv: true });

		dom.content(this.root, set.editor({
			title: s ? (s.name || _('Traffic Rule')) : _('Create New Traffic Rule'),
			creating: !s,
			note: !s ? _('New rules are added after the existing ones. The order can be changed under Traffic Rules (LuCI).') : null,
			form: f,
			back: () => this.list(),
			save: (v) => {
				const sid = s ? s['.name'] : uci.add('firewall', 'rule');
				const put = (k, val) => set.put('firewall', sid, k, val);
				const list = (x) => x.split(/[\s]+/).filter(Boolean);

				put('name', v.name);
				put('enabled', enVal(s, v.enabled));
				put('target', v.target);
				put('proto', protoVal(s, v.proto));
				put('src', v.src || null);
				put('src_ip', list(v.src_ip));
				put('src_mac', list(v.src_mac));
				put('dest', v.dest || null);
				put('dest_ip', list(v.dest_ip));
				put('dest_port', ports(v) ? v.dest_port : null);
				put('family', v.family == 'any' ? null : v.family);
			},
			remove: s ? () => uci.remove('firewall', s['.name']) : null,
			removeLabel: _('Remove Rule')
		}));
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
