'use strict';
'require baseclass';
'require uci';
'require cortex.data as data';
'require cortex.net as net';

/*
 * A settings page that stays new. It is drawn once more from the router's
 * new answers, next to the page, and only what shows the router's state is
 * taken over. Forms stay as they are: what somebody types, picks or has the
 * cursor in is never touched.
 * Licensed to the public under the Apache License 2.0.
 */

const CTL = 'input, select, textarea, [contenteditable]';
const holds = (n) => n.nodeType == 1 && (n.matches(CTL) || !!n.querySelector(CTL));
const busy = (n) => n.nodeType == 1 && (n.contains(document.activeElement) || [ n, ...n.querySelectorAll(CTL) ].some((e) =>
	e.type == 'checkbox' || e.type == 'radio' ? e.checked != e.defaultChecked :
	e.tagName == 'SELECT' ? [ ...e.options ].some((o) => o.defaultSelected && !o.selected) :
	e.defaultValue != null && e.value != e.defaultValue));
/* rows that act on what they were drawn from */
const acts = (n) => n.nodeType == 1 && !!n.querySelector('tr.u-click, td button');

/* a form and its bar (set.editor()) belong together: both stay, or both are new */
const fields = (n) => [ ...n.querySelectorAll(CTL) ].map((e) => e.nodeName + (e.ariaLabel ?? '')).join();

/* what somebody opened stays open */
const folds = (n) => [ n, ...n.querySelectorAll?.('details') ?? [] ].filter((e) => e.nodeName == 'DETAILS');
function unfold(old, now) {
	const a = folds(old), b = folds(now);

	if (a.length == b.length) a.forEach((e, i) => { b[i].open = e.open; });
}

/* the nodes of two lists without any form control */
function plain(old, now, parent, before) {
	if (old.length == now.length && old.every((n, i) => n.nodeName == now[i].nodeName)) {
		old.forEach((n, i) => {
			const m = now[i];

			unfold(n, m);

			if (n.nodeType == 3) {
				if (n.data != m.data) n.data = m.data;
			}
			else if (n.nodeType != 1 || n.matches('[data-own], .u-sbox-h, .u-ebar, .u-ferr') || (n.isEqualNode(m) && !acts(n)) || n === document.activeElement)
				return;
			/* a form shows and hides its rows itself; what has the focus keeps it, the rest around it is new */
			else if (n.contains(document.activeElement) || n.classList.contains('u-frow') || n.classList.contains('u-sbox') || n.classList.contains('u-sbox-b') || n.classList.contains('u-sbox-inner'))
				children(n, m);
			else
				n.replaceWith(m);
		});
		return;
	}
	if (old.some((n) => n.contains(document.activeElement)))
		return;
	old.forEach((n) => n.remove());
	now.forEach((n) => parent.insertBefore(n, before));
}

function children(a, b) {
	const old = [ ...a.childNodes ], now = [ ...b.childNodes ];
	const split = (list) => list.reduce((r, n) => { holds(n) ? r.push(n, []) : r[r.length - 1].push(n); return r; }, [ [] ]);
	const x = split(old), y = split(now);

	/* other fields than before: only while nobody is at work on them */
	if (x.length != y.length || x.some((n, i) => i % 2 && n.nodeName != y[i].nodeName)) {
		if (!old.some(busy))
			a.replaceChildren(...now);
		return;
	}
	x.forEach((n, i) => {
		if (i % 2 && n.nodeName == 'DETAILS') return children(n, y[i]);
		if (i % 2 && n.matches('.u-editor') && fields(n) != fields(y[i])) return busy(n) || n.replaceWith(y[i]);
		if (!(i % 2)) plain(n, y[i], a, x[i + 1] || null);
		else if (!n.matches(CTL) && !n.hasAttribute('data-own')) children(n, y[i]);
	});
}

/* draws the view again: draw() fills this.root */
function again(v, draw) {
	const root = v.root, next = root.cloneNode(false);

	v.root = next;
	try { draw.call(v); }
	finally { v.root = root; }
	children(root, next);
}

/* the router's settings once more, unless there is work of this page in them */
function reread(names) {
	const s = uci.state;

	if ([ s.changes, s.creates, s.deletes ].some((o) => Object.keys(o || {}).length) || /u-pnl-open|modal-overlay-active/.test(document.body.className))
		return Promise.resolve(false);
	const have = names.filter((n) => s.values[n]);

	have.forEach((n) => uci.unload(n));

	return uci.load(have).then(() => true);
}

return baseclass.extend({
	children, again,

	/*
	 * Keeps the view v new while it shows. load(): asks again and keeps the
	 * answers in v; draw(): fills v.root. on, feed, every, rest: what it
	 * waits for (data.follow()). uci: settings the page shows, read again
	 * when they took effect, whoever changed them. keep(): true
	 * while load() draws by itself. May be called at every render(). A view with feeds per tab calls refeed() on another tab.
	 */
	page(v, { load = () => null, draw, on = null, feed = null, every = 60, rest = 60, uci: names = null, keep = () => false }) {
		if (v.renews)
			return;
		v.renews = true;

		const here = net.here();
		const go = () => Promise.resolve(load.call(v)).then(() => { if (here() && v.root.isConnected && !keep()) again(v, draw); });

		if (on || feed)
			v.refeed = data.follow(go, every, { on, feed, rest });
		if (names)
			net.onNews('config', () => reread(names).then((ok) => ok ? go() : null));
	}
});
