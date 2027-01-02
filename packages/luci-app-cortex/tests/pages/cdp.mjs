/* Chromium by its DevTools protocol, over Node's own WebSocket: no npm packages. */
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* A browser's children write into its folder a moment longer than it lives, and rmSync gives up
   at the first file that comes back. A folder that stays is no failed test. */
export async function gone(dir, tries = 100) {
	for (let e, i = 0; i <= tries; i++) {
		try { return rmSync(dir, { recursive: true, force: true }); } catch (x) { e = x; }
		if (i == tries) console.log(`  ${dir} stays (${e.code})`);
		else await sleep(100);
	}
}

export async function launch(bin) {
	const dir = mkdtempSync(join(tmpdir(), 'cortex-chromium-'));
	/* every name but this computer's own ends nowhere */
	const proc = spawn(bin, [ '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--hide-scrollbars=false', '--no-first-run',
		'--disable-background-networking', '--disable-component-update', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
		'--remote-debugging-port=0', `--user-data-dir=${dir}`, 'about:blank' ], { stdio: [ 'ignore', 'ignore', 'pipe' ],
		/* its socket's path must be short */
		env: { ...process.env, TMPDIR: '/tmp' } });
	const url = await new Promise((ok, no) => {
		let text = '';
		proc.stderr.on('data', (d) => { text += d; const m = /ws:\/\/\S+/.exec(text); if (m) ok(m[0]); });
		proc.on('exit', () => no(new Error('chromium: ' + text)));
	});
	const ws = new WebSocket(url);
	await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });

	let n = 0;
	const wait = new Map(), on = new Map();
	ws.onmessage = (ev) => {
		const m = JSON.parse(ev.data);
		if (m.id) { const w = wait.get(m.id); wait.delete(m.id); m.error ? w.no(new Error(m.error.message)) : w.ok(m.result); }
		else on.get(m.sessionId)?.(m.method, m.params);
	};
	const send = (method, params = {}, sessionId) => new Promise((ok, no) => { wait.set(++n, { ok, no }); ws.send(JSON.stringify({ id: n, method, params, sessionId })); });

	return {
		async page({ width = 1310, height = 601, dark = false, phone = false, store = {}, logo = null } = {}) {
			const { browserContextId } = await send('Target.createBrowserContext');
			const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
			const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
			const s = (m, p) => send(m, p, sessionId);
			const calls = [], errors = [], outside = [], waits = new Set();

			on.set(sessionId, (m, p) => {
				if (m == 'Runtime.exceptionThrown') errors.push(p.exceptionDetails.exception?.description || p.exceptionDetails.text);
				if (m == 'Runtime.consoleAPICalled' && (p.type == 'error' || p.type == 'warning')) errors.push(p.args.map((a) => a.value ?? a.description).join(' '));
				if (m == 'Fetch.requestPaused') {
					const u = new URL(p.request.url), here = u.hostname == '127.0.0.1' || u.protocol == 'data:' || u.protocol == 'blob:';
					const made = !here && logo?.(u);
					if (made) { s('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 200, responseHeaders: [ { name: 'Content-Type', value: made.type } ], body: made.body }).catch(() => {}); return; }
					if (!here) outside.push(p.request.url);
					s(here ? 'Fetch.continueRequest' : 'Fetch.failRequest', here ? { requestId: p.requestId } : { requestId: p.requestId, errorReason: 'AccessDenied' }).catch(() => {});
				}
				if (m == 'Network.requestWillBeSent' && p.request.method == 'POST' && p.request.url.includes('/ubus')) {
					const b = JSON.parse(p.request.postData || '[]');
					waits.add(p.requestId);
					(Array.isArray(b) ? b : [ b ]).forEach((c) => c.params?.[1] && calls.push({ call: `${c.params[1]}.${c.params[2]}`, args: c.params[3], t: Date.now() }));
				}
			});
			const was = on.get(sessionId);
			on.set(sessionId, (m, p) => { was(m, p); if (m == 'Network.loadingFinished' || m == 'Network.loadingFailed') waits.delete(p.requestId); });
			for (const d of [ 'Page', 'Runtime', 'Network' ]) await s(d + '.enable');
			await s('Fetch.enable', { patterns: [ { urlPattern: '*' } ] });
			await s('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone });
			if (phone) await s('Emulation.setTouchEmulationEnabled', { enabled: true });
			await s('Emulation.setEmulatedMedia', { features: [ { name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' } ] });
			await s('Page.addScriptToEvaluateOnNewDocument', { source: `if (!sessionStorage.getItem('bench')) { sessionStorage.setItem('bench', '1'); const o = ${JSON.stringify(store)}; for (const k in o) { localStorage.setItem(k, JSON.stringify(o[k])); sessionStorage.setItem(k, JSON.stringify(o[k])); } }` });

			const pg = {
				/* waits: the questions without an answer yet */
				calls, errors, outside, waits, send: s,
				async eval(fn, ...args) {
					const r = await s('Runtime.evaluate', { expression: typeof fn == 'string' ? fn : `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true });
					if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
					return r.result.value;
				},
				/* until fn() is true in the page */
				async until(fn, what, ms = 8000, ...args) {
					for (const end = Date.now() + ms; Date.now() < end; await sleep(40)) {
						const v = await pg.eval(fn, ...args).catch(() => null);
						if (v) return v;
					}
					throw new Error(`waited in vain: ${what || fn}`);
				},
				goto: (url) => s('Page.navigate', { url }),
				async box(sel, text) {
					const r = await pg.eval((sel, text) => {
						const e = [ ...document.querySelectorAll(sel) ].find((e) => text == null || e.textContent.trim().startsWith(text));
						if (!e) return null;
						e.scrollIntoView({ block: 'nearest', inline: 'nearest' });
						const b = e.getBoundingClientRect();
						return { x: b.x, y: b.y, w: b.width, h: b.height };
					}, sel, text ?? null);
					if (!r) throw new Error(`not on the page: ${sel} ${text ?? ''}`);
					return r;
				},
				/* a real click: whatever lies on top there gets it */
				async click(sel, text) {
					let b = await pg.box(sel, text);
					await sleep(30);
					b = await pg.box(sel, text);
					await pg.clickAt(b.x + b.w / 2, b.y + b.h / 2);
				},
				async clickAt(x, y) {
					for (const type of [ 'mouseMoved', 'mousePressed', 'mouseReleased' ])
						await s('Input.dispatchMouseEvent', { type, x, y, button: type == 'mouseMoved' ? 'none' : 'left', clickCount: 1 });
				},
				async type(text) { await s('Input.insertText', { text }); },
				async hide(on) { await s('Emulation.setFocusEmulationEnabled', { enabled: !on }); await pg.eval((on) => { Object.defineProperty(document, 'hidden', { value: on, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); }, on); },
				async shot(file) { writeFileSync(file, Buffer.from((await s('Page.captureScreenshot', { format: 'png' })).data, 'base64')); },
				close: () => send('Target.disposeBrowserContext', { browserContextId })
			};
			return pg;
		},
		async close() {
			await Promise.race([ send('Browser.close').catch(() => {}), sleep(5000) ]);
			proc.kill();
			for (let i = 0; i < 100 && proc.exitCode === null && proc.signalCode === null; i++) await sleep(50);
			await gone(dir);
		}
	};
}
