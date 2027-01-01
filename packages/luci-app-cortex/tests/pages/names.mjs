/*
 * Nobody reads the kernel's name of a port or a device: every page, with the
 * answers of every router model, its rows, tabs, menus, drawers and dialogs
 * opened one by one, and no raw name in any text, tooltip or label.
 *   node names.mjs <chromium> [router] [part of a path]		SHOW=1: where each was found
 * LuCI's own pages (Advanced) and the problem report keep the raw names.
 */
import { launch, sleep } from './cdp.mjs';
import { serve, VIEWS } from './serve.mjs';
import { ROUTERS } from './routers.mjs';

/* written on purpose without cortex/names.js: it must not check itself */
const RAW = '(?<![\\w-])(?:pon\\d+(?:\\.\\d+)?|lan\\d+(?:\\.\\d+)?|eth\\d+(?:\\.\\d+)?|br-\\w+|pppoe-\\w+|pppoept-\\w+|ppp\\d+|wlan\\d+|ra\\d+|phy\\d+(?:-\\w+)?|usb\\d+|usbwan|wwan\\d+|wg\\d+|awg\\d+|ifb\\w+|tailscale\\d+|radio\\d+|sd[a-z]\\d*)(?![\\w-])';
const PAGES = Object.entries(VIEWS).filter(([ p, v ]) => v.startsWith('cortex/')).map(([ p ]) => p).concat([ 'admin/settings/hardware/phone' ]).filter((p, i, l) => l.indexOf(p) == i);

/* runs in the page: clicks what can be clicked, one after the other, and looks after each */
async function crawl(raw, most) {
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
	const list = () => [ ...document.querySelectorAll(WHAT) ].filter((e) => e.offsetParent && !e.disabled);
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

const [ , , CHROMIUM, ONE, PART ] = process.argv;
const browser = await launch(CHROMIUM), jobs = [], bad = [], faults = [];
let clicks = 0, seen = 0;
for (const id of Object.keys(ROUTERS)) if (!ONE || ONE == id) for (const path of PAGES) if (!PART || path.includes(PART)) jobs.push([ id, path ]);

async function visit([ id, path ]) {
	const s = await serve(id), p = await browser.page({ width: 1600, height: 1000, store: { 'cortex.ins.view': 'activity' } });
	try {
		await p.goto(s.at(path));
		await p.until(() => document.querySelector('#view > *') && !document.querySelector('#view > .spinning'), `${path} opens`, 12000);
		for (const end = Date.now() + 4000; p.waits.size && Date.now() < end; await sleep(40));
		await sleep(250);
		/* links stay here */
		await p.eval(() => document.addEventListener('click', (ev) => { if (ev.target.closest('a[href]')) ev.preventDefault(); }, true));
		const r = await p.eval(`(${crawl})(${JSON.stringify(RAW)}, 120)`);
		clicks += r.clicks;
		/* does it see them? once per run */
		if (!seen++) {
			await p.eval(() => document.querySelector('#view').append(Object.assign(document.createElement('p'), { textContent: 'on pon0.4052 now', title: 'through pppoe-wan' })));
			const t = await p.eval(`(${crawl})(${JSON.stringify(RAW)}, 0)`);
			if (t.found.filter((f) => /pon0\.4052|pppoe-wan/.test(f)).length != 2) faults.push('self-test: planted names were not found');
		}
		r.found.forEach((f) => bad.push(`${id} ${path}: ${f}`));
		if (p.errors.length) faults.push(`${id} ${path}: ${p.errors.slice(0, 2).join(' | ').slice(0, 400)}`);
		if (s.missing.size && process.env.SHOW) faults.push(`${id} ${path}: no answer for ${[ ...s.missing ]}`);
	}
	catch (e) { faults.push(`${id} ${path}: ${e.message.slice(0, 200)} ${p.errors.slice(0, 2).join(' | ').slice(0, 400)}`); }
	await p.close().catch(() => {});
	s.close();
}
await Promise.all(Array.from({ length: 6 }, async () => { for (let j; (j = jobs.shift()); ) await visit(j); }));
await browser.close();
/* the same on several routers: once */
const uniq = new Map();
bad.forEach((b) => { const [ , id, rest ] = /^(\S+) (.*)$/.exec(b); uniq.set(rest, [ ...uniq.get(rest) ?? [], id ]); });
[ ...uniq ].sort().forEach(([ t, ids ]) => console.log(`FAILED a raw name on ${t} [${ids}]`));
faults.sort().forEach((f) => console.log(`FAILED ${f}`));
console.log(`names: ${seen} pages, ${clicks} clicks, ${uniq.size} raw names, ${faults.length} faults`);
process.exit(uniq.size || faults.length || !seen ? 1 : 0);
