'use strict';
'require view';
'require cortex.dom as dom';
'require uci';
'require cortex.modal as ui';
'require cortex.set as set';
'require cortex.renew as renew';
'require cortex.data as data';
'require cortex.ui as cui';
'require cortex.netlists as lists';
'require cortex.e as E';

/*
 * Settings > Policy Engine > Objects: named groups of devices (MAC
 * addresses), IP addresses or networks, kept as fw4 ipset sections. An
 * object can be kept from the Internet, always or at set times: that is a
 * firewall policy of its own, which the Policy Table lists too. Any other
 * policy can match an object as its source or destination.
 * Licensed to the public under the Apache License 2.0.
 */

const { KINDS, KNAME, kindOf } = lists;
const list = data.splitList;
/* members: a MAC, an IPv4 address or an IPv4 network (prefix 0-32) */
const NET = { test: (v) => /^[^/]+\/([0-9]|[12][0-9]|3[0-2])$/.test(v) && data.IP4.test(v.split('/')[0]) };
const MEMBER = { mac: data.MAC, ip: data.IP4, net: NET };

return view.extend({
	load() {
		return Promise.all([ set.useStyles(), uci.load([ 'firewall', 'network' ]), set.leases() ]);
	},

	render([ , , leases ]) {
		const take = (r) => { this.leases = (r?.dhcp_leases || []).filter((l) => l.macaddr); };

		take(leases);
		this.root = E('div', { 'class': 'u-set u-grid' });
		this.list();
		renew.page(this, { on: 'clients', draw: this.list, uci: [ 'firewall', 'network' ], load: () => set.leases().then(take) });
		if (location.hash == '#new') this.edit(null);

		return this.root;
	},

	/* the other policies that match the object */
	users(s) {
		const own = lists.offline(s);

		return uci.sections('firewall', 'rule').filter((r) => r['.name'] != own?.['.name'] && String(L.toArray(r.ipset)[0] || '').replace(/^!/, '').split(/\s+/)[0] == s.name);
	},

	about() {
		const node = (icon, name, text) => E('div', { 'class': 'u-rd-n' }, [ data.icon(icon), E('strong', {}, [ name ]), E('span', {}, [ text ]) ]);

		return set.box(_('Object Manager'), null, [
			E('p', { 'class': 'u-zd-t' }, [ _('An object gives several devices, addresses or networks one name. Keep it from the Internet here, or pick it as the source or destination of a policy.') ]),
			E('div', { 'class': 'u-rd' }, [ node('box', _('Object'), _('Devices, addresses, networks')), E('div', { 'class': 'u-rd-l' }, [ E('span', {}, [ _('Creates Policies') ]) ]),
				node('list-checks', _('Policy Table'), _('Block, allow, schedule')) ])
		], null, 'objects-about');
	},

	list() {
		const sets = uci.sections('firewall', 'ipset');

		dom.content(this.root, [
			this.about(),
			set.box(null, null, [
				set.table([
					[ _('Name'), (s) => E('strong', {}, [ s.name || s['.name'] ]), set.W.m ],
					[ _('Type'), (s) => KNAME[kindOf(s)], set.W.s ],
					[ _('Members'), (s) => lists.values(s, this.leases, 3), set.W.xl ],
					[ _('Internet'), (s) => { const r = lists.offline(s); return !r || r.enabled == '0' ? _('Allowed') : r.start_time || r.stop_time || r.weekdays ? _('Blocked at set times') : _('Blocked'); }, set.W.s ],
					[ _('Used By'), (s) => set.long(this.users(s).map((r) => r.name || r['.name']).join(', ')), set.W.m ],
					[ _('Status'), (s) => set.status(s.enabled != '0'), set.W.xs ]
				], sets, (s) => this.edit(s), _('No objects yet. Create one to treat several devices, addresses or networks as one.')),
				set.links([ [ _('Create New Object'), () => this.edit(null) ], [ _('Policy Table'), L.url('admin/settings/policy/table') ] ])
			])
		]);
	},

	/* the policy editor's fields for a schedule (cortex/fw.js) load when somebody opens an object */
	edit(s) {
		return L.require('cortex.fw').then((fw) => this.form(s, fw)).catch((e) => { console.warn(e); ui.addNotification(null, E('p', {}, [ _('The router did not answer. Reload this page to try again.') ]), 'danger'); });
	},

	form(s, fw) {
		const f = new set.Form(), own = s ? lists.offline(s) : null;
		const kind = s ? kindOf(s) : 'mac';
		const ent = list(s?.entry);
		const nets = set.lans().map((i) => set.subnet(i)).filter(Boolean);
		const known = { mac: this.leases.map((l) => [ l.macaddr.toLowerCase(), `${l.hostname || l.ipaddr} (${l.macaddr.toLowerCase()})` ]),
			ip: this.leases.map((l) => [ l.ipaddr, `${l.hostname || l.macaddr} (${l.ipaddr})` ]), net: nets.map((n) => [ n, n ]) };
		const pick = (k) => ent.filter((x) => known[k].some(([ v ]) => v == x.toLowerCase() || v == x));
		const others = (k) => ent.filter((x) => pick(k).indexOf(x) < 0);
		const used = s ? this.users(s).length : 0;

		f.input('name', _('Name'), s?.name || '', { validate: (v) => !/^[a-zA-Z0-9_]{1,31}$/.test(v) ? _('Use 1-31 letters, digits or underscores.')
			: uci.sections('firewall', 'ipset').some((x) => x.name == v && x['.name'] != s?.['.name']) ? _('This name is taken.')
			: s && used && v != s.name ? _('Policies match this object by name; rename it there first.') : null });
		f.radios('kind', _('Type'), kind, KINDS.map(([ k, t ]) => [ k, t, s && k != kind ]),
			{ help: s ? _('The type of an existing object stays as created.') : null });

		KINDS.forEach(([ k ]) => {
			if (known[k].length)
				f.multi(`pick_${k}`, k == 'mac' ? _('Clients') : k == 'net' ? _('Networks') : _('Known Addresses'), k == kind ? pick(k).map((x) => x.toLowerCase()) : [],
					known[k], { show: (v) => v.kind == k });
			f.input(`more_${k}`, known[k].length ? _('Others') : _('Members'), k == kind ? others(k).join(' ') : '', { show: (v) => v.kind == k,
				placeholder: { mac: '02:00:00:00:00:01', ip: '192.168.1.20', net: '10.0.0.0/8' }[k],
				validate: (v, a) => a.kind != k || list(v).every((x) => MEMBER[k].test(x)) ? null : _('Separate entries with spaces.') });
		});
		f.radios('net', _('Internet'), own && own.enabled != '0' ? 'no' : 'yes', [ [ 'yes', _('Allowed') ], [ 'no', _('No Internet') ] ], { helpPopover: true,
			help: _('No Internet makes a policy that refuses what these devices send to the Internet. The home network stays open to them. Connections that are open already go on until they end.') });
		const saveSched = fw.sched(f, own, (v) => v.net == 'no');
		f.check('enabled', _('Enabled'), s ? s.enabled != '0' : true);

		cui.drawer(s ? s.name : _('Create New Object'), (close) => set.editor({
			title: s ? s.name : _('Create New Object'), creating: !s, applyLabel: !s ? _('Add') : null, form: f,
			back: () => { close(); this.list(); },
			saved: () => { close(); this.list(); },
			save: (v) => {
				const sid = s ? s['.name'] : uci.add('firewall', 'ipset');
				const entries = (v[`pick_${v.kind}`] || []).concat(list(v[`more_${v.kind}`]));
				const put = (k, x) => set.put('firewall', sid, k, x);

				if (!entries.length && !s?.loadfile)
					throw new Error(_('Add at least one member.'));

				put('name', v.name);
				/* keep the stored spelling of unchanged members (MAC case) */
				const kept = entries.map((x) => ent.filter((e) => e.toLowerCase() == x.toLowerCase())[0] || x);

				put('entry', kept.length == ent.length && kept.every((x) => ent.indexOf(x) >= 0) ? ent : kept);
				put('enabled', v.enabled ? (s?.enabled == '1' ? '1' : null) : '0');

				/* its own policy: made, changed and taken away with the choice above */
				const old = own?.['.name'];

				if (v.net == 'no') {
					const rid = old ?? uci.add('firewall', 'rule'), rule = (k, x) => set.put('firewall', rid, k, x);

					if (!old) Object.entries(lists.OFFLINE).forEach(([ k, x ]) => rule(k, x));
					rule('name', _('%s: No Internet').format(v.name));
					rule('ipset', `${v.name} src`);
					rule('enabled', v.enabled ? null : '0');
					saveSched(rule, v);
				}
				else if (old) uci.remove('firewall', old);

				if (!s) {
					put('match', [ `src_${v.kind}` ]);
					if (v.kind != 'mac') put('family', 'ipv4');
				}
			},
			remove: s && !used ? () => { if (own) uci.remove('firewall', own['.name']); uci.remove('firewall', s['.name']); } : null,
			removeLabel: _('Remove Object')
		}));
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
