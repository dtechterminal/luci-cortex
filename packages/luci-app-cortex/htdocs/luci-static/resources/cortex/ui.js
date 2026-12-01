'use strict';
'require baseclass';
'require dom';
'require ui as lui';
'require cortex.data as data';

/*
 * Shared building blocks for the Cortex views: the side filter panel,
 * capsule switches, filter groups, the list table, the properties panel,
 * empty states and an SVG area chart. Styles are in cortex/app.css and
 * the theme's primitives. Licensed to the public under the Apache License 2.0.
 */

const NS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs) {
	const el = document.createElementNS(NS, tag);

	Object.keys(attrs || {}).forEach((k) => el.setAttribute(k, attrs[k]));

	return el;
}

function store(key, val) {
	try {
		if (val === undefined)
			return JSON.parse(localStorage.getItem(key));

		localStorage.setItem(key, JSON.stringify(val));
	}
	catch (e) {}

	return null;
}

const Table = baseclass.extend({
	/*
	 * cols: [{ key, title, cls, tip, render(row), value(row), hidden, phone, fixed }]
	 * opts: { id, rowKey, onclick(row), empty(), noun }
	 */
	__init__(cols, opts) {
		this.cols = cols;
		this.opts = opts || {};
		this.sort = store(`cortex.sort.${this.opts.id}`) || { key: null, dir: 1 };
		this.shown = store(`cortex.cols.${this.opts.id}`);
		this.selected = null;
		this.node = E('div', { 'class': 'u-tbl-wrap' });
		this.foot = E('div', { 'class': 'u-tbl-foot' });
	},

	visible(c) {
		return c.fixed || (this.shown ? this.shown.indexOf(c.key) >= 0 : !c.hidden);
	},

	value(c, r) {
		const v = c.value ? c.value(r) : r[c.key];

		return (v == null || v === '') ? null : v;
	},

	update(rows) {
		this.rows = rows;

		const cols = this.cols.filter((c) => this.visible(c));
		const s = this.sort;
		let list = rows;

		if (s.key) {
			const c = this.cols.filter((x) => x.key == s.key)[0];

			if (c)
				list = rows.slice().sort((a, b) => {
					const x = this.value(c, a), y = this.value(c, b);

					if (x == null || y == null)
						return (x == null) - (y == null);

					return s.dir * ((typeof x == 'number' && typeof y == 'number') ? x - y :
						String(x).localeCompare(String(y), undefined, { numeric: true }));
				});
		}

		if (!list.length) {
			dom.content(this.node, this.opts.empty ? this.opts.empty() : '');
			dom.content(this.foot, '');
			return;
		}

		const head = E('tr', {}, cols.map((c) => E('th', {
			'class': [ c.cls, c.phone ? 'u-ph' : '', s.key == c.key ? 'sorted' : '' ].join(' '),
			'data-tip': c.tip || null,
			'aria-sort': s.key == c.key ? (s.dir > 0 ? 'ascending' : 'descending') : null,
			'click': c.title ? () => {
				this.sort = { key: c.key, dir: (s.key == c.key) ? -s.dir : 1 };
				store(`cortex.sort.${this.opts.id}`, this.sort);
				this.update(this.rows);
			} : null
		}, [ c.title || '' ])));

		const key = this.opts.rowKey || 'id';

		dom.content(this.node, E('table', { 'class': 'u-tbl' + (this.opts.onclick ? ' u-click' : '') }, [
			E('thead', {}, head),
			E('tbody', {}, list.map((r) => E('tr', {
				'class': [ this.selected == r[key] ? 'sel' : '', r.online === false ? 'off' : '' ].join(' '),
				'data-key': r[key],
				'click': this.opts.onclick ? () => this.opts.onclick(r) : null
			}, cols.map((c) => {
				const v = c.render ? c.render(r) : this.value(c, r);

				return E('td', { 'class': [ c.cls, c.phone ? 'u-ph' : '' ].join(' ') }, [ (v == null || v === '') ? '-' : v ]);
			}))))
		]));

		dom.content(this.foot, [ `1-${list.length} ${_('of')} ${rows.length} ${this.opts.noun || ''}` ]);
	},

	select(k) {
		this.selected = k;
		this.node.querySelectorAll('tbody tr').forEach((tr) => tr.classList.toggle('sel', tr.getAttribute('data-key') == k));
	},

	/* A small "Customize Columns" sheet. */
	customize() {
		const box = E('div', { 'class': 'u-colpick' }, this.cols.filter((c) => !c.fixed && c.title).map((c) =>
			E('label', { 'class': 'u-check' }, [
				E('input', {
					'type': 'checkbox',
					'checked': this.visible(c) ? '' : null,
					'change': (ev) => {
						const on = this.cols.filter((x) => !x.fixed && this.visible(x) && x !== c).map((x) => x.key);

						if (ev.target.checked)
							on.push(c.key);

						this.shown = on;
						store(`cortex.cols.${this.opts.id}`, on);
						this.update(this.rows);
					}
				}),
				E('span', {}, [ c.title ])
			])));

		lui.showModal(_('Customize Columns'), [
			box,
			E('div', { 'class': 'button-row' }, [
				E('button', { 'class': 'btn', 'click': () => {
					this.shown = null;
					store(`cortex.cols.${this.opts.id}`, null);
					this.update(this.rows);
					lui.hideModal();
				} }, [ _('Reset') ]),
				E('button', { 'class': 'btn primary', 'click': () => lui.hideModal() }, [ _('Done') ])
			])
		]);
	}
});

const Panel = baseclass.extend({
	/* tabs: [{ id, icon, label, render() -> node(s) }] */
	__init__(opts) {
		this.opts = opts || {};
		this.title = E('div', { 'class': 'u-pnl-title' });
		this.tabbar = E('div', { 'class': 'u-pnl-tabs', 'role': 'tablist' });
		this.body = E('div', { 'class': 'u-pnl-body' });
		this.node = E('aside', { 'class': 'u-pnl', 'aria-hidden': 'true' }, [
			E('header', { 'class': 'u-pnl-head' }, [
				this.title,
				E('button', { 'class': 'u-iconbtn u-pnl-x', 'type': 'button', 'aria-label': _('Close'), 'click': () => this.close() },
					[ data.icon('x') ])
			]),
			this.tabbar,
			this.body
		]);

		document.addEventListener('keydown', (ev) => {
			if (ev.key == 'Escape' && this.isOpen && !document.body.classList.contains('modal-overlay-active'))
				this.close();
		});

		document.body.appendChild(this.node);
	},

	open(title, tabs, active) {
		this.tabs = tabs;
		this.active = (tabs.filter((t) => t.id == active)[0] || tabs[0]).id;
		dom.content(this.title, [ title ]);
		this.draw();
		this.isOpen = true;
		this.node.setAttribute('aria-hidden', 'false');
		document.body.classList.add('u-pnl-open');
	},

	draw() {
		dom.content(this.tabbar, this.tabs.length > 1 ? this.tabs.map((t) => E('button', {
			'type': 'button',
			'role': 'tab',
			'class': t.id == this.active ? 'active' : '',
			'aria-selected': String(t.id == this.active),
			'aria-label': t.label,
			'data-tip': t.label,
			'click': () => { this.active = t.id; this.draw(); }
		}, [ data.icon(t.icon) ])) : '');

		const t = this.tabs.filter((x) => x.id == this.active)[0];

		dom.content(this.body, t ? t.render() : '');
	},

	close() {
		if (!this.isOpen)
			return;

		this.isOpen = false;
		this.node.setAttribute('aria-hidden', 'true');
		document.body.classList.remove('u-pnl-open');

		if (this.opts.onclose)
			this.opts.onclose();
	}
});

return baseclass.extend({
	Table: Table,
	Panel: Panel,
	icon: (n, c) => data.icon(n, c),
	glyph: (kind, cls) => data.icon(`d-${kind || 'generic'}`, cls || 'cx-icon u-glyph'),
	store: store,
	svgEl: svgEl,

	dot(state) {
		return E('span', { 'class': `u-dot ${state || ''}` });
	},

	/* Puts the filter panel into the theme's side column (or above the
	   view under another theme), with the fold handle and the phone bar. */
	side(nodes, opts) {
		const host = document.getElementById('u-side');

		opts = opts || {};

		if (!host)
			return E('div', { 'class': 'u-side-inline' }, nodes);

		dom.content(host, E('div', { 'class': 'u-sidep-in' }, nodes));

		if (!document.querySelector('.u-fold-btn')) {
			const fold = (on) => {
				document.body.classList.toggle('u-fold', on);
				store('cortex.fold', on);
			};

			fold(!!store('cortex.fold'));
			document.body.appendChild(E('button', {
				'class': 'u-fold-btn',
				'type': 'button',
				'aria-label': _('Toggle filters'),
				'click': () => fold(!document.body.classList.contains('u-fold'))
			}, [ data.icon('panel-left-close') ]));
		}

		return E('div', { 'class': 'u-phonebar' }, [
			E('button', { 'class': 'btn', 'type': 'button', 'click': () => document.body.classList.add('u-side-open') },
				[ data.icon('list-filter'), opts.label || _('Filters') ]),
			opts.extra || ''
		]);
	},

	/* items: [{ id, label, icon }] */
	cap(items, active, onchange, cls) {
		const node = E('div', { 'class': `u-cap ${cls || ''}`, 'role': 'group' });
		const draw = () => dom.content(node, items.map((it) => E('button', {
			'type': 'button',
			'class': it.id == active ? 'active' : '',
			'aria-pressed': String(it.id == active),
			'aria-label': it.label,
			'click': () => { active = it.id; draw(); onchange(it.id); }
		}, [ it.icon ? data.icon(it.icon) : '', it.text === false ? '' : it.label ])));

		draw();

		return node;
	},

	search(placeholder, oninput) {
		const input = E('input', { 'type': 'search', 'placeholder': placeholder || _('Search'), 'aria-label': placeholder || _('Search') });

		input.addEventListener('input', () => oninput(input.value.trim().toLowerCase()));
		document.addEventListener('keydown', (ev) => {
			if (ev.key == '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName)) {
				ev.preventDefault();
				input.focus();
			}
		});

		return E('label', { 'class': 'u-search' }, [ data.icon('search'), input ]);
	},

	/* Collapsible filter group; remembers its state. */
	group(id, title, body) {
		const shut = !!store(`cortex.grp.${id}`);
		const node = E('section', { 'class': `u-fgrp${shut ? ' shut' : ''}` });
		const head = E('button', {
			'type': 'button',
			'class': 'u-fgrp-head',
			'aria-expanded': String(!shut),
			'click': () => {
				const s = node.classList.toggle('shut');
				head.setAttribute('aria-expanded', String(!s));
				store(`cortex.grp.${id}`, s);
			}
		}, [ E('span', {}, [ title ]), data.icon('chevron-up') ]);

		node.appendChild(head);
		node.appendChild(E('div', { 'class': 'u-fgrp-body' }, body));

		return node;
	},

	check(label, count, checked, onchange) {
		return E('label', { 'class': 'u-check' }, [
			E('input', { 'type': 'checkbox', 'checked': checked ? '' : null, 'change': (ev) => onchange(ev.target.checked) }),
			E('span', {}, [ label ]),
			count != null ? E('span', { 'class': 'u-cnt' }, [ `(${count})` ]) : ''
		]);
	},

	toggle(label, checked, onchange) {
		return E('label', { 'class': 'u-tgl-row' }, [
			E('span', {}, [ label ]),
			E('input', { 'type': 'checkbox', 'class': 'u-toggle', 'checked': checked ? '' : null, 'change': (ev) => onchange(ev.target.checked) })
		]);
	},

	links(items) {
		return E('div', { 'class': 'u-side-links' }, items.filter(Boolean).map(([ label, fn, disabled ]) =>
			E('button', { 'type': 'button', 'class': 'u-link', 'disabled': disabled ? '' : null, 'click': fn }, [ label ])));
	},

	empty(icon, title, text) {
		return E('div', { 'class': 'u-empty' }, [ data.icon(icon || 'chart-no-axes-column'), E('strong', {}, [ title ]), text ? E('span', {}, [ text ]) : '' ]);
	},

	card(children, cls) {
		return E('div', { 'class': `u-card ${cls || ''}` }, children);
	},

	kv(rows) {
		return rows.filter((r) => r && r[1] != null && r[1] !== '').map(([ k, v ]) =>
			E('div', { 'class': 'u-kv' }, [ E('span', {}, [ k ]), E('span', {}, [ v ]) ]));
	},

	/*
	 * Area chart. series: [{ values: [n...], cls: 'down'|'up' }], all of the
	 * same length; opts: { height, labels: [[index, text]...], fmt(v) }.
	 */
	chart(series, opts) {
		opts = opts || {};

		const W = 600, H = opts.height || 160, pad = 18;
		const n = Math.max(2, ...series.map((s) => s.values.length));
		const max = Math.max(1, ...series.map((s) => Math.max(0, ...s.values.filter((v) => v != null)))) * 1.1;
		const x = (i) => (i / (n - 1)) * W;
		const y = (v) => H - pad - (v / max) * (H - pad - 4);
		const svg = svgEl('svg', { 'viewBox': `0 0 ${W} ${H}`, 'preserveAspectRatio': 'none', 'class': 'u-chart' });

		for (let g = 0; g <= 4; g++)
			svg.appendChild(svgEl('line', { 'class': 'u-grid', 'x1': 0, 'x2': W, 'y1': y(max / 1.1 * g / 4), 'y2': y(max / 1.1 * g / 4) }));

		series.forEach((s) => {
			const pts = s.values.map((v, i) => (v == null) ? null : [ x(i + n - s.values.length), y(v) ]).filter(Boolean);

			if (pts.length < 2)
				return;

			const line = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('');

			svg.appendChild(svgEl('path', { 'class': `u-area ${s.cls}`, 'd': `${line}L${pts[pts.length - 1][0].toFixed(1)},${H - pad}L${pts[0][0].toFixed(1)},${H - pad}Z` }));
			svg.appendChild(svgEl('path', { 'class': `u-line ${s.cls}`, 'd': line, 'vector-effect': 'non-scaling-stroke' }));
		});

		const fmt = opts.fmt || String;
		const wrap = E('div', { 'class': 'u-chart-wrap' }, [
			svg,
			E('div', { 'class': 'u-chart-y' }, [ 4, 2, 0 ].map((g) => E('span', { 'style': `top:${(y(max / 1.1 * g / 4) / H * 100).toFixed(1)}%` }, [ fmt(max / 1.1 * g / 4) ]))),
			E('div', { 'class': 'u-chart-x' }, (opts.labels || []).map(([ i, t ]) => E('span', { 'style': `left:${(x(i) / W * 100).toFixed(1)}%` }, [ t ])))
		]);

		return wrap;
	}
});
