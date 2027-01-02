'use strict';
'require baseclass';
'require cortex.dom as dom';
'require cortex.data as data';
'require cortex.ui as cui';
'require cortex.filterbox as fb';
'require cortex.e as E';

/*
 * The filter column beside a table of the settings (Policy Table, Routing
 * Table): a search, Create New, one type out of several, then a list of values
 * for each facet. It is made once and only changes its numbers, so nobody
 * loses the cursor when the table is new. On a phone it is folded.
 * Licensed to the public under the Apache License 2.0.
 */

/* o: { id, search, create: [ label, fn ], extra: node below it, title: of the types or null, types: [ [ key, label ] ],
 * facets: [ [ key, title ] ], vals(row, key) -> [ value ], name(key, value) -> { label, cap }, order(a, b) of values,
 * text(row) -> what the search looks at, redraw() } */
return baseclass.extend({
	SideFilter: baseclass.extend({
		__init__(o) {
			Object.assign(this, { o, type: o.types[0][0], sel: {}, q: '', opts: {} });
			const changed = () => o.redraw(true);

			this.radios = o.types.map(([ k ]) => E('input', { 'type': 'radio', 'name': `u-${o.id}-type`, 'change': () => { this.type = k; changed(); } }));
			this.counts = o.types.map(([ , t ]) => E('span', {}, [ t ]));
			const types = E('div', { 'class': 'u-pt-types', 'role': 'radiogroup', 'aria-label': o.title || _('Type') }, o.types.map((t, i) => E('label', { 'class': 'u-check' }, [ this.radios[i], this.counts[i] ])));

			this.boxes = o.facets.map(([ k, title ]) => {
				const sel = this.sel[k] = new Set();
				const box = new fb.FilterBox({ title, options: () => this.opts[k] || [], values: () => [ ...sel ],
					pick: (v, add) => { v.forEach((x) => add ? sel.add(x) : sel.delete(x)); changed(); } });

				return { k, box, node: cui.group(`${o.id}-${k}`, title, [ box.node ]) };
			});
			this.clear = E('button', { 'type': 'button', 'class': 'u-link u-pt-clear', 'click': () => { Object.values(this.sel).forEach((s) => s.clear()); changed(); } }, [ _('Clear Filters') ]);
			this.fold = E('button', { 'type': 'button', 'class': 'btn u-pt-fold', 'aria-expanded': 'false', 'click': () =>
				this.fold.setAttribute('aria-expanded', String(this.node.classList.toggle('open'))) });
			this.node = E('div', { 'class': 'u-pt-side' }, [
				cui.search(o.search, (q) => { this.q = q; changed(); }),
				E('button', { 'type': 'button', 'class': 'btn u-pt-new', 'click': o.create[1] }, [ o.create[0] ]),
				this.fold,
				E('div', { 'class': 'u-pt-filters' }, [ o.extra || '', o.title ? cui.group(`${o.id}-type`, o.title, types) : types, ...this.boxes.map((b) => b.node), this.clear ])
			]);
		},

		/* the rows that pass, and the numbers beside every choice */
		apply(all) {
			const { types, facets, vals, name, order, text } = this.o, first = types[0][0];
			const n = (t) => t == first ? all.length : all.filter((r) => r.type == t).length;

			if (!n(this.type)) this.type = first;
			types.forEach(([ k, t ], i) => {
				this.radios[i].checked = this.type == k;
				this.radios[i].disabled = k != first && !n(k);
				this.counts[i].textContent = `${t} (${n(k)})`;
			});

			const typed = all.filter((r) => (this.type == first || r.type == this.type) && (!this.q || text(r).toLowerCase().includes(this.q)));
			const pass = (r, skip) => facets.every(([ k ]) => k == skip || !this.sel[k].size || vals(r, k).some((v) => this.sel[k].has(v)));

			this.boxes.forEach(({ k, box, node }) => {
				const cnt = new Map([ ...this.sel[k] ].map((v) => [ v, 0 ]));

				typed.filter((r) => pass(r, k)).forEach((r) => new Set(vals(r, k)).forEach((v) => cnt.set(v, (cnt.get(v) || 0) + 1)));
				this.opts[k] = [ ...cnt ].map(([ value, n ]) => ({ value, n, ...name(k, value) })).sort((a, b) => order(a, b, k));
				node.hidden = !cnt.size;
				box.draw();
			});

			const used = Object.values(this.sel).reduce((a, s) => a + s.size, 0);
			this.clear.disabled = !used;
			dom.content(this.fold, [ data.icon('list-filter'), used ? _('Filters (%d)').format(used) : _('Filters') ]);

			return typed.filter((r) => pass(r));
		}
	})
});
