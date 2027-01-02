/*
 * A router on this computer, for the pages: the packages' own files, LuCI, and
 * the answers of routers.mjs, on a free port of 127.0.0.1. Its event stream is
 * a small cortex-live: it sends what a test says.
 */
import http from 'node:http';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { router } from './routers.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
const { UCODE, UCODE_SO, CORTEX_PACKAGES, LUCI_WWW } = process.env;
const WWW = [ ...process.env.HOME_ROOT ? [ join(process.env.HOME_ROOT, 'www') ] : [], join(CORTEX_PACKAGES, 'luci-app-cortex/htdocs'), join(CORTEX_PACKAGES, 'luci-theme-cortex/htdocs'), LUCI_WWW ];
const THEME = join(CORTEX_PACKAGES, 'luci-theme-cortex/ucode/template/themes/cortex');
const MENU = JSON.parse(readFileSync(join(CORTEX_PACKAGES, 'luci-app-cortex/root/usr/share/luci/menu.d/luci-app-cortex.json'), 'utf8'));
/* the feeds that are a service's answer: name -> [ call, arguments ], from cortex-live itself */
const CALLS = Object.fromEntries([ ...readFileSync(join(CORTEX_PACKAGES, 'luci-app-cortex/root/usr/sbin/cortex-live'), 'utf8')
	.matchAll(/^\t(\w+): calls\(\d+, '([^']+)', '([^']+)'(?:, \{ (\w+): '([^']+)' \})?\)/gm) ].map(([ , f, o, m, k, v ]) => [ f, [ `${o}.${m}`, k ? { [k]: v } : {} ] ]));
const pages = new Map();

/* every page of ours: path -> view */
export const VIEWS = Object.fromEntries(Object.entries(MENU).filter(([ , n ]) => n.action?.type == 'view').map(([ p, n ]) => [ p, n.action.path ]));

function menu() {
	const tree = { children: { admin: { satisfied: true, title: 'Administration', children: {} } }, satisfied: true };

	for (const [ path, spec ] of Object.entries(MENU)) {
		let node = tree;
		for (const p of path.split('/')) node = (node.children ??= {})[p] ??= { satisfied: true };
		const { depends, ...rest } = spec;
		Object.assign(node, rest);
	}
	return tree;
}

function page(path) {
	if (!pages.has(path))
		pages.set(path, execFileSync(UCODE, [ '-L', join(HERE, 'mods/*.uc'), '-L', join(UCODE_SO, '*.so'), join(HERE, 'page.uc'), VIEWS[path] ?? 'cortex/dashboard', path, MENU[path]?.title ?? '' ],
			{ env: { ...process.env, DOCUMENT_ROOT: join(CORTEX_PACKAGES, 'luci-theme-cortex/htdocs'), THEME_TEMPLATES: THEME, HTTP_HOST: '127.0.0.1' }, maxBuffer: 1 << 26 }));
	const all = pages.get(path), n = all.indexOf(10);
	return { headers: JSON.parse(all.subarray(0, n)), body: all.subarray(n + 1) };
}

export async function serve(id, change) {
	const r = router(id), missing = new Set(), lost = [];
	change?.(r);

	/* live: false: an older firmware without the stream */
	const s = { router: r, live: true, lines: new Map(), opened: 0, ver: { net: 1, clients: 1 }, watched: [], feeds: {}, missing, lost, hooks: {} };
	let n = 0;

	const write = (a, ev, d) => a.write(`event: ${ev}\ndata: ${JSON.stringify(d)}\n\n`);
	const told = (f) => { const v = r.answers[CALLS[f][0]]; return { of: CALLS[f], ...(v == null ? {} : { r: typeof v == 'function' ? v(CALLS[f][1]) : v }) }; };
	const call = ([ , obj, method, args ]) => {
		/* as rpcd: a number that needs more than 32 bits is no number of a plugin's method */
		if (obj.startsWith('cortex.') && Object.values(args ?? {}).some((v) => typeof v == 'number' && Math.abs(v) > 0x7fffffff)) return [ 2 ];
		const name = `${obj}.${method}`;

		if (s.hooks[name]) {
			const a = s.hooks[name](args ?? {});
			if (a !== undefined) return a === null ? [ 4 ] : [ 0, a ];
		}
		if (obj == 'cortex.live' && method != 'sample') {
			if (!s.live) return [ 4 ];
			if (method == 'page') {
				const id = (++n).toString(16).padStart(16, '0');
				s.feeds[id] = [];
				return [ 0, { id, stream: `cortex.live.page.${id}` } ];
			}
			s.watched.push(args);
			const r = { epoch: 'bench', ver: s.ver, lease: 30, rates: args.rates ?? [] };
			if (!(args.page in s.feeds)) return [ 0, r ];
			const more = (args.feeds ?? []).filter((f) => !s.feeds[args.page].includes(f));
			s.feeds[args.page] = args.feeds ?? [];
			/* what a service answers comes at once, then when it is another answer */
			setTimeout(() => more.forEach((f) => s.lines.forEach((id, a) => { if (id == args.page && (f in CALLS || f == 'log')) write(a, f, { all: true, ...f in CALLS ? told(f) : {} }); })), 50);
			return [ 0, { ...r, feeds: args.feeds ?? [] } ];
		}
		const a = r.answers[name];
		const v = typeof a == 'function' ? a(args ?? {}) : a;

		if (a === undefined) missing.add(name);
		return v == null ? [ 4 ] : [ 0, v ];
	};

	const srv = http.createServer((q, a) => {
		const path = decodeURIComponent(new URL(q.url, 'http://x').pathname);
		/* tests/home: LuCI itself answers, not page.uc */
		if (s.luci && (path == '/' || /^\/cgi-bin\/luci(\/|$)/.test(path))) return s.luci(q, a);
		const send = (body, type = 'application/json', code = 200, more = {}) => { a.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', ...more }); a.end(body); };

		if (q.method == 'POST') {
			let text = '';
			q.on('data', (d) => text += d);
			return q.on('end', () => {
				if (path.startsWith('/cgi-bin/cgi-exec')) {
					const c = decodeURIComponent(/command=([^&]*)/.exec(text)?.[1] ?? '').replace(/\+/g, ' ').replace(/\\/g, '').split(' ');
					return send(r.answers['file.exec']({ command: c[0], params: c.slice(1) }).stdout, 'text/plain');
				}
				if (!/^[[{]/.test(text)) return send('{}');
				const body = JSON.parse(text), one = (m) => ({ jsonrpc: '2.0', id: m.id, result: m.method == 'call' ? call(m.params) : {} });
				send(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body)));
			});
		}
		if (path.startsWith('/ubus/subscribe/')) {
			const name = path.slice(16), id = name.startsWith('cortex.live.page.') ? name.slice(17) : null;

			if (!s.live || (id && !(id in s.feeds))) return send('{}', 'application/json');
			a.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
			a.write('event: beat\ndata: {}\n\n');
			s.opened++;
			s.lines.set(a, id);
			return q.on('close', () => { s.lines.delete(a); if (id) delete s.feeds[id]; });
		}
		if (path.startsWith('/luci-static/')) {
			const file = WWW.map((d) => join(d, normalize(path))).find((f) => existsSync(f) && statSync(f).isFile());
			if (!file) { lost.push(path); return send('not found', 'text/plain', 404); }
			return send(readFileSync(file), TYPES[extname(file)] ?? 'application/octet-stream');
		}
		if (path == '/cgi-bin/luci/admin/menu') return send(JSON.stringify(menu()));
		if (path.startsWith('/cgi-bin/luci/')) {
			const p = page(path.slice(14).replace(/\/$/, ''));
			return send(p.body, 'text/html; charset=UTF-8', 200, p.headers);
		}
		send('not found', 'text/plain', 404);
	});

	await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
	s.url = `http://127.0.0.1:${srv.address().port}`;
	s.at = (path) => `${s.url}/cgi-bin/luci/${path}`;
	/* an event for every stream; a feed: only for the pages that want it */
	s.say = (ev, d) => s.lines.forEach((id, a) => write(a, ev, d));
	s.feed = (name, d) => { let k = 0; s.lines.forEach((id, a) => { if (s.feeds[id]?.includes(name)) { write(a, name, d); k++; } }); return k; };
	/* a service has another answer now */
	s.tell = (f) => s.feed(f, told(f));
	s.changed = (...t) => { t.forEach((x) => s.ver[x] = (s.ver[x] ?? 0) + 1); s.say('changed', { epoch: 'bench', ver: s.ver }); };
	s.cut = () => s.lines.forEach((id, a) => a.destroy());
	s.wants = (name) => Object.values(s.feeds).some((f) => f.includes(name));
	s.close = () => { srv.closeAllConnections(); srv.close(); };
	return s;
}
