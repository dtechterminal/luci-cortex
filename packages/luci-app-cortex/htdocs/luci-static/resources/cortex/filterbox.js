'use strict';
'require baseclass';
'require cortex.dom as dom';
'require cortex.data as data';
'require cortex.ui as cui';
'require cortex.e as E';

/*
 * The list of one filter with a box around it, for a filter column (Flows,
 * Clients). Every name in it comes from the network and may be anything, so
 * it only ever becomes text (children of E() in an array).
 * Licensed to the public under the Apache License 2.0.
 */

const SHOWN = 100;		/* values on show at a time; the search finds the others */
const PLAIN = 8;		/* up to so many need no box around them */

/* One filter: Include or Exclude (with exclude), a search, what is picked, the values.
 * opts: { title, options() -> [ { value, label, n, node, cap (a heading above the first of them) } ], values() -> [ value ],
 * pick([ value ], on), and if it has them: excluded(), exclude(on), typed(text) ->
 * option or null, room([ value ]) -> false when that many are too many } */
const FilterBox = baseclass.extend({
	__init__(opts) {
		this.opts = opts;
		this.query = '';
		this.open = false;

		const name = `fl-x-${FilterBox.n = (FilterBox.n || 0) + 1}`;
		this.modes = [ false, true ].map((not) => E('input', { 'type': 'radio', 'name': name, 'change': () => this.opts.exclude(not) }));
		this.input = E('input', { 'type': 'search', 'placeholder': _('Search'), 'aria-label': _('Search %s').format(opts.title), 'input': (ev) => {
			this.query = ev.target.value.trim();
			this.draw();
			this.list.scrollTop = 0;
		} });
		this.head = E('button', { 'type': 'button', 'class': 'u-fb-sel', 'aria-expanded': 'false', 'click': () => {
			this.open = !this.open;
			this.draw();
		} });
		this.picked = E('div', { 'class': 'u-fb-picked' });
		this.list = E('div', { 'class': 'u-fb-list' });
		this.all = E('button', { 'type': 'button', 'class': 'u-link', 'click': () => this.pickAll() });
		this.search = E('label', { 'class': 'u-search' }, [ data.icon('search'), this.input ]);
		this.foot = E('div', { 'class': 'u-fb-foot' }, [ this.all ]);
		this.node = E('div', { 'class': 'u-fb' }, [
			!opts.exclude ? '' : E('div', { 'class': 'u-fb-mode', 'role': 'radiogroup', 'aria-label': opts.title }, [ _('Include'), _('Exclude') ].map((t, i) =>
				E('label', { 'class': 'u-check' }, [ this.modes[i], E('span', {}, [ t ]) ]))),
			E('div', { 'class': 'u-fb-box' }, [ this.search, this.head, this.picked, this.list, this.foot ])
		]);
	},

	check(o, on) {
		const c = cui.check(o.node?.() ?? E('span', { 'title': o.label }, [ o.label ]), o.n, on, (v) => this.opts.pick([ o.value ], v));

		c.dataset.of = o.label;
		return c;
	},

	/* what the search leaves */
	found() {
		const q = this.query.toLowerCase(), all = this.opts.options();
		const l = q ? all.filter((o) => o.label.toLowerCase().includes(q)) : all;
		const typed = q && !all.some((o) => o.label.toLowerCase() == q) ? this.opts.typed?.(this.query) : null;

		return typed ? [ typed, ...l ] : l;
	},

	pickAll() {
		const on = this.opts.values(), rest = this.found().filter((o) => !on.includes(o.value));

		if (rest.length) this.opts.pick(rest.map((o) => o.value), true);
		else this.opts.pick(on, false);
	},

	draw() {
		const all = this.opts.options(), on = this.opts.values(), l = this.found(), not = !!this.opts.excluded?.();
		const plain = all.length <= PLAIN && !this.query, focus = this.list.contains(document.activeElement) ? document.activeElement.closest('[data-of]')?.dataset.of : null;
		const top = this.list.scrollTop;

		this.node.classList.toggle('plain', plain);
		this.modes.forEach((m, i) => m.checked = !!i == not);
		dom.content(this.head, [ E('span', {}, [ _('Selected (%d)').format(on.length) ]), data.icon('chevron-down') ]);
		this.head.setAttribute('aria-expanded', String(this.open));
		this.head.disabled = !on.length;
		dom.content(this.picked, this.open && !plain ? all.filter((o) => on.includes(o.value)).map((o) => this.check(o, true)) : []);
		dom.content(this.list, l.slice(0, SHOWN).flatMap((o, i) => [ o.cap && o.cap != l[i - 1]?.cap ? E('div', { 'class': 'u-fb-cap' }, [ o.cap ]) : null, this.check(o, on.includes(o.value)) ]).filter(Boolean)
			.concat(l.length > SHOWN ? E('div', { 'class': 'u-fl-note' }, [ _('%d more: use the search').format(l.length - SHOWN) ]) :
				!l.length ? E('div', { 'class': 'u-fl-note' }, [ this.query ? _('Nothing found') : _('None in this view') ]) : []));
		this.list.scrollTop = top;
		if (focus != null) this.list.querySelector(`[data-of="${CSS.escape(focus)}"] input`)?.focus({ preventScroll: true });

		const rest = l.filter((o) => !on.includes(o.value)).length;
		this.all.textContent = rest || !on.length ? _('Select All') : _('Clear Selection');
		this.all.disabled = !l.length || (rest > 0 && this.opts.room && !this.opts.room(l.map((o) => o.value)));
		this.all.title = this.all.disabled && l.length ? _('Too many for one filter. Search first.') : '';
	},

	/* the numbers only: nothing moves under a pointer */
	recount() {
		const n = new Map(this.opts.options().map((o) => [ o.label, o.n ]));

		this.node.querySelectorAll('[data-of]').forEach((c) => {
			const cnt = c.querySelector('.u-cnt'), text = `(${n.get(c.dataset.of) || 0})`;

			if (cnt && cnt.textContent != text) cnt.textContent = text;
		});
	}
});

return baseclass.extend({ FilterBox });
