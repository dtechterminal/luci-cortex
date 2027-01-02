/*
 * Nobody reads the kernel's name of a port or a device: every page, with the
 * answers of every router model, its rows, tabs, menus, drawers and dialogs
 * opened one by one, and no raw name in any text, tooltip or label.
 *   node names.mjs <chromium> [router] [part of a path]		SHOW=1: where each was found
 * LuCI's own pages (Advanced) and the problem report keep the raw names.
 */
import { launch, sleep } from './cdp.mjs';
import { serve } from './serve.mjs';
import { PAGES, crawl } from './crawl.mjs';
import { ROUTERS } from './routers.mjs';

/* written on purpose without cortex/names.js: it must not check itself */
const RAW = '(?<![\\w-])(?:pon\\d+(?:\\.\\d+)?|lan\\d+(?:\\.\\d+)?|eth\\d+(?:\\.\\d+)?|br-\\w+|pppoe-\\w+|pppoept-\\w+|ppp\\d+|wlan\\d+|ra\\d+|phy\\d+(?:-\\w+)?|usb\\d+|usbwan|wwan\\d+|wg\\d+|awg\\d+|ifb\\w+|tailscale\\d+|radio\\d+|sd[a-z]\\d*)(?![\\w-])';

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
