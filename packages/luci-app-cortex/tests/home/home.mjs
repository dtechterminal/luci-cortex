/*
 * The first page (run.sh): LuCI's real dispatcher behind the pages' test server,
 * one process per request as in uhttpd. First the answers alone, with every
 * theme that ships, then a person in the browser.
 */
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from '../pages/cdp.mjs';
import { serve } from '../pages/serve.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url)), { HOME_ROOT: ROOT, UCODE, UCODE_SO } = process.env;
const BASE = '/cgi-bin/luci', DASH = `${BASE}/admin/dashboard`, OVERVIEW = `${BASE}/admin/status/overview`, TOPOLOGY = `${BASE}/admin/topology`, ROUTES = `${BASE}/admin/status/routes`;
let checks = 0, failed = 0, routers = 0;
const is = (ok, what, got) => { checks++; if (!ok) { failed++; console.log(`  FAILED ${what}: ${JSON.stringify(got)}`); } };

/* theme: luci.main.mediaurlbase; no: the rights root lacks */
async function router(theme, { no = '', setup = true } = {}) {
	const s = await serve('g2425g', (r) => { r.answers['cortex.setup.status'] = { done: setup }; });

	const sessions = join(ROOT, `tmp/sessions-${++routers}.json`);

	s.asked = [];
	s.luci = (q, a) => {
		const u = new URL(q.url, 'http://x');
		if (u.pathname == '/') { a.writeHead(200, { 'Content-Type': 'text/html' }); return a.end(readFileSync(join(ROOT, 'www/index.html'))); }

		let body = '';
		q.on('data', (d) => body += d);
		q.on('end', () => {
			const env = { REQUEST_METHOD: q.method, SCRIPT_NAME: BASE, PATH_INFO: u.pathname.slice(BASE.length), QUERY_STRING: u.search.slice(1), DOCUMENT_ROOT: join(ROOT, 'www'), REMOTE_ADDR: '192.0.2.10',
				HTTP_HOST: q.headers.host, HTTP_COOKIE: q.headers.cookie, HTTP_REFERER: q.headers.referer, HTTP_ACCEPT: q.headers.accept ?? '', CONTENT_TYPE: q.headers['content-type'], CONTENT_LENGTH: q.headers['content-length'] };
			const mods = [ join(HERE, 'mods/*.uc'), join(ROOT, 'usr/share/ucode/*.uc'), join(UCODE_SO, '*.so') ].flatMap((d) => [ '-L', d ]);

			s.asked.push(`${q.method} ${u.pathname}`);
			execFile(UCODE, [ ...mods, join(HERE, 'request.uc'), JSON.stringify(env), body ], { env: { ...process.env, HOME_THEME: `/luci-static/${theme}`, HOME_NO: no, HOME_SESSIONS: sessions }, maxBuffer: 1 << 26 }, (err, out, text) => {
				const end = out.indexOf('\r\n\r\n');
				if (err || end < 0) { console.log(`  ${env.PATH_INFO}: ${text || err}`); a.writeHead(500); return a.end(); }
				const head = Object.fromEntries(out.slice(0, end).split('\r\n').map((l) => [ l.slice(0, l.indexOf(':')).toLowerCase(), l.slice(l.indexOf(':') + 2) ]));
				const { status, ...rest } = head;
				a.writeHead(parseInt(status), rest);
				a.end(out.slice(end + 4));
			});
		});
	};
	return s;
}

/* a browser without pages: keeps the cookie, sends the page before, follows redirects */
function client(s) {
	let cookie = '';
	const c = { async go(path, { from, form } = {}) {
		for (let n = 0; n < 6; n++) {
			const r = await fetch(s.url + path, { method: form ? 'POST' : 'GET', redirect: 'manual', body: form && new URLSearchParams(form),
				headers: { ...cookie && { cookie }, ...from && { referer: s.url + from } } });
			cookie = r.headers.get('set-cookie')?.split(';')[0] ?? cookie;
			const text = await r.text();
			if (r.status != 302) return { path, code: r.status, page: /data-page="([^"]*)"/.exec(text)?.[1], view: /instantiateView\('([^']*)'\)/.exec(text)?.[1], signin: text.includes('luci_password') };
			/* the page with the form was the one before */
			if (form) from = path;
			form = null;
			path = r.headers.get('location');
		}
		return { path, code: 'a loop' };
	} };
	c.signin = (path, o) => c.go(path, { ...o, form: { luci_username: 'root', luci_password: 'test' } });
	return c;
}
const shows = (r, view, what, path) => is(r.code == 200 && r.view == view && (!path || r.path == path), what, r);

const THEMES = [ 'cortex', 'cortex-dark', 'cortex-light', 'bootstrap', 'bootstrap-dark', 'bootstrap-light' ];
await Promise.all(THEMES.map(async (theme) => {
	const s = await router(theme), t = (x) => `${theme}: ${x}`;
	let c = client(s);

	for (const plain of [ `${BASE}/`, BASE, `${BASE}/admin` ]) {
		c = client(s);
		is((await c.go(plain)).signin, t(`${plain} asks for the password`));
		shows(await c.signin(plain), 'cortex/dashboard', t(`${plain}: the dashboard after the sign-in`));
		shows(await c.go(plain), 'cortex/dashboard', t(`${plain}: the dashboard when signed in`));
	}
	/* the address a browser kept from LuCI's time */
	c = client(s);
	is((await c.go(OVERVIEW)).signin, t('the overview asks for the password'));
	shows(await c.signin(OVERVIEW), 'cortex/dashboard', t("the overview's address leads to the dashboard after the sign-in"), DASH);
	shows(await c.go(OVERVIEW), 'cortex/dashboard', t("the overview's address leads to the dashboard when signed in"), DASH);
	shows(await c.go(OVERVIEW, { from: DASH }), 'status/index', t("LuCI's overview opens from its link"), OVERVIEW);
	shows(await c.go(OVERVIEW, { from: OVERVIEW }), 'status/index', t("LuCI's overview opens from its own link and when LuCI loads it again"), OVERVIEW);
	shows(await c.go(ROUTES, { from: OVERVIEW }), 'status/routes', t("LuCI's other pages open from their links"), ROUTES);
	shows(await c.go(ROUTES), 'status/routes', t("LuCI's other pages open by their address"), ROUTES);
	/* asked for before the sign-in */
	for (const [ path, view ] of [ [ TOPOLOGY, 'cortex/topology' ], [ ROUTES, 'status/routes' ] ]) {
		c = client(s);
		await c.go(path);
		shows(await c.signin(path), view, t(`${path} comes back after the sign-in`), path);
	}
	c = client(s);
	const bad = await c.go(OVERVIEW, { form: { luci_username: 'root', luci_password: 'no' } });
	is(bad.signin && bad.code == 403, t('a wrong password asks again'), bad);
	s.close();

	/* without the dashboard, LuCI's page is the first one; no loop */
	const without = await router(theme, { no: 'luci-app-cortex' });
	for (const path of [ `${BASE}/`, OVERVIEW ])
		shows(await client(without).signin(path), 'status/index', t(`${path} without the dashboard: LuCI's overview`), path);
	without.close();
}));

/* a person; phone: the small screen */
const browser = await launch(process.argv[2]);
const at = (p, path, sel) => p.until((path, sel) => location.pathname == path && document.readyState == 'complete' && document.querySelector(sel), `${path} with ${sel}`, 15000, path, sel);
const SIGNIN = '[name=luci_password]', DASHBOARD = '#view > :not(.spinning)';

/* three at a time */
const people = [], person = (...a) => people.push(a);
async function go([ name, theme, o, what ]) {
	const s = await router(theme, o), p = await browser.page(o?.phone ? { width: 390, height: 800, phone: true } : { width: 1400, height: 900 });
	try { await what(p, s); }
	catch (e) { is(false, name, `${e.message} at ${await p.eval(() => location.pathname).catch(() => '?')}; asked ${s.asked.slice(-6)}`); }
	await p.close().catch(() => {});
	s.close();
}
async function signin(p) {
	await p.until((q) => document.querySelector(q), 'the sign-in page', 15000, SIGNIN);
	await p.eval((q) => { const i = document.querySelector(q); i.value = 'test'; i.form.requestSubmit ? i.form.requestSubmit() : i.form.submit(); }, SIGNIN);
}

for (const phone of [ false, true ]) {
	const who = phone ? 'on a phone' : 'on a computer';

	person(`the router's address, ${who}`, 'cortex', { phone }, async (p, s) => {
		await p.goto(`${s.url}/`);
		await signin(p);
		await at(p, `${BASE}/`, DASHBOARD);
		is(await p.eval(() => L.env.dispatchpath.join('/')) == 'admin/dashboard', `the router's address, ${who}: the dashboard`);
		/* LuCI's own page by its link, its own link again, and home by the logo */
		await p.eval((to) => { const a = document.createElement('a'); a.href = to; document.body.append(a); a.click(); }, OVERVIEW);
		await at(p, OVERVIEW, '#view');
		await p.eval(() => location.reload());
		await new Promise((ok) => setTimeout(ok, 500));
		await at(p, OVERVIEW, '#view');
		is(true, `LuCI's overview by its link and after a reload, ${who}`);
		await p.eval(() => document.querySelector('a.u-brand').click());
		await at(p, `${BASE}/admin`, DASHBOARD);
		is(await p.eval(() => L.env.dispatchpath.join('/')) == 'admin/dashboard', `the logo leads to the dashboard, ${who}`);
	});
	person(`the kept address of LuCI's overview, ${who}`, 'cortex', { phone }, async (p, s) => {
		await p.goto(s.url + OVERVIEW);
		await signin(p);
		await at(p, DASH, DASHBOARD);
		is(true, `the kept address of LuCI's overview, ${who}`);
	});
	person(`a page asked for before, ${who}`, 'cortex', { phone }, async (p, s) => {
		await p.goto(s.url + TOPOLOGY);
		await signin(p);
		await at(p, TOPOLOGY, DASHBOARD);
		is(true, `a page asked for before, ${who}`);
	});
	for (const path of [ '/', OVERVIEW ])
		person(`a new router, ${path}, ${who}`, 'cortex', { phone, setup: false }, async (p, s) => {
			await p.goto(s.url + path);
			await signin(p);
			await at(p, `${BASE}/admin/setup`, '#view');
			is(true, `a new router opens the setup assistant from ${path}, ${who}`);
		});
}
person("LuCI's own theme", 'bootstrap', {}, async (p, s) => {
	await p.goto(s.url + OVERVIEW);
	await signin(p);
	await at(p, DASH, DASHBOARD);
	await p.eval(() => document.querySelector('header a.brand').click());
	await at(p, `${BASE}/`, DASHBOARD);
	is(true, "LuCI's own theme: its logo leads to the dashboard");
});
await Promise.all(Array.from({ length: 3 }, async () => { for (let a; (a = people.shift()); ) await go(a); }));
await browser.close();
console.log(`the first page: ${checks - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
