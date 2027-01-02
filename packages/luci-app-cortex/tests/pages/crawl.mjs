/*
 * What the tests of every page share (names.mjs, text.mjs): the list of our
 * pages, and the one who clicks through a page.
 */
import { VIEWS } from './serve.mjs';

export const PAGES = Object.entries(VIEWS).filter(([ p, v ]) => v.startsWith('cortex/')).map(([ p ]) => p).concat([ 'admin/settings/hardware/phone' ]).filter((p, i, l) => l.indexOf(p) == i);

/* runs in the page: clicks what can be clicked, one after the other, and looks after each */
export async function crawl(raw, most) {
	const re = new RegExp(raw, 'i'), found = new Map(), wait = (ms) => new Promise((r) => setTimeout(r, ms));
	const say = (text, where, via) => { const m = re.exec(text); if (m && !found.has(`${m[0]}|${text}`)) found.set(`${m[0]}|${text}`, `"${m[0]}" in ${where}: ${text.trim().slice(0, 140)}${via ? `   (after ${via})` : ''}`); };
	const look = (via) => {
		const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
		for (let n; (n = walk.nextNode()); ) {
			if (n.nodeType == 3) { if (!/^(SCRIPT|STYLE|TEXTAREA)$/.test(n.parentNode.nodeName)) say(n.data, n.parentNode.className || n.parentNode.nodeName, via); continue; }
			for (const a of [ 'data-tip', 'title', 'aria-label', 'placeholder', 'alt' ]) if (n.hasAttribute?.(a)) say(n.getAttribute(a), a, via);
		}
	};
	const WHAT = '#view button, #view tr.u-click, #view [role=tab], #view summary, .u-pnl button, .modal button, .u-drawer button';
	const name = (e) => `${e.nodeName} ${(e.getAttribute('aria-label') || e.textContent).trim().slice(0, 40)}`;
	/* what lies on top comes first: a dialog, then a drawer, then the page */
	const layer = (e) => e.closest('.modal') ? 0 : e.closest('.u-pnl, .u-drawer') ? 1 : 2;
	const list = () => [ ...document.querySelectorAll(WHAT) ].filter((e) => e.offsetParent && !e.disabled).map((e) => [ layer(e), e ]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
	const done = new Map();
	const back = async () => {
		for (let i = 0; i < 3; i++) {
			const x = [ ...document.querySelectorAll('.modal button, .u-drw button, .u-drawer button, .u-pnl.open button, .u-back') ].filter((e) => e.offsetParent).find((e) => /^(close|cancel|dismiss|back)$/i.test((e.getAttribute('aria-label') || e.textContent).trim()) || e.classList.contains('u-back'));
			if (!x) return;
			x.click();
			await wait(40);
		}
	};

	/* a button may lead to another page: not from here */
	navigation.addEventListener('navigate', (ev) => { if (!ev.hashChange && ev.cancelable) ev.preventDefault(); });
	window.alert = window.confirm = () => false;
	look('');
	for (let n = 0; n < most; n++) {
		/* the same label up to three times: rows of a table differ */
		const e = list().find((e) => (done.get(name(e)) ?? 0) < (e.nodeName == 'TR' ? 6 : /Next|Continue/.test(name(e)) ? 15 : 2) && !e.dataset.seen);
		/* the page waits under a dialog until that is done with */
		if (e && layer(e) && document.querySelector('.modal')?.offsetParent && !e.closest('.modal')) { await back(); if (!document.querySelector('.modal')?.offsetParent) { n--; continue; } }
		if (!e) { const o = document.querySelector('.modal, .u-drw, .u-drawer'); if (o?.offsetParent) { await back(); if (list().some((x) => !x.dataset.seen)) continue; } break; }
		const k = name(e);
		done.set(k, (done.get(k) ?? 0) + 1);
		e.dataset.seen = '1';
		e.click();
		await wait(70);
		look(k);
	}
	return { found: [ ...found.values() ], clicks: [ ...done.values() ].reduce((a, b) => a + b, 0) };
}
