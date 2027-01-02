'use strict';
'require view';
'require cortex.dom as dom';
'require fs';
'require uci';
'require cortex.set as set';
'require cortex.data as data';
'require cortex.renew as renew';
'require cortex.ui as cui';
'require cortex.fw as fw';
'require cortex.sidefilter as sf';
'require cortex.e as E';

/*
 * Settings > Policy Engine > Routing Table (UniFi Network 11.1): the routes
 * the kernel holds, read like LuCI's Status › Routing does (ip route show
 * table all; without that, netifd's interface dump), typed Connected,
 * Static, Policy Based or VPN, with filters by type, IP version, interface
 * and state. Static routes configured but not installed are listed too.
 * Create New Route stages a network route / route6 section. BGP and OSPF
 * need a routing daemon this firmware does not ship. Licensed to the
 * public under the Apache License 2.0.
 */

/* routes through these count as VPN routes: set.VPN_PROTO. GRE and VXLAN
   are plain tunnels, not VPNs (owner, 2026-12-08). */
const VPN = set.VPN_PROTO;
const REFUSE = /^(unreachable|blackhole|prohibit|throw)$/;
const SKIP = /^(local|broadcast|anycast|multicast|nat)$/;
const TYPES = [ [ 'all', _('All Routes') ], [ 'connected', _('Connected') ], [ 'dhcp', _('DHCP') ], [ 'static', _('Static') ], [ 'pbr', _('Policy Based') ], [ 'vpn', _('VPN') ] ];
const TNAME = Object.fromEntries(TYPES);
const FACETS = [ [ 'fam', _('IP Version') ], [ 'dest', _('Destination') ], [ 'via', _('Next Hop') ], [ 'iface', _('Interface') ], [ 'state', _('Route State') ] ];

const v6 = (a) => String(a).indexOf(':') >= 0;
const norm = (d) => d == 'default' ? null : d.indexOf('/') >= 0 ? d : `${d}/${v6(d) ? 128 : 32}`;

/* "a.b.c.d" + 24 -> "a.b.c.0/24" (IPv4 only; IPv6 as given) */
function net(addr, mask) {
	if (v6(addr)) return `${addr}/${mask}`;

	const n = data.ip2n(addr);

	return n == null ? `${addr}/${mask}` : `${data.n2ip(data.netOf(n, mask))}/${mask}`;
}

/* a UCI static route's destination as the kernel shows it */
function target(s) {
	const fam6 = s['.type'] == 'route6';
	const t = s.target || (fam6 ? '::/0' : '0.0.0.0/0');

	return t.indexOf('/') >= 0 ? t : s.netmask ? `${t}/${set.mask2bits(s.netmask)}` : `${t}/${fam6 ? 128 : 32}`;
}

return view.extend({
	load() {
		return Promise.all([ set.useStyles(), uci.load([ 'network', 'firewall' ]), ...this.ask() ]);
	},

	/* the interfaces, and the kernel's routes */
	ask() {
		const ip = (f) => L.resolveDefault(fs.exec('/sbin/ip', [ f, 'route', 'show', 'table', 'all' ]), null).then((r) => r?.code === 0 && r.stdout ? r.stdout : null);

		return [ set.ifaces(), ip('-4'), ip('-6') ];
	},

	take([ ifaces, r4, r6 ]) {
		this.ifaces = ifaces || [];
		this.live = r4 != null || r6 != null ? this.parse(r4 || '', false).concat(this.parse(r6 || '', true)) : this.fromDump();
	},

	render([ , , ...routes ]) {
		this.take(routes);
		this.pg = {};
		this.main = E('div', { 'class': 'u-pt-main' });
		this.filter = new sf.SideFilter({ id: 'rt', search: _('Search Routing Table'), create: [ _('Create New Route'), () => this.edit(null) ], types: TYPES, facets: FACETS, vals: this.vals,
			name: (k, v) => ({ label: v }), order: (a, b) => v6(a.label) - v6(b.label) || a.label.localeCompare(b.label, undefined, { numeric: true }),
			text: (r) => [ r.dest, r.via, r.iface, TNAME[r.type], r.desc ].join(' '), redraw: () => { this.pg.page = 0; this.list(); } });
		this.root = E('div', { 'class': 'u-set u-full u-pt' }, [ this.filter.node, this.main ]);
		this.list();
		renew.page(this, { on: 'net wans', draw: this.list, keep: () => true, uci: [ 'network', 'firewall' ], load: () => Promise.all(this.ask()).then((r) => { this.take(r); this.list(); }) });

		const h = location.hash;
		const sid = /^#route=(.+)$/.exec(h);

		if (h == '#new' || sid) {
			history.replaceState(null, '', location.pathname);
			this.edit(sid ? uci.get('network', decodeURIComponent(sid[1])) : null);
		}

		return this.root;
	},

	/* `ip route show table all` -> [{ dest, via, dev, table, metric, proto }] */
	parse(text, six) {
		return text.split('\n').map((l) => l.trim().split(/\s+/)).filter((t) => t[0] && !SKIP.test(t[0])).map((t) => {
			/* "unreachable 2001:db8::/56 ...": a route that refuses */
			const refuse = REFUSE.test(t[0]);
			if (refuse || t[0] == 'unicast') t.shift();

			const r = { dest: t[0], refuse };

			for (let i = 1; i < t.length - 1; i++)
				if (/^(via|dev|table|metric|proto|from)$/.test(t[i])) r[t[i]] = t[++i];

			r.dest = r.dest == 'default' ? (six ? '::/0' : '0.0.0.0/0') : norm(r.dest);

			return r;
		}).filter((r) => r.dev && r.table != 'local' && !/^(fe80::\/64|ff00::\/8)$/.test(r.dest));
	},

	/* netifd's view: the subnets and the routes of the interfaces that are up */
	fromDump() {
		const out = [];

		this.ifaces.filter((i) => i.up && i.interface != 'loopback').forEach((i) => {
			const dev = i.l3_device || i.device;

			(i['ipv4-address'] || []).concat(i['ipv6-address'] || []).forEach((a) => a.mask && out.push({ dest: net(a.address, a.mask), dev, proto: 'kernel' }));
			(i.route || []).forEach((r) => out.push({ dest: `${r.target}/${r.mask}`, via: /^(0\.0\.0\.0|::)$/.test(r.nexthop) ? null : r.nexthop, dev, metric: r.metric, table: r.table }));
		});

		return out;
	},

	ifOf(dev) {
		return this.ifaces.filter((i) => i.l3_device == dev || i.device == dev)[0];
	},

	rows() {
		const statics = uci.sections('network', 'route').concat(uci.sections('network', 'route6'));
		const seen = new Set();
		const rows = this.live.map((r) => {
			const ifc = this.ifOf(r.dev);
			const st = statics.filter((s) => target(s) == r.dest && (!s.interface || s.interface == ifc?.interface))[0];

			if (st) seen.add(st['.name']);

			/* a route in a table of its own: policy based */
			const pbr = !data.isMainTable(r.table);

			return { dest: r.dest, via: r.via || '', iface: r.refuse ? '' : ifc ? data.netLabel(ifc.interface) : data.devName(r.dev), metric: r.metric || '', s: st, installed: true,
				type: st ? 'static' : VPN.test(ifc?.proto || '') ? 'vpn' : pbr ? 'pbr' : r.via && /^dhcp/.test(ifc?.proto || '') ? 'dhcp' : 'connected',
				desc: st?.name || (r.refuse ? _('Refused: no network uses these addresses') : pbr ? _('Table %s').format(r.table) : '') };
		});

		statics.filter((s) => !seen.has(s['.name'])).forEach((s) => rows.push({ dest: target(s), via: s.gateway || '', iface: data.netLabel(s.interface || ''),
			metric: s.metric || '', s, installed: false, type: 'static', desc: s.disabled == '1' ? _('Disabled') : _('Interface down') }));

		return rows;
	},

	vals(r, k) {
		const v = k == 'fam' ? v6(r.dest) ? 'IPv6' : 'IPv4' : k == 'state' ? r.installed ? _('Installed') : _('Not Installed') : r[k];

		return v ? [ v ] : [];
	},

	/* where traffic comes in, who decides, and where it goes */
	about() {
		const node = (icon, name, text) => E('div', { 'class': 'u-rd-n' }, [ data.icon(icon), E('strong', {}, [ name ]), E('span', {}, [ text ]) ]);
		const way = (t) => E('div', { 'class': 'u-rd-l' }, [ E('span', {}, [ t ]) ]);
		const names = (l) => [ ...new Set(l.map((s) => data.netLabel(s['.name']))) ].join(', ') || '-';

		return set.box(_('Routing'), null, [
			E('p', { 'class': 'u-zd-t' }, [ _('The router looks up every destination in this table and takes the line that fits it best. Most lines come from the connections, networks and VPNs by themselves.') ]),
			E('div', { 'class': 'u-rd' }, [ node('globe', _('Internet'), names(set.wans())), way(_('Default Route')),
				node('router', _('Gateway'), _('Routes traffic between networks')), way(_('Internal Routes')), node('network', _('Internal Networks'), names(set.lans())) ])
		], null, 'routing-about');
	},

	list() {
		const rows = this.filter.apply(this.rows()).sort((a, b) => v6(a.dest) - v6(b.dest) || a.dest.localeCompare(b.dest, undefined, { numeric: true }));
		const [ shown, foot ] = fw.pager(rows, this.pg, () => this.list(), cui.SIZES[0]);

		dom.content(this.main, [
			this.about(),
			set.table([
				[ _('Destination'), (r) => E('span', { 'class': r.installed ? null : 'u-muted' }, [ r.dest ]) ],
				[ _('Next Hop'), (r) => r.via || '-' ],
				[ _('Interface'), (r) => r.iface || '-' ],
				[ _('Type'), (r) => TNAME[r.type] ],
				[ _('Metric'), (r) => String(r.metric || '-') ],
				[ _('Description'), (r) => r.desc || '-' ]
			], shown, (r) => r.s ? this.edit(r.s) : null, _('No matching routes.')),
			foot
		]);
	},

	/* a static route (network route / route6) in the drawer */
	edit(s) {
		const f = new set.Form();
		const ifs = uci.sections('network', 'interface').map((i) => i['.name']).filter((n) => n != 'loopback');
		const old = s ? target(s) : null;
		const vDest = (v) => {
			const m = /^([^/\s]+)\/(\d{1,3})$/.exec(v || '');

			if (!m || !(data.IP4.test(m[1]) ? +m[2] <= 32 : data.isIp6(m[1]) && +m[2] <= 128)) return _('Enter a destination with prefix length, e.g. 10.0.0.0/8.');
			if (s && v6(m[1]) != (s['.type'] == 'route6')) return _('An existing route keeps its IP version.');

			return null;
		};

		f.input('dest', _('Destination'), old || '', { placeholder: '10.20.0.0/16', validate: vDest });
		f.input('via', _('Next Hop'), s?.gateway || '', { placeholder: _('none (on-link)'),
			validate: (v, a) => !v || (v6(a.dest) ? data.isIp6(v) : data.IP4.test(v)) ? null : _('A gateway address of the same IP version.') });
		f.select('iface', _('Interface'), s?.interface || 'wan', ifs.map((n) => [ n, data.netLabel(n) ]));
		f.input('metric', _('Metric'), s?.metric || '', { placeholder: '0', validate: (v) => !v || /^\d{1,9}$/.test(v) ? null : _('A number.') });
		f.check('enabled', _('Enabled'), s ? s.disabled != '1' : true);

		cui.drawer(s ? old : _('Create New Route'), (close) => set.editor({
			title: s ? old : _('Create New Route'), creating: !s, applyLabel: !s ? _('Add') : null, form: f,
			back: () => { close(); this.list(); },
			saved: () => { close(); this.list(); },
			save: (v) => {
				const sid = s ? s['.name'] : uci.add('network', v6(v.dest) ? 'route6' : 'route');
				const put = (k, x) => set.put('network', sid, k, x);

				if (v.dest != old) {
					put('target', v.dest);
					put('netmask', null);
				}

				put('gateway', v.via);
				put('interface', v.iface);
				put('metric', v.metric);
				put('disabled', v.enabled ? (s?.disabled == '1' ? null : s?.disabled ?? null) : '1');
			},
			remove: s ? () => uci.remove('network', s['.name']) : null,
			removeLabel: _('Remove Route')
		}));
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
