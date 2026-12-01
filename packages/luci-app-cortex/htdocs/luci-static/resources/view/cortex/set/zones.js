'use strict';
'require view';
'require dom';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.fw as fw';

/*
 * Settings > Policy Engine > Zones: the fw4 zones with UniFi-style names,
 * the zone matrix (source x destination, with the router as "Gateway") and
 * the policies of the selected pair. Edits are staged as UCI changes.
 * Licensed to the public under the Apache License 2.0.
 */

return view.extend({
	load() {
		return fw.load();
	},

	render(m) {
		this.m = m;
		const pair = fw.readPair(m, location.hash);
		this.pair = pair.every(Boolean) ? pair : null;
		this.f = {};
		this.root = E('div', { 'class': 'u-set' });
		this.list();

		return this.root;
	},

	pick(src, dest) {
		this.pair = src && dest ? [ src, dest ] : null;
		history.replaceState(history.state, '', location.pathname + location.search + fw.pairHash(src, dest));
		this.draw();
	},

	list() {
		const m = this.m;
		const rows = m.order().map((n) => n == fw.GW ? { gw: true, name: n } : m.zone(n));

		this.matrixBox = E('div');
		this.pairBox = E('div');
		this.tableBox = E('div');

		dom.content(this.root, [
			set.box(null, null, [
				set.table([
					[ _('Zone Name'), (z) => E('strong', {}, [ m.label(z.name), z.gw || m.builtin(z.name) ?
						E('span', { 'class': 'u-lock', 'data-tip': z.gw ? _('The router itself; set by the global defaults') : _('Built-in zone') }, [ data.icon('lock') ]) : '' ]) ],
					[ _('Networks / Interfaces'), (z) => z.gw ? '-' : (m.nets(z).length ? E('span', { 'class': 'u-chips-ro' }, m.nets(z).map((n) => set.chip(n.toUpperCase(), 'off'))) : '-') ]
				], rows, (z) => z.gw ? null : fw.editZone(this.root, m, z, () => this.list())),
				set.links([ [ _('Create Zone'), () => fw.editZone(this.root, m, null, () => this.list()) ] ]),
				E('div', { 'class': 'u-zm-title' }, [ data.icon('grid-2x2'), E('span', {}, [ E('strong', {}, [ _('Zone Matrix') ]), ' ', E('span', { 'class': 'u-muted' }, [ _('(Click on any zone pair to filter the firewall policies below)') ]) ]) ]),
				this.matrixBox,
				this.pairBox,
				this.tableBox
			]),
			set.links([ [ _('Zones (LuCI)'), L.url('admin/network/firewall/zones') ] ])
		]);

		this.draw();
	},

	draw() {
		const m = this.m;
		const p = this.pair;

		dom.content(this.matrixBox, fw.matrix(m, { sel: p, pick: (s, d) => this.pick(s, d) }));
		dom.content(this.pairBox, p ? E('div', { 'class': 'u-pairh' }, [
			E('strong', {}, [ `${m.label(p[0])} → ${m.label(p[1])}` ]),
			set.links([ [ _('Clear zone filter'), () => this.pick(null, null) ] ]),
			E('details', { 'class': 'u-hw-details' }, [ E('summary', {}, [ _('Default policy for new connections') ]),
				fw.pairForm(m, p[0], p[1], () => this.draw()) ])
		]) : '');
		dom.content(this.tableBox, [
			fw.filters(this.f, () => this.draw()),
			fw.table(m, { pair: p, f: this.f, reorder: this.reorder, redraw: () => this.draw(), edit: (r) => this.edit(r) }),
			set.links([
				[ _('Create Policy'), () => fw.editRule(this.root, m, null, p ? { src: p[0], dest: p[1] } : null, () => this.list()) ],
				[ _('Firewall Policies'), L.url('admin/settings/policy/policies') + (p ? fw.pairHash(...p) : '') ],
				[ this.reorder ? _('Done') : _('Reorder'), () => { this.reorder = !this.reorder; this.draw(); } ]
			])
		]);
	},

	edit(r) {
		if (r.kind == 'rule')
			return fw.editRule(this.root, this.m, r.s, null, () => this.list());

		if (r.kind == 'redirect')
			return location.href = L.url('admin/settings/security');

		this.pick(r.src, r.dest);
		this.pairBox.scrollIntoView({ block: 'center', behavior: 'smooth' });
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
