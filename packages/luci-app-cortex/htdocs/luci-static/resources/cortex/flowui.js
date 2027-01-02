'use strict';
'require baseclass';
'require cortex.dom as dom';
'require cortex.data as data';
'require cortex.ui as cui';
'require cortex.e as E';

/*
 * Two pieces of the Flows page (cortex/flows.js): the list of one filter and
 * the calendar. Every name in them comes from the network and may be
 * anything, so it only ever becomes text (children of E() in an array).
 * Licensed to the public under the Apache License 2.0.
 */

const SHOWN = 100;		/* values on show at a time; the search finds the others */
const PLAIN = 8;		/* up to so many need no box around them */

/* One filter: Include or Exclude, a search, what is picked, the values.
 * opts: { title, options() -> [ { value, label, n, node } ], values() -> [ value ],
 * excluded(), pick([ value ], on), exclude(on), typed(text) -> option or null } */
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
			E('div', { 'class': 'u-fb-mode', 'role': 'radiogroup', 'aria-label': opts.title }, [ _('Include'), _('Exclude') ].map((t, i) =>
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
		const all = this.opts.options(), on = this.opts.values(), l = this.found(), not = this.opts.excluded();
		const plain = all.length <= PLAIN && !this.query, focus = this.list.contains(document.activeElement) ? document.activeElement.closest('[data-of]')?.dataset.of : null;
		const top = this.list.scrollTop;

		this.node.classList.toggle('plain', plain);
		this.modes.forEach((m, i) => m.checked = !!i == not);
		dom.content(this.head, [ E('span', {}, [ _('Selected (%d)').format(on.length) ]), data.icon('chevron-down') ]);
		this.head.setAttribute('aria-expanded', String(this.open));
		this.head.disabled = !on.length;
		dom.content(this.picked, this.open && !plain ? all.filter((o) => on.includes(o.value)).map((o) => this.check(o, true)) : []);
		dom.content(this.list, l.slice(0, SHOWN).map((o) => this.check(o, on.includes(o.value)))
			.concat(l.length > SHOWN ? E('div', { 'class': 'u-fl-note' }, [ _('%d more: use the search').format(l.length - SHOWN) ]) :
				!l.length ? E('div', { 'class': 'u-fl-note' }, [ this.query ? _('Nothing found') : _('None in this view') ]) : []));
		this.list.scrollTop = top;
		if (focus != null) this.list.querySelector(`[data-of="${CSS.escape(focus)}"] input`)?.focus({ preventScroll: true });

		const rest = l.filter((o) => !on.includes(o.value)).length;
		this.all.textContent = rest || !on.length ? _('Select All') : _('Clear Selection');
		this.all.disabled = !l.length || (rest > 0 && !this.opts.room(l.map((o) => o.value)));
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

/* -- calendar -------------------------------------------------------------- */

const DAY = 86400000;
const midnight = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d; };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const hm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

/* From and to, in two months side by side. opts: { from, to (ms), oldest (ms or
 * null: nothing before it is kept), apply(from, to), cancel() } */
const Calendar = baseclass.extend({
	__init__(opts) {
		this.opts = opts;
		this.from = new Date(opts.from);
		this.to = new Date(opts.to);
		this.month = new Date(this.to.getFullYear(), this.to.getMonth() - 1, 1);
		this.half = false;	/* the first day is picked, the second not yet */
		this.months = E('div', { 'class': 'u-cal-months' });
		this.times = [ 'from', 'to' ].map((k) => E('input', { 'type': 'time', 'aria-label': k == 'from' ? _('Starts at') : _('Ends at'), 'change': (ev) => {
			const [ h, m ] = ev.target.value.split(':');
			if (h != null && m != null) this[k].setHours(+h, +m, k == 'to' && +h == 23 && +m == 59 ? 59 : 0, 0);
			this.draw();
		} }));
		this.days = [ E('span'), E('span') ];
		this.error = E('div', { 'class': 'u-fl-note', 'role': 'status' });
		this.ok = E('button', { 'type': 'button', 'class': 'btn cbi-button-positive', 'click': () => this.opts.apply(+this.from, +this.to) }, [ _('Apply') ]);

		const now = Date.now(), quick = [
			[ _('Last Hour'), now - 3600000 ], [ _('Today'), +midnight(now) ], [ _('Last 24 Hours'), now - DAY ],
			[ _('Last 7 Days'), now - 7 * DAY ], [ _('Last 30 Days'), now - 30 * DAY ]
		];

		this.node = E('div', { 'class': 'u-cal', 'role': 'dialog', 'aria-label': _('Choose a time') }, [
			this.months,
			E('div', { 'class': 'u-cal-side' }, [
				E('div', { 'class': 'u-cal-quick' }, quick.map(([ t, from ]) => E('button', { 'type': 'button', 'class': 'u-link', 'click': () => this.opts.apply(from, now) }, [ t ]))),
				...[ _('Starts at'), _('Ends at') ].map((t, i) => E('div', { 'class': 'u-cal-at' }, [ E('span', { 'class': 'u-fl-cap' }, [ t ]), E('div', {}, [ this.days[i], this.times[i] ]) ])),
				this.error,
				E('div', { 'class': 'u-cal-act' }, [ E('button', { 'type': 'button', 'class': 'btn', 'click': () => this.opts.cancel() }, [ _('Cancel') ]), this.ok ])
			])
		]);
		this.draw();
	},

	/* the first click is the start, the second the end, in either order */
	pick(d) {
		if (!this.half) {
			this.from = midnight(d);
			this.to = addDays(d, 1);
			this.to.setTime(+this.to - 1000);
		}
		else if (d < midnight(this.from)) this.from = midnight(d);
		else this.to = new Date(+addDays(midnight(d), 1) - 1000);
		this.half = !this.half;
		this.draw();
	},

	drawMonth(first, i) {
		const lead = (first.getDay() + 6) % 7, today = +midnight(Date.now()), a = +midnight(this.from), b = +midnight(this.to);
		const old = this.opts.oldest == null ? -Infinity : +midnight(this.opts.oldest);
		const step = (n, label, icon) => E('button', { 'type': 'button', 'class': 'u-cal-step', 'aria-label': label, 'disabled': n > 0 && +addDays(first, 32) > Date.now() ? '' : null, 'click': () => {
			this.month.setMonth(this.month.getMonth() + n);
			this.draw();
		} }, [ data.icon(icon) ]);
		const days = [];

		for (let d = addDays(first, -lead), k = 0; k < 42; k++, d = addDays(d, 1)) {
			if (k >= 35 && d.getMonth() != first.getMonth()) break;
			const t = +d, here = d.getMonth() == first.getMonth(), day = new Date(t);
			days.push(!here ? E('span') : E('button', {
				'type': 'button', 'disabled': t > today || t < old ? '' : null, 'aria-pressed': String(t >= a && t <= b),
				'aria-label': day.toLocaleDateString(undefined, { dateStyle: 'long' }),
				'class': [ t >= a && t <= b ? 'in' : '', t == a || t == b ? 'end' : '', t == today ? 'today' : '' ].join(' '),
				'click': () => this.pick(day)
			}, [ String(d.getDate()) ]));
		}

		return E('div', { 'class': 'u-cal-month' }, [
			E('div', { 'class': 'u-cal-h' }, [
				i ? E('span') : step(-1, _('Previous month'), 'chevron-left'),
				E('span', {}, [ first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) ]),
				i ? step(1, _('Next month'), 'chevron-right') : E('span')
			]),
			E('div', { 'class': 'u-cal-days' }, Array.from({ length: 7 }, (x, k) =>
				/* 2024-01-01 was a Monday */
				E('i', {}, [ new Date(2024, 0, 1 + k).toLocaleDateString(undefined, { weekday: 'short' }) ])).concat(days))
		]);
	},

	draw() {
		dom.content(this.months, [ 0, 1 ].map((i) => this.drawMonth(new Date(this.month.getFullYear(), this.month.getMonth() + i, 1), i)));
		[ this.from, this.to ].forEach((d, i) => {
			this.days[i].textContent = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
			this.times[i].value = hm(d);
		});
		const wrong = this.from >= this.to;
		this.error.textContent = wrong ? _('The end must be after the start.') : '';
		this.ok.disabled = wrong;
	}
});

return baseclass.extend({
	FilterBox: FilterBox,
	Calendar: Calendar
});
