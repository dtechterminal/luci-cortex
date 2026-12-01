'use strict';
'require view';
'require dom';
'require cortex.set as set';
'require cortex.fw as fw';

/*
 * Settings > Policy Engine > Firewall Policies: every fw4 rule in order,
 * port forwards (read-only, edited under Firewall & Security) and the
 * built-in zone policies, with a zone-pair filter and reordering. Edits are
 * staged as UCI changes. Licensed to the public under the Apache License 2.0.
 */

return view.extend({
	load() {
		return fw.load();
	},

	render(m) {
		this.m = m;
		this.f = {};
		[ this.src, this.dest ] = fw.readPair(m, location.hash);
		this.root = E('div', { 'class': 'u-set' });
		this.list();

		return this.root;
	},

	list() {
		this.body = E('div');

		const m = this.m;
		const zs = [ [ '', _('All') ] ].concat(m.order().map((n) => [ n, m.label(n) ]));
		const sel = (k, label) => E('label', { 'class': 'u-pzsel' }, [ E('span', {}, [ label ]),
			E('select', { 'class': 'cbi-input-select', 'change': (ev) => {
				this[k] = ev.target.value;
				history.replaceState(history.state, '', location.pathname + location.search + fw.pairHash(this.src, this.dest));
				this.draw();
			} },
				zs.map(([ v, t ]) => E('option', { 'value': v, 'selected': this[k] == v ? '' : null }, [ t ]))) ]);

		dom.content(this.root, [
			set.box(null, null, [
				E('div', { 'class': 'u-ptools' }, [ sel('src', _('Source Zone')), sel('dest', _('Destination Zone')) ]),
				this.body
			]),
			set.links([ [ _('Port Forwarding'), L.url('admin/settings/security') ], [ _('Traffic Rules (LuCI)'), L.url('admin/network/firewall/rules') ] ])
		]);

		this.draw();
	},

	draw() {
		const m = this.m;
		const side = (z, want) => !want || z == want || (z == fw.ANY && want != fw.GW);
		const pair = this.src || this.dest ? [ this.src || 'lan', this.dest || 'wan' ] : null;

		dom.content(this.body, [
			fw.filters(this.f, () => this.draw()),
			fw.table(m, { pair: this.src && this.dest ? [ this.src, this.dest ] : null, match: (p) => side(p.src, this.src) && side(p.dest, this.dest),
				f: this.f, reorder: this.reorder, redraw: () => this.draw(), edit: (r) => this.edit(r) }),
			set.links([
				[ _('Zones'), L.url('admin/settings/policy/zones') + (this.src && this.dest ? fw.pairHash(this.src, this.dest) : '') ],
				[ _('Create Policy'), () => fw.editRule(this.root, m, null, pair ? { src: pair[0], dest: pair[1] } : null, () => this.list()) ],
				[ this.reorder ? _('Done') : _('Reorder'), () => { this.reorder = !this.reorder; this.draw(); } ]
			])
		]);
	},

	edit(r) {
		if (r.kind == 'rule')
			return fw.editRule(this.root, this.m, r.s, null, () => this.list());

		if (r.kind == 'redirect')
			return location.href = L.url('admin/settings/security');

		location.href = L.url('admin/settings/policy/zones') + fw.pairHash(r.src, r.dest);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
