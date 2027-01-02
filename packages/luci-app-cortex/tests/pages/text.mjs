/*
 * What a router answers is shown as it is written: names of devices, networks
 * and servers, log lines, notes and error texts all have a piece of markup in
 * them here, on every page, its rows, tabs, menus, drawers and dialogs. No
 * element may come of it, and no link with a scheme of its own. Nor is there
 * anything the browser would block (the theme's report-only header).
 *   node text.mjs <chromium> [part of a path]
 */
import { launch, sleep } from './cdp.mjs';
import { serve } from './serve.mjs';
import { PAGES, crawl } from './crawl.mjs';

const MARK = ` "'&amp;<b class="as-html">b</b>`, LINK = 'other:x';
/* texts for people; the other strings steer the pages (names of devices, states, types) */
const TEXT = /^(ssid|hostname|label|note|notes|vendor|model|os|description|title|city|sponsor|isp|org|body|message|msg|error|last_error|reason|display_name|callerid_name|country_name|target|comment|event|filename|phase|last|published|version|revision|distribution|kernel|system|HostName|DNSName|publisher|username|user|registrar)$/;
/* there a "name" is one for people as well */
const NAMED = /^(cortex\.(clientid|isp|latency|speedtest|voice\.call_log|update|nas)|luci-rpc\.getHostHints|luci\.wireguard)/;
const URLS = /^(url|html_url|uri|auth_url|link|disturl|issue_url)$/;
const CONFIG = { firewall: [ 'name' ], network: [ 'description' ], dhcp: [ 'name' ], wireless: [ 'ssid' ] };

const taint = (v, of, key = '') => Array.isArray(v) ? v.map((x) => taint(x, of, key)) :
	v && typeof v == 'object' ? Object.fromEntries(Object.entries(v).map(([ k, x ]) => [ k, taint(x, of, k) ])) :
	typeof v != 'string' ? v : URLS.test(key) ? LINK : TEXT.test(key) || (key == 'name' && NAMED.test(of)) ? v + MARK : v;
const config = (v, a) => v?.values ? { values: Object.fromEntries(Object.entries(v.values).map(([ n, s ]) => [ n, Object.fromEntries(Object.entries(s).map(([ k, x ]) =>
	[ k, typeof x == 'string' && (CONFIG[a?.config] ?? []).includes(k) && !(s['.type'] == 'zone' || s['.type'] == 'device') ? x + MARK : x ])) ])) } : v;
const change = (r) => {
	for (const [ name, was ] of Object.entries(r.answers)) {
		const ask = (a) => typeof was == 'function' ? was(a) : was;

		r.answers[name] = name == 'uci.get' ? (a) => config(ask(a), a) :
			name == 'file.exec' ? (a) => { const x = ask(a); return /logread/.test([ a.command, ...a.params ?? [] ].join(' ')) ? { ...x, stdout: x.stdout.replace(/\n/g, `${MARK}\n`) } : x; } :
			(a) => taint(ask(a), name);
	}
};

/* in the page: an element or a link that came of a text, from now on */
const watch = (link) => {
	const seen = window.asHtml = new Set(), path = (e) => { const l = []; for (; e && e.id != 'view' && l.length < 5; e = e.parentElement) l.unshift(e.className || e.nodeName); return l.join(' > '); };
	const look = (e) => {
		if (e.nodeType != 1) return;
		for (const x of [ e, ...e.querySelectorAll('*') ]) {
			if (x.classList.contains('as-html')) seen.add(`HTML in ${path(x.parentElement)}`);
			for (const a of [ 'href', 'src', 'action' ]) if (x.getAttribute(a)?.startsWith(link)) seen.add(`a link as it came in ${path(x)}`);
		}
	};
	look(document.body);
	new MutationObserver((l) => l.forEach((m) => m.type == 'attributes' ? look(m.target) : m.addedNodes.forEach(look))).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: [ 'href', 'src', 'action' ] });
};

const [ , , CHROMIUM, PART ] = process.argv, browser = await launch(CHROMIUM), bad = new Set(), blocked = new Set(), faults = [];
const jobs = [ 'g2425g', 'rh821' ].flatMap((id) => PAGES.filter((p) => !PART || p.includes(PART)).map((p) => [ id, p ]));
let pages = 0, clicks = 0, shown = 0;

async function visit([ id, path ]) {
	const s = await serve(id, change), p = await browser.page({ width: 1600, height: 1000, store: { 'cortex.ins.view': 'activity' } });
	const note = s.hooks['cortex.pagereports.add'] = (a) => { a.reports.forEach((x) => blocked.add(`${path}: ${x.rule} ${x.blocked} ${x.source}:${x.line} ${x.sample}`)); return { kept: a.reports.length }; };
	try {
		await p.goto(s.at(path));
		await p.until(() => document.querySelector('#view > *') && !document.querySelector('#view > .spinning'), `${path} opens`, 12000);
		await p.eval(`(${watch})(${JSON.stringify(LINK)})`);
		for (const end = Date.now() + 4000; p.waits.size && Date.now() < end; await sleep(40));
		await sleep(250);
		await p.eval(() => document.addEventListener('click', (ev) => { if (ev.target.closest('a[href]')) ev.preventDefault(); }, true));
		if (!pages++) {
			/* does it see them? once per run */
			await p.eval(`document.querySelector('#view').insertAdjacentHTML('beforeend', ${JSON.stringify(`<p>${MARK}<a href="${LINK}">x</a></p>`)})`);
			await sleep(50);
			if (await p.eval('const n = asHtml.size; asHtml.clear(); n') != 2) faults.push('self-test: planted markup was not found');
			await p.eval(`document.querySelector('#view').lastChild.remove()`);
			/* and is what would be blocked sent to the router? */
			const told = new Promise((ok) => { s.hooks['cortex.pagereports.add'] = (a) => { ok(a.reports); return { kept: a.reports.length }; }; });
			await p.eval(() => { const e = document.createElement('script'); e.textContent = 'window.planted = 1'; document.body.append(e); e.remove(); });
			const r = await Promise.race([ told, sleep(5000) ]);
			if (r?.length != 1 || r[0].rule != 'script-src-elem' || r[0].blocked != 'inline' || !r[0].sample.startsWith('window.planted')) faults.push(`self-test: a planted script was reported as ${JSON.stringify(r)}`);
			s.hooks['cortex.pagereports.add'] = note;
		}
		/* what is found here is the markup as text: it did arrive on the page */
		const r = await p.eval(`(${crawl})('as-html', 120)`);
		clicks += r.clicks;
		shown += r.found.length;
		(await p.eval('if (!window.cxBlocked) throw new Error("no report-only header"); cxBlocked')).forEach((x) => blocked.add(`${path}: ${x.effectiveDirective} ${x.blockedURI} ${x.sourceFile}:${x.lineNumber} ${x.sample}`));
		(await p.eval('[ ...asHtml ]')).forEach((f) => bad.add(`${path}: ${f}`));
	}
	catch (e) { faults.push(`${id} ${path}: ${e.message.slice(0, 200)} ${p.errors.slice(0, 2).join(' | ').slice(0, 400)}`); }
	await p.close().catch(() => {});
	s.close();
}
await Promise.all(Array.from({ length: 6 }, async () => { for (let j; (j = jobs.shift()); ) await visit(j); }));
await browser.close();
if (!PART && shown < 50) faults.push(`only ${shown} texts with markup were seen: the pages do not get them any more`);
[ ...bad ].sort().forEach((t) => console.log(`FAILED ${t}`));
[ ...blocked ].sort().forEach((t) => console.log(`FAILED would be blocked: ${t}`));
faults.sort().forEach((f) => console.log(`FAILED ${f}`));
console.log(`text: ${pages} pages, ${clicks} clicks, ${shown} texts with markup, ${bad.size} read as HTML, ${blocked.size} would be blocked, ${faults.length} faults`);
process.exit(bad.size || blocked.size || faults.length || !pages ? 1 : 0);
