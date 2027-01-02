'use strict';
'require baseclass';
'require cortex.dom as dom';
'require cortex.data as data';
'require cortex.filterbox as FilterBox';
'require cortex.e as E';

/*
 * Pieces of the Flows page (cortex/flows.js): the calendar, and the list of
 * one filter, which other lists use too (cortex/filterbox.js).
 * Licensed to the public under the Apache License 2.0.
 */

/* -- calendar -------------------------------------------------------------- */

const DAY = data.SPAN['1d'] * 1000;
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
			[ _('Last Hour'), now - data.SPAN['1h'] * 1000 ], [ _('Today'), +midnight(now) ], [ _('Last 24 Hours'), now - DAY ],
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
	FilterBox: FilterBox.FilterBox,
	Calendar: Calendar
});
