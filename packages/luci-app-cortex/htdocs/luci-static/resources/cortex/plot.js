'use strict';
'require baseclass';
'require cortex.chart as chart';
'require cortex.data as data';
'require cortex.e as E';

/*
 * The dashboard's chart: several kinds of figures in one plot, each on a scale
 * of its own. Hover, touch, keyboard and the box with the values are chart.js's.
 *
 *   plot.create({ series: [ { label, cls, axis, bars, dash, bridge, top } ], right, icon, lfmt, tooltip, title })
 *
 * A series' axis:
 *   main  (default) the scale with labels: on the right with `right`, its unit
 *         once on top of them (data.fmtRate), else on the left
 *   left  a number of things, as columns of blocks, one block each; its labels
 *         are on the left, under `icon`
 *   free  no labels; top(max) is its upper end
 * bars: columns in place of a line; those of one axis stand on each other.
 * update({ times, values, labels, since, said }): since is a sentence for the part of
 * the plot before the first value, said one that always stands there. Styles: cortex/dash.css (".u-plot").
 * Licensed to the public under the Apache License 2.0.
 */

const svgEl = data.svgEl;
const W = 600, HEAD = 5, FOOT = 22;
const COLS = 23, ROWS = 10, STEPS = 5;	/* the grid; labels at every second row */
const UNIT = { bps: 1, Kbps: 1e3, Mbps: 1e6, Gbps: 1e9 };
/* part of the width without data that has room for a sentence */
const ROOM = .14;
let seq = 0;

/* where the first value is, as a part of the width; 1: nowhere */
function begins(values) {
	const n = Math.max(0, ...values.map((v) => v.length));
	const at = values.map((v) => v.findIndex((x) => x != null)).filter((i) => i >= 0);

	return at.length && n > 1 ? Math.min(...at) / (n - 1) : 1;
}

/* columns as one path: [ [ i, from, to ], ... ] in values */
function columns(list, n, x, y) {
	const w = W / Math.max(1, n - 1) * .8, f = (v) => v.toFixed(2);

	return list.filter(([ , a, b ]) => b > a).map(([ i, a, b ]) => {
		const l = Math.max(0, x(i) - w / 2), r = Math.min(W, x(i) + w / 2);

		return `M${f(l)},${f(y(a))}V${f(y(b))}H${f(r)}V${f(y(a))}Z`;
	}).join('');
}

const Plot = chart.Chart.extend({
	__init__(opts) {
		this.super('__init__', [ { height: 300, pad: FOOT, ...opts } ]);
		this.node.classList.add('u-plot');
		this.id = `u-blocks${++seq}`;
		this.note = E('div', { 'class': 'u-plot-note', 'hidden': '' });
		this.node.insertBefore(this.note, this.plot);
		this.scale = {};
	},

	/* px of the whole picture with its time labels */
	height(px) {
		if (px == this.H)
			return;
		this.H = px;
		this.geo = null;
		this.svg.setAttribute('viewBox', `0 0 ${W} ${px}`);
		this.node.style.height = `${px}px`;
		if (this.d.times.length)
			this.draw();
	},

	/* all series but these, by number */
	only(list) {
		this.hidden = new Set(list);
		this.draw();
		if (this.idx != null)
			this.show(this.idx, false, true);
	},

	yOf(k) {
		return this.scale[k] ?? this.y;
	},

	draw() {
		const S = this.o.series, n = this.n, H = this.H, base = H - FOOT, high = base - HEAD;
		const on = (k) => !this.hidden.has(k) && this.has(k);
		const ofAxis = (a) => S.map((s, k) => k).filter((k) => (S[k].axis ?? 'main') == a && on(k));
		const x = (i) => i / (n - 1) * W;
		const on_ = (top) => (v) => base - v / top * high;
		const max = (ks) => Math.max(0, ...ks.flatMap((k) => this.d.values[k].filter((v) => v != null)));
		/* columns on each other: their sum counts */
		const stack = (ks) => { const at = Array(n).fill(0); return ks.map((k) => [ k, this.d.values[k].map((v, j) => { const i = j + this.off(k), a = at[i]; return [ i, a, v == null ? a : at[i] += v ]; }) ]); };
		const main = ofAxis('main'), left = ofAxis('left'), bars = stack(main.filter((k) => S[k].bars));
		const top = chart.scaleTop(Math.max(max(main.filter((k) => !S[k].bars)), ...bars.flatMap(([ , l ]) => l.map((c) => c[2]))), STEPS, this.o.min ?? (bars.length ? STEPS : 1000));
		const ltop = chart.scaleTop(max(left), STEPS, STEPS);
		const frag = document.createDocumentFragment();
		const line = (x1, y1, x2, y2) => frag.appendChild(svgEl('line', { 'class': 'u-grid', 'x1': x1, 'x2': x2, 'y1': y1, 'y2': y2 }));
		const px = (this.svg.clientWidth || 1000) / W;	/* px per unit of width */

		this.x = x;
		this.y = this.y2 = on_(top);
		this.scale = {};
		left.forEach((k) => { this.scale[k] = on_(ltop); });

		/* blocks: a column's width wide, one thing high; without gaps where they would be too small to see */
		if (left.length) {
			const w = W / (n - 1), h = high / ltop, gx = w * px >= 3 ? w * .8 : w, gy = h >= 4 ? h - Math.max(1, h * .2) : h;
			const pat = svgEl('pattern', { 'id': this.id, 'patternUnits': 'userSpaceOnUse', 'x': -gx / 2, 'y': base - h, 'width': w, 'height': h });

			pat.appendChild(svgEl('rect', { 'class': 'u-block', 'x': 0, 'y': h - gy, 'width': gx, 'height': gy }));
			frag.appendChild(svgEl('defs', {})).appendChild(pat);
		}

		for (let r = 0; r <= ROWS; r++)
			line(0, base - high * r / ROWS, W, base - high * r / ROWS);
		for (let c = 0; c <= COLS; c++)
			line(W * c / COLS, HEAD, W * c / COLS, base);

		left.forEach((k) => {
			const w = W / (n - 1), y = this.scale[k];
			const d = this.d.values[k].map((v, j) => { const i = j + this.off(k); return v > 0 ? `M${Math.max(0, x(i) - w / 2).toFixed(2)},${base}V${y(Math.round(v)).toFixed(2)}H${Math.min(W, x(i) + w / 2).toFixed(2)}V${base}Z` : ''; }).join('');

			frag.appendChild(svgEl('path', { 'class': `u-blocks ${S[k].cls}`, 'd': d, 'style': `fill:url(#${this.id})` }));
		});
		bars.forEach(([ k, list ]) => frag.appendChild(svgEl('path', { 'class': `u-bars ${S[k].cls}`, 'd': columns(list, n, x, this.y) })));
		S.forEach((s, k) => {
			if (!on(k) || s.bars || s.axis == 'left')
				return;
			if (s.axis == 'free')
				this.scale[k] = on_(s.top(max([ k ])));
			chart.runs(this.d.values[k], s.bridge ?? 1, (j, v) => [ x(j + this.off(k)), this.yOf(k)(v) ]).forEach((pts) =>
				frag.appendChild(svgEl('path', { 'class': `u-line ${s.cls}${s.dash ? ' dash' : ''}`, 'd': chart.smooth(pts), 'vector-effect': 'non-scaling-stroke' })));
		});
		this.svg.replaceChildren(frag);

		/* the labels: 0 and every second row; the top row has the unit, or what the numbers count */
		const at = (i) => `top:${(base - high * i / STEPS).toFixed(1)}px`;
		const marks = (fmt) => [ 4, 3, 2, 1, 0 ].map((i) => E('span', { 'style': at(i) }, [ fmt(i) ]));
		const unit = data.fmtRate(top).split(' ')[1], num = (i) => i ? String(+(top * i / STEPS / UNIT[unit]).toPrecision(3)) : '0';
		const right = this.o.right && main.length;
		const lab = left.length ? [ E('span', { 'style': at(STEPS) }, [ this.o.icon ]), ...marks((i) => String(ltop * i / STEPS)) ] :
			!this.o.right ? [ E('span', { 'style': at(STEPS) }, [ this.o.lfmt(top) ]), ...marks((i) => this.o.lfmt(top * i / STEPS)) ] : [];

		this.yax.replaceChildren(...lab);
		this.yax2.replaceChildren(...(right ? [ E('span', { 'style': at(STEPS) }, [ unit ]), ...marks(num) ] : []));
		/* "Now" has the right end for itself */
		const room = 60 / (px * W);
		this.xax.replaceChildren(...this.d.labels.filter(([ i ]) => i / (n - 1) < 1 - room && i / (n - 1) > room / 3).map(([ i, t ]) => E('span', { 'style': `left:${(x(i) / W * 100).toFixed(1)}%` }, [ t ])),
			E('span', { 'class': 'end' }, [ _('Now') ]));

		const gap = this.d.said ? 1 : this.d.since ? begins(this.d.values.filter((v, k) => on(k) && S[k].axis != 'free')) : 0;
		this.note.hidden = gap < ROOM;
		this.note.style.setProperty('--gap', gap.toFixed(3));
		this.note.textContent = gap < ROOM ? '' : this.d.said ?? this.d.since;
	},

	legendValues() {}
});

return baseclass.extend({
	/* for the host test */
	begins,
	columns,
	create: (opts) => new Plot(opts)
});
