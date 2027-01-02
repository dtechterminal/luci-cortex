'use strict';
'require view';
'require cortex.dom as dom';
'require uci';
'require cortex.modal as ui';
'require cortex.set as set';
'require cortex.data as data';
'require cortex.renew as renew';
'require cortex.ui as cui';
'require cortex.fw as fw';
'require cortex.sidefilter as sf';
'require cortex.e as E';

/*
 * Settings > Policy Engine > Policy Table (UniFi Network 11.1): every
 * policy in one table: firewall rules (and, with View Default Policies,
 * the zone verdicts and masquerading), port forwards, NAT rules, DNS
 * records, policy-based routes and static routes, with a filter column
 * (cortex/sidefilter.js).
 * Firewall rules, port forwards and DNS records open their editors in the
 * drawer; edits are staged as UCI. Replaces Firewall & Security
 * (admin/settings/security). Licensed to the public under the Apache
 * License 2.0.
 */

/* the fw4 rule helpers are cortex/fw.js's (enabled, protocol), the list
   splitter data.js's */
const on = fw.on;
const list = data.splitList;
/* a port forward matches TCP, UDP or both */
const FWD_PROTO = fw.PROTO.filter(([ k ]) => k == fw.PROTO_DEFAULT || k == 'tcp' || k == 'udp');
const TYPES = [ [ 'all', _('All Policies') ], [ 'dns', _('DNS Records') ], [ 'rule', _('Firewall') ], [ 'nat', _('NAT Rules') ],
	[ 'pbr', _('Policy-Based Routes') ], [ 'redirect', _('Port Forwarding') ], [ 'route', _('Static Routes') ] ];
const FACETS = [ [ 'action', _('Action') ], [ 'proto', _('Protocols') ], [ 'src', _('Source') ], [ 'dst', _('Destination') ], [ 'iface', _('Interface') ] ];

return view.extend({
	load() {
		return Promise.all([ fw.load(), set.leases(), set.quiet(uci.load('dhcp'), null) ]);
	},

	render([ m, leases ]) {
		this.m = m;
		this.leases = leases?.dhcp_leases || [];
		this.defs = true;
		this.pg = {};
		this.defText = E('span');
		this.main = E('div', { 'class': 'u-pt-main' });

		const caps = { '*': '', 'z:': _('Zones'), 'a:': _('IP Addresses') }, kind = (v) => v == '*' ? '*' : v.slice(0, 2), ends = (k) => k == 'src' || k == 'dst';

		this.filter = new sf.SideFilter({ id: 'pt', search: _('Search Policy Table'), create: [ _('Create New Policy'), () => this.create() ],
			extra: E('div', {}, [
				E('label', { 'class': 'u-check u-pt-defs' }, [ E('input', { 'type': 'checkbox', 'checked': '', 'change': (ev) => { this.defs = ev.target.checked; this.pg.page = 0; this.list(); } }), this.defText ]),
				E('label', { 'class': 'u-check u-pt-defs', 'data-tip': _('How often each policy matched since the firewall was last loaded. A connection that was let through counts once.') },
					[ E('input', { 'type': 'checkbox', 'change': (ev) => { this.hits = ev.target.checked ? {} : null; this.count(); } }), E('span', {}, [ _('View Hits') ]) ])
			]),
			title: _('Policy Type'), types: TYPES, facets: FACETS, vals: this.vals,
			name: (k, v) => !ends(k) ? { label: v } : v == '*' ? { label: _('Any') } : { label: this.who(v.slice(2))[0], cap: caps[kind(v)] },
			order: (a, b, k) => (ends(k) ? '*za'.indexOf(a.value[0]) - '*za'.indexOf(b.value[0]) : 0) || b.n - a.n || a.label.localeCompare(b.label),
			text: (r) => [ r.name, r.sub, r.action, r.proto, r.srcZone, r.dstZone, ...[ ...r.src, ...r.dst ].flatMap((x) => this.who(x)), ...r.dport, ...r.iface ].join(' '),
			redraw: () => { this.pg.page = 0; this.list(); } });
		this.root = E('div', { 'class': 'u-set u-full u-pt' }, [ this.filter.node, this.main ]);
		this.list();
		renew.page(this, { draw: this.list, keep: () => true, uci: [ 'firewall', 'network', 'dhcp' ], load: () => fw.load().then((m) => { this.m = m; this.count(); }) });

		return this.root;
	},

	/* the router looks it up in the firewall: only while somebody wants to see it */
	count() {
		this.uncounted = false;
		this.list();
		if (this.hits)
			data.exec('/usr/libexec/cortex-policyhits').then((r) => JSON.parse(r.stdout)).catch((e) => { console.warn(e); this.uncounted = true; return {}; }).then((h) => { if (this.hits) { this.hits = h; this.list(); } });
	},

	/* two policies of one name can not be told apart */
	hit(r, all) { return [ 'rule', 'redirect', 'nat' ].includes(r.type) && !r.builtin && all.filter((x) => x.name == r.name).length == 1 ? this.hits[r.name] ?? null : null; },

	/* Every policy as a row: { type, sub, name, enabled, builtin, action, proto, srcZone, src[], dstZone, dst[], dport[], iface[], open() } */
	rows() {
		const m = this.m;
		const back = () => this.list();
		const nets = (z) => [ ...new Set(m.nets(m.zone(z)).map(data.netLabel)) ], one = (n) => n ? [ n ] : [];
		const go = (path) => () => location.href = L.url(path);
		const out = m.policies().map((p) => ({
			type: p.kind == 'redirect' ? 'redirect' : 'rule', sub: p.kind == 'redirect' ? _('Port Forwarding') : _('Firewall'), builtin: p.kind == 'builtin',
			name: p.name, enabled: p.enabled !== false, action: fw.ACTION[p.action] || p.action, proto: p.protoText,
			srcZone: m.label(p.src), src: p.srcAddr, dstZone: m.label(p.dest), dst: p.destAddr, dport: p.destPort,
			iface: p.kind == 'redirect' ? nets(p.src) : one(data.devName(p.s?.device)),
			open: p.kind == 'rule' ? () => fw.editRule(this.root, m, p.s, null, back) : p.kind == 'redirect' ? () => this.editFwd(p.s)
				: () => location.href = L.url('admin/settings/policy/zones') + fw.pairHash(p.src, p.dest)
		}));

		m.zones().filter((z) => z.masq == '1').forEach((z) => out.push({ type: 'nat', sub: _('Masquerade NAT'), builtin: true, enabled: true,
			name: _('Masquerade to %s').format(m.label(z.name)), action: fw.ACTION.SNAT, proto: _('All'), srcZone: '', src: list(z.masq_src),
			dstZone: m.label(z.name), dst: list(z.masq_dest), dport: [], iface: nets(z.name), open: go('admin/settings/policy/zones') }));

		uci.sections('firewall', 'nat').concat(uci.sections('firewall', 'redirect').filter((s) => (s.target || '').toUpperCase() == 'SNAT')).forEach((s) => {
			const t = (s.target || (s['.type'] == 'nat' ? 'SNAT' : 'DNAT')).toUpperCase();

			out.push({ type: 'nat', sub: t == 'MASQUERADE' ? _('Masquerade NAT') : _('Source NAT'), name: s.name || s['.name'], enabled: on(s),
				action: fw.ACTION[t == 'MASQUERADE' ? 'SNAT' : t] || t, proto: s.proto ? m.protoText(s) : _('All'), srcZone: s.src ? m.label(s.src) : '',
				src: list(s.src_ip), dstZone: s.dest ? m.label(s.dest) : '', dst: list(s.dest_ip), dport: list(s.dest_port),
				iface: s.device ? one(data.devName(s.device)) : s.src ? nets(s.src) : [], open: go(s['.type'] == 'nat' ? 'admin/network/firewall/snats' : 'admin/network/firewall/forwards') });
		});

		uci.sections('dhcp', 'domain').concat(uci.sections('dhcp', 'cname')).forEach((s) => {
			const cname = s['.type'] == 'cname';
			const to = cname ? s.target : s.ip;

			out.push({ type: 'dns', sub: cname ? _('DNS Alias (CNAME)') : String(to || '').indexOf(':') >= 0 ? _('DNS Host (AAAA)') : _('DNS Host (A)'),
				name: (cname ? s.cname : s.name) || s['.name'], enabled: true, action: _('Resolve'), proto: '', srcZone: '', src: [], dstZone: '',
				dst: list(to), dport: [], iface: [], open: cname ? go('admin/network/dhcp') : () => this.editDns(s) });
		});

		uci.sections('network', 'rule').concat(uci.sections('network', 'rule6')).forEach((s) => out.push({ type: 'pbr', sub: _('Policy-Based Route'),
			name: s.name || _('Lookup table %s').format(s.lookup || '-'), enabled: s.disabled != '1', action: _('Route'), proto: s.ipproto || _('All'),
			srcZone: '', src: list(s.src), dstZone: '', dst: list(s.dest), dport: list(s.dest_port), iface: one(s.in || s.out ? data.netLabel(s.in || s.out) : ''),
			open: go('admin/network/routes') }));

		uci.sections('network', 'route').concat(uci.sections('network', 'route6')).forEach((s) => {
			const dst = s.target ? (s.netmask && s.target.indexOf('/') < 0 ? `${s.target}/${set.mask2bits(s.netmask)}` : s.target) : _('Any');

			out.push({ type: 'route', sub: _('Static Route'), name: dst, enabled: s.disabled != '1', action: _('Route'),
				proto: _('All'), srcZone: '', src: [], dstZone: '', dst: [ dst ], dport: [], iface: one(s.interface ? data.netLabel(s.interface) : ''),
				open: () => location.href = `${L.url('admin/settings/policy/routing')}#route=${encodeURIComponent(s['.name'])}` });
		});

		return out;
	},

	/* the values a row offers to a filter; Source/Destination: zone, then addresses or Any */
	vals(r, k) {
		const ends = (z, a) => (z && z != _('Any') ? [ `z:${z}` ] : []).concat(a.length ? a.map((x) => `a:${x}`) : [ '*' ]);

		return k == 'src' ? ends(r.srcZone, r.src) : k == 'dst' ? ends(r.dstZone, r.dst) : k == 'iface' ? r.iface : r[k] ? [ r[k] ] : [];
	},

	/* a device's address by its name: as somebody set it, else as it gave it */
	who(a) {
		const h = data.MAC.test(a) && uci.sections('dhcp', 'host').find((h) => h.name && list(h.mac).some((m) => m.toLowerCase() == a.toLowerCase()));

		const name = h?.name ?? (data.MAC.test(a) && this.leases.find((l) => l.macaddr?.toLowerCase() == a.toLowerCase())?.hostname);

		return name ? [ name, a ] : [ a ];
	},

	list() {
		const all = this.rows(), kinds = TYPES.map(([ k ]) => k);

		dom.content(this.defText, [ _('View Default Policies (%d)').format(all.filter((r) => r.builtin).length) ]);

		/* in the order of the types, what the router makes by itself last */
		const rows = this.filter.apply(all.filter((r) => this.defs || !r.builtin)).map((r, i) => [ r, i ])
			.sort(([ a, i ], [ b, j ]) => !!a.builtin - !!b.builtin || kinds.indexOf(a.type) - kinds.indexOf(b.type) || i - j).map(([ r ]) => r);
		const [ shown, foot ] = fw.pager(rows, this.pg, () => this.list(), cui.SIZES[0]);
		const many = (a) => a.length ? set.few(a.map((x) => this.who(x))) : _('Any');

		dom.content(this.main, [
			this.hits && this.uncounted ? cui.note(_('The router did not answer how often the policies matched.')) : '',
			set.table([
				[ _('Name'), (r) => E('span', { 'class': `u-pt-name${r.enabled ? '' : ' u-muted'}`, 'data-tip': r.enabled ? null : _('Disabled') }, [ r.name ]) ],
				[ _('Policy Type'), (r) => r.sub ],
				[ _('Action'), (r) => r.action ],
				[ _('Protocol'), (r) => r.proto || '-' ],
				[ _('Src. Zone'), (r) => r.srcZone || '-' ],
				[ _('Source'), (r) => r.type == 'dns' ? '-' : many(r.src) ],
				[ _('Dst. Zone'), (r) => r.dstZone || '-' ],
				[ _('Destination'), (r) => many(r.dst) ],
				[ _('Dst. Port'), (r) => r.type == 'dns' ? '-' : r.dport.join(', ') || _('Any') ],
				[ _('Interface'), (r) => r.iface.length ? r.iface.join(', ') : '-' ],
				...(this.hits ? [ [ _('Hits'), (r) => { const n = this.hit(r, all); return n == null ? '-' : E('span', { 'data-tip': n.toLocaleString() }, [ data.fmtCount(n) ]); } ] ] : [])
			], shown, (r) => r.open(), _('No matching policies.')),
			foot,
			set.links([ [ _('Zones'), L.url('admin/settings/policy/zones') ], [ _('Manage'), L.url('admin/network/firewall/rules') ] ])
		]);
	},

	/* 11.1's Create New Policy: pick the kind first */
	create() {
		const back = () => this.list();
		const pick = (icon, label, fn) => E('button', { 'type': 'button', 'class': 'btn', 'click': () => { ui.hideModal(); fn(); } }, [ cui.icon(icon), label ]);

		ui.showModal(_('Create New Policy'), [
			E('div', { 'class': 'u-pt-kinds' }, [
				pick('shield', _('Firewall Policy'), () => fw.editRule(this.root, this.m, null, null, back)),
				pick('external-link', _('Port Forward'), () => this.editFwd(null)),
				pick('globe', _('DNS Record'), () => this.editDns(null)),
				pick('route', _('Static Route'), () => location.href = `${L.url('admin/settings/policy/routing')}#new`),
				pick('arrow-down-up', _('NAT Rule (LuCI)'), () => location.href = L.url('admin/network/firewall/snats'))
			]),
			E('div', { 'class': 'right' }, [ E('button', { 'type': 'button', 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]) ])
		]);
	},

	host(s, title, f, save, remove) {
		cui.drawer(title, (close) => set.editor({
			title, creating: !s, applyLabel: !s ? _('Add') : null, form: f,
			back: () => { close(); this.list(); },
			saved: () => { close(); this.list(); },
			save, remove, removeLabel: _('Remove Policy')
		}));
	},

	/* a DNS host record (dnsmasq "domain": name -> address) */
	editDns(s) {
		const f = new set.Form();

		f.input('name', _('Domain Name'), s?.name || '', { placeholder: 'nas.lan', validate: (v) => /^[a-zA-Z0-9]([a-zA-Z0-9.-]*[a-zA-Z0-9])?$/.test(v) ? null : _('Enter a host name.') });
		f.input('ip', _('IP Address'), s?.ip || '', { placeholder: '192.168.1.20', validate: (v) => data.isIp(v) ? null : _('Enter an IPv4 or IPv6 address.') });

		this.host(s, s ? s.name : _('Create DNS Record'), f, (v) => {
			const sid = s ? s['.name'] : uci.add('dhcp', 'domain');

			set.put('dhcp', sid, 'name', v.name);
			set.put('dhcp', sid, 'ip', v.ip);
		}, s ? () => uci.remove('dhcp', s['.name']) : null);
	},

	/*
	 * The port-forward editor in the drawer, in the 10.6 policy order:
	 * Name, Source Zone (any or IP) with its port, Action, Destination
	 * (forward IP and port), then IP version and protocol. Values fw4's DNAT
	 * cannot match are shown disabled.
	 */
	editFwd(s) {
		const f = new set.Form();
		const zones = this.m.zones().map((z) => [ z.name, data.netLabel(z.name) ]);
		const NA = true;

		f.input('name', _('Name'), s?.name || '', { validate: (v) => v ? null : _('Enter a name.') });
		f.check('enabled', _('Enabled'), s ? on(s) : true);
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
		f.radios('family', _('IP Version'), 'ipv4', [ [ 'any', _('Both'), NA ], [ 'ipv4', 'IPv4' ], [ 'ipv6', 'IPv6', NA ] ], { help: _('Port forwarding (DNAT) applies to IPv4.') });
		f.radios('proto', _('Protocol'), s ? fw.protoKey(s) : fw.PROTO_DEFAULT, FWD_PROTO);
		f.fold();
		f.select('dest', _('Destination Zone'), s ? (s.dest ?? '') : 'lan', [ [ '', _('Automatic') ] ].concat(zones), { adv: true });

		this.host(s, s ? (s.name || _('Port Forward')) : _('Create New Port Forward'), f, (v) => {
			const sid = s ? s['.name'] : uci.add('firewall', 'redirect');
			const put = (k, val) => set.put('firewall', sid, k, val);

			put('name', v.name);
			put('enabled', v.enabled ? (s?.enabled == '1' ? '1' : null) : '0');
			put('target', s && !s.target ? null : 'DNAT');
			put('src', v.src);
			put('dest', v.dest || null);
			put('proto', fw.protoVal(s, v.proto));
			put('src_dport', v.src_dport);
			put('dest_ip', v.dest_ip);
			put('dest_port', v.dest_port);
			put('src_ip', v.src_kind == 'ip' ? v.src_ip.split(/\s+/).filter(Boolean) : []);

			if (!s) put('family', 'ipv4');
		}, s ? () => uci.remove('firewall', s['.name']) : null);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
