'use strict';
'require view';
'require dom';
'require uci';
'require cortex.set as set';
'require cortex.ui as cui';
'require cortex.fw as fw';

/*
 * Settings > Firewall & Security: one policy table (SC01) for firewall
 * rules, NAT rules, port forwards and static routes with a Policy Type
 * filter; firewall rules and port forwards open their editors in the
 * drawer. Edits are staged as UCI. Licensed to the public under the Apache
 * License 2.0.
 */

const proto = (s) => L.toArray(s.proto).join(' ').toLowerCase() || 'tcp udp';
const on = (s) => s.enabled != '0';

/* the stored value when the choice did not change, so no change is staged */
const protoVal = (s, p) => s && proto(s) == p ? (s.proto ?? null) : (p == 'tcp udp' ? [ 'tcp', 'udp' ] : p);
const enVal = (s, en) => en ? (s?.enabled == '1' ? '1' : null) : '0';
const list = (v) => L.toArray(v).join(' ').split(/[\s,]+/).filter(Boolean);
const TYPES = [ [ 'all', _('All Policies') ], [ 'rule', _('Firewall') ], [ 'nat', _('NAT Rules') ], [ 'redirect', _('Port Forwarding') ], [ 'route', _('Static Routes') ] ];

return view.extend({
	load() {
		return fw.load();
	},

	render(m) {
		this.m = m;
		this.type = 'all';
		this.defs = true;
		this.pg = {};
		this.root = E('div', { 'class': 'u-set' });
		this.list();

		return this.root;
	},

	zones() {
		return uci.sections('firewall', 'zone').map((z) => z.name).filter(Boolean);
	},

	/* Every policy as a table row: fw4 rules (and, with View Default
	   Policies, the zone verdicts), port forwards, NAT rules, routes. */
	rows() {
		const m = this.m;
		const any = (a) => a.length ? a.join(', ') : _('Any');
		const nets = (z) => m.nets(m.zone(z)).map((n) => n.toUpperCase()).join(', ') || '-';
		const out = m.policies().filter((p) => p.kind != 'builtin' || this.defs).map((p) => ({
			type: p.kind == 'redirect' ? 'redirect' : 'rule', p, name: p.name, enabled: p.enabled !== false,
			action: fw.ACTION[p.action] || p.action, proto: p.protoText, srcZone: m.label(p.src), src: any(p.srcAddr),
			dstZone: m.label(p.dest), dst: any(p.destAddr), dport: any(p.destPort),
			iface: p.kind == 'redirect' ? nets(p.src) : p.s?.device || '-'
		}));

		uci.sections('firewall', 'nat').concat(uci.sections('firewall', 'redirect').filter((s) => (s.target || '').toUpperCase() == 'SNAT')).forEach((s) => {
			const t = (s.target || (s['.type'] == 'nat' ? 'SNAT' : 'DNAT')).toUpperCase();

			out.push({ type: 'nat', s, name: s.name || s['.name'], enabled: on(s), action: fw.ACTION[t] || t,
				proto: s.proto ? m.protoText(s) : _('All'), srcZone: s.src ? m.label(s.src) : _('Any'), src: any(list(s.src_ip)),
				dstZone: s.dest ? m.label(s.dest) : '-', dst: any(list(s.dest_ip)), dport: any(list(s.dest_port)),
				iface: s.device || (s.src ? nets(s.src) : '-') });
		});

		uci.sections('network', 'route').concat(uci.sections('network', 'route6')).forEach((s) => {
			const dst = s.target ? (s.netmask && s.target.indexOf('/') < 0 ? `${s.target}/${set.mask2bits(s.netmask)}` : s.target) : _('Any');

			out.push({ type: 'route', s, name: dst, enabled: s.disabled != '1', action: s.gateway ? _('Route via %s').format(s.gateway) : _('Route'),
				proto: _('All'), srcZone: '-', src: _('Any'), dstZone: '-', dst, dport: _('Any'), iface: (s.interface || '-').toUpperCase() });
		});

		return out;
	},

	open(r) {
		const back = () => this.list();

		if (r.type == 'route')
			return location.href = L.url('admin/network/routes');
		if (r.type == 'nat')
			return location.href = L.url(r.s['.type'] == 'nat' ? 'admin/network/firewall/snats' : 'admin/network/firewall/forwards');
		if (r.type == 'redirect')
			return this.editFwd(r.p.s);
		if (r.p.kind == 'rule')
			return fw.editRule(this.root, this.m, r.p.s, null, back);

		location.href = L.url('admin/settings/policy/zones') + fw.pairHash(r.p.src, r.p.dest);
	},

	/*
	 * SC01/SC02: the 10.6 policy table: a Policy Type filter (kept when
	 * nothing matches) and the columns Name, Policy Type, Action, Protocol,
	 * Src. Zone, Source, Dst. Zone, Destination, Dst. Port and Interface.
	 */
	list() {
		const all = this.rows();
		const n = (t) => all.filter((r) => t == 'all' || r.type == t).length;
		const tname = {};

		TYPES.forEach(([ k, t ]) => tname[k] = t);

		if (!n(this.type))
			this.type = 'all';

		const rows = all.filter((r) => this.type == 'all' || r.type == this.type);
		const defs = this.m.policies().filter((p) => p.kind == 'builtin').length;
		const radio = ([ k, t ]) => E('label', { 'class': `u-fcheck${n(k) || k == 'all' ? '' : ' u-fdis'}` }, [
			E('input', { 'type': 'radio', 'name': 'u-ptype', 'value': k, 'checked': this.type == k ? '' : null, 'disabled': n(k) || k == 'all' ? null : '',
				'change': () => { this.type = k; this.pg.page = 0; this.list(); } }),
			E('span', {}, [ k == 'all' ? t : `${t} (${n(k)})` ]) ]);

		/* the policy table pages at 25 rows */
		const [ shown, foot ] = fw.pager(rows, this.pg, () => this.list(), 25);
		/* SC01: four links wrap on a phone; u-wlinks keeps a wrapped line
		   from starting with a separator */
		const links = set.links([
			[ _('Create New Policy'), () => fw.editRule(this.root, this.m, null, null, () => this.list()) ],
			[ _('Create Port Forward'), () => this.editFwd(null) ],
			[ _('Zones'), L.url('admin/settings/policy/zones') ],
			[ _('Manage'), L.url('admin/network/firewall/rules') ]
		]);

		links.classList.add('u-wlinks');
		history.replaceState(null, '', location.pathname);
		dom.content(this.root, [
			set.box(null, null, [
				E('div', { 'class': 'u-ptype' }, [
					E('label', { 'class': 'u-fcheck' }, [ E('input', { 'type': 'checkbox', 'checked': this.defs ? '' : null,
						'change': (ev) => { this.defs = ev.target.checked; this.pg.page = 0; this.list(); } }), E('span', {}, [ _('Show Built-In Policies (%d)').format(defs) ]) ]),
					E('div', { 'class': 'u-fradios', 'role': 'radiogroup', 'aria-label': _('Policy Type') }, [ E('strong', {}, [ _('Policy Type') ]) ].concat(TYPES.map(radio)))
				]),
				set.table([
					[ _('Name'), (r) => E('span', { 'class': `u-sc-name${r.enabled ? '' : ' u-muted'}` }, [ r.name ]) ],
					[ _('Policy Type'), (r) => tname[r.type] ],
					[ _('Action'), (r) => r.action ],
					[ _('Protocol'), (r) => r.proto ],
					[ _('Src. Zone'), (r) => r.srcZone ],
					[ _('Source'), (r) => r.src ],
					[ _('Dst. Zone'), (r) => r.dstZone ],
					[ _('Destination'), (r) => r.dst ],
					[ _('Dst. Port'), (r) => r.dport ],
					[ _('Interface'), (r) => r.iface ]
				], shown, (r) => this.open(r), _('No policies of this type.')),
				foot,
				links
			]),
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
			applyLabel: !s ? _('Add') : null,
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
