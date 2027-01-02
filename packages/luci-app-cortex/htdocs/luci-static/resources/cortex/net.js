'use strict';
'require baseclass';
'require request';
'require rpc';
'require poll';
'require uci';
'require view';
'require cortex.e as E';

/*
 * What a person waits for: a page's calls, one answer at a time.
 *
 * - The router answers one call after the other, and its web server sends
 *   each answer of a batch as soon as it has it. LuCI waits for the last
 *   one; here every caller gets its answer when it arrives. The slow reads
 *   (SLOW) are asked last and one by one, so nothing quick waits behind
 *   them, and a read asked twice while a page opens is sent once.
 * - A view with a `late` list opens with what is known; its render() must
 *   not wait for a call. A read answered before (KEEP) gives its last
 *   answer at once and is asked again behind the first picture; a read of
 *   the list without a last answer fails with e.late. When the view shows,
 *   the functions it gave to data.poll() run and get the new answers
 *   ("Updating…" in the header until then).
 * - A view with `redraw` as well (the settings pages) is loaded and drawn
 *   once more from the new answers, without further calls, unless its user
 *   is already at work on it: then the header says how old they are. The
 *   calls in its `now` list, what a form starts from, are always waited for.
 * - Last answers live in this page, and in sessionStorage from one page to
 *   the next: without passwords, for this LuCI session only, STALE long at
 *   most, never after a sign-out (forget(); the sign-in page removes them
 *   too), and not after a call that may have changed something.
 * - start() and leave(): the theme replaces a view without loading
 *   a page (menu-cortex.js).
 * - The router's event stream says when an answer is out of date (below,
 *   "The router's news"): what has not changed is not asked again.
 *
 * Licensed to the public under the Apache License 2.0.
 */

/* reads that take long, in ms on the G-2425G (2026-12-29): sent last, in this
   order. The firmware's own (gpon, slot, wireless, voice) may be faster in a
   newer one; asked one by one they only cost a round trip more then */
const SLOW = {
	'cortex.update.status': 14, 'uci.changes': 19, 'cortex.clientid.list': 31, 'cortex.gpon.status': 48, 'cortex.latency.histories': 62,
	'g2425g.slot.status': 71, 'luci-rpc.getWirelessDevices': 129, 'cortex.latency.history': 140, 'cortex.voice.status': 590
};
/* reads whose last answer may show until the new one is there. Not uci get
   (forms start from the router's settings) and nothing of the phone */
const KEEP = new Set([ 'system.board', 'system.info', 'network.interface.dump',
	'luci-rpc.getNetworkDevices', 'luci-rpc.getWirelessDevices', 'luci-rpc.getHostHints', 'luci-rpc.getDHCPLeases', 'luci.getBuiltinEthernetPorts',
	'iwinfo.info', 'iwinfo.assoclist', 'g2425g.slot.status',
	'cortex.clientid.list', 'cortex.clientid.get_settings', 'cortex.chanai.status', 'cortex.update.status', 'cortex.isp.status', 'cortex.wan.certs', 'cortex.wan.usage',
	'cortex.latency.status', 'cortex.latency.histories', 'cortex.latency.history', 'cortex.latency.icons', 'cortex.health.status', 'cortex.speedtest.status', 'cortex.speedtest.history',
	'cortex.hw.gpon', 'cortex.hw.offload', 'cortex.hw.radios', 'cortex.gpon.status', 'cortex.multiwan.status', 'iwinfo.freqlist' ]);
/* from this time on a call goes out alone */
const ONE = 40;
/* file reads that may: the bridge tables and the port names */
const KEEP_PATH = /^\/(sys\/class\/net|usr\/share\/nlbwmon)\//;
/* other reads, by their method; any other call may change something: the last
   answers are not used after it (tests/net knows them all) */
const READ = /\.(get\w*|status|list|info|board|dump|histor(y|ies)|read|stat|changes|access|call_log|fxs|logo|wans|scan|temperature|txpowerlist|countrylist|query|live|counts|kept|apps|app_hours|air|radio|links|day)$/;
/* not reads, but nothing a page shows changes with them */
const ASIDE = new Set([ 'cortex.live.watch', 'cortex.live.page', 'cortex.live.sample', 'cortex.update.check', 'cortex.voice.call_log_seen', 'cortex.pagereports.add' ]);
const COUNTERS = 'network.device.status';	/* asked for each time */
/* asked by the page's frame, not by a view: the "Unsaved Changes" mark (LuCI)
   and whether the setup wizard opens (menu-cortex.js) */
const FRAME = new Set([ 'uci.changes', 'cortex.setup.status' ]);

/* sessionStorage: the last answers, and the clients seen earlier (data.js).
   The sign-in page removes both (theme, header.ut) */
const STORE = 'cortex.last', SEEN = 'cortex.seen';
const STALE = 600000;	/* ms */
/* fields that never stay: names of secrets, and the 802.11r peers' lines, which hold keys */
const SECRET = /key|pass|psk|secret|token|r[01]kh/i;

const last = new Map();		/* call -> { t, text }: its newest answer */
const fresh = new Map();	/* the answers since this page opened */
const fly = new Map();		/* call -> promise of the answer on its way */
let writes = 0;
let page = null;		/* the view that opens or shows */
let begun = false, starting = false;	/* the first view; start() */
let first = [];			/* idle() before the first one */
let forgot = false;

const reply = (text) => ({ ok: true, status: 200, statusText: 'OK', text: () => text, json: () => JSON.parse(text) });

/* [ name, may be shared, may be kept ] of a call */
function kind(m) {
	const [ , obj, method, args ] = m.params, name = `${obj}.${method}`;
	const rrd = name == 'file.exec' && args?.command == '/usr/bin/rrdtool' && args.params?.[0] == 'fetch';
	const keep = rrd || KEEP.has(name) || (obj == 'file' && KEEP_PATH.test(args?.path));

	/* a question that the news go on from (args.watch) has an answer of its own each time */
	return [ name, keep || (READ.test(name) && name != COUNTERS && !args?.watch), keep ];
}

/* whose answers they are: a hash of the LuCI session */
function owner() {
	let h = 2166136261;

	for (const c of String(L.env.sessionid))
		h = Math.imul(h ^ c.charCodeAt(0), 16777619);

	return `${L.env.resource_version}/${(h >>> 0).toString(36)}`;
}

function drop(k) {
	try { sessionStorage.removeItem(k); } catch (e) {}
}

function restore() {
	try {
		const s = JSON.parse(sessionStorage.getItem(STORE) || 'null');

		if (s?.o == owner())
			s.d.forEach(([ k, e ]) => last.set(k, e));
	}
	catch (e) {}
	drop(STORE);
}

function save() {
	if (forgot || !L.env.sessionid)
		return;

	const clean = (text) => SECRET.test(text) ? JSON.stringify(JSON.parse(text), (n, v) => SECRET.test(n) ? undefined : v) : text;

	try {
		sessionStorage.setItem(STORE, JSON.stringify({ o: owner(),
			d: Array.from(last).filter(([ , e ]) => Date.now() - e.t < STALE).map(([ k, e ]) => [ k, { t: e.t, text: clean(e.text) } ]) }));
	}
	catch (e) { drop(STORE); }
}

/* each(text) for every element of a JSON array of objects, as soon as it is complete */
function splitter(each) {
	let at = 0, depth = 0, str = false, start = 0;

	return (text) => {
		for (; at < text.length; at++) {
			const c = text.charCodeAt(at);

			if (str) {
				if (c == 92) at++;
				else if (c == 34) str = false;
			}
			else if (c == 34) str = true;
			else if (c == 123 || c == 91) { if (++depth == 2) start = at; }
			else if ((c == 125 || c == 93) && --depth == 1) each(text.slice(start, at + 1));
		}
	};
}

const post = request.request;

/* asks a list of calls in one request; resolves when all are answered */
function batch(list) {
	/* nothing moves past a call that may change something */
	if (list.every((c) => c.read))
		list.sort((a, b) => (SLOW[a.name] || 0) - (SLOW[b.name] || 0));

	let n = 0;
	const take = splitter((text) => list[n++]?.done(text));

	/* LuCI may still be finding out the address */
	return post.call(request, L.probeRPCBaseURL(), Object.assign({}, list[0].opt, {
		nobatch: true, headers: { 'Content-Type': 'application/json' },
		content: (xhr) => {
			xhr.addEventListener('readystatechange', () => { if (xhr.readyState == 3 && xhr.status == 200) take(xhr.responseText); });
			return JSON.stringify(list.map((c) => c.msg));
		}
	})).then((res) => {
		if (res.status == 200)
			take(res.text());
		throw new Error('No related RPC reply');
	}).catch((e) => list.slice(n).forEach((c) => c.fail(e)));
}

/*
 * The quick calls go out together. The slow ones follow one by one when no
 * quick one is on its way, so a click or the next view waits for one of
 * them at most.
 */
let queue = [], timer = 0, quick = 0, slow = false;

function flush() {
	timer = 0;
	/* the calls of render() go out with those that waited behind the first picture */
	if (page?.drawing)
		return;

	const take = (want) => {
		const ready = queue.filter((c) => (SLOW[c.name] >= ONE) == want && !(c.wait && page?.opening));
		const out = want ? ready.sort((a, b) => SLOW[a.name] - SLOW[b.name]).slice(0, 1) : ready;

		queue = queue.filter((c) => !out.includes(c));
		return out;
	};
	let list = take(false);

	if (list.length) {
		quick++;
		batch(list).then(() => { quick--; flush(); });
	}
	else if (!quick && !slow && (list = take(true)).length) {
		slow = true;
		batch(list).then(() => { slow = false; flush(); });
	}
}

function soon() {
	timer ||= window.setTimeout(flush, 0);
}

/* key: null for a call that is not shared; wait: behind the first picture */
function send(msg, opt, name, key, keep, wait) {
	const w = writes, v = seal(name);
	const p = new Promise((resolve, reject) => {
		const over = () => { if (fly.get(key) === p) fly.delete(key); };

		queue.push({ msg, opt, name, wait, read: key != null || READ.test(name),
			done: (text) => {
				over();
				if (key != null && w == writes && text.indexOf('"result":[0') >= 0) {
					/* a change that came meanwhile: only as a last answer */
					if (v == seal(name)) fresh.set(key, text);
					if (keep) last.set(key, { t: Date.now(), text, v });
				}
				resolve(reply(text));
			},
			fail: (e) => { over(); reject(e); } });
	});

	if (key != null)
		fly.set(key, p);
	soon();

	return p;
}

/* settings on their way to the router: a page move now would take them along (menu-cortex.js waits) */
let held = 0;
const hold = (p) => { held++; return Promise.resolve(p).finally(() => { held--; }); };
const uciSave = uci.save;

uci.save = function() { return hold(uciSave.apply(this, arguments)); };

/* something may have changed: nothing asked before counts any more */
function changed() {
	writes++;
	fly.clear();
	fresh.clear();
	last.clear();
	brought.clear();
}

/* what a service answered, as the stream brought it (cortex-live calls()): the
   page's own question gets it while it comes */
const brought = new Map();	/* call -> { feed, text } */
const late = () => Object.assign(new Error('not answered yet'), { late: true });

function ask(msg, opt) {
	const [ name, shared, keep ] = kind(msg);
	const key = shared ? `${name} ${JSON.stringify(msg.params[3])}` : null;

	if (key == null) {
		if (!READ.test(name) && !ASIDE.has(name)) changed();
		return send(msg, opt, name, null);
	}
	if (brought.has(key) && line?.up && line.fed.has(brought.get(key).feed))
		return Promise.resolve(reply(brought.get(key).text));
	if (keep && holds(name, last.get(key)))
		return Promise.resolve(reply(last.get(key).text));
	/* one page's opening asks the same thing once */
	if (page?.busy && fresh.has(key))
		return Promise.resolve(reply(fresh.get(key)));

	const list = page?.opening && page.late;
	const e = keep && list && !page.view.now?.includes(name) ? last.get(key) : null, known = e && Date.now() - e.t < STALE;

	if (known || (list && list.includes(name))) {
		const p = fly.get(key) || send(msg, opt, name, key, keep, true);

		p.catch(() => {});
		page.behind.push(p);
		if (known) {
			page.since = Math.min(page.since, e.t);
			return Promise.resolve(reply(e.text));
		}
		page.missing = true;
		return Promise.reject(late());
	}

	return fly.get(key) || send(msg, opt, name, key, keep);
}

/* LuCI's request.request(): single ubus calls come here, the rest passes */
request.request = function(target, options) {
	const m = options?.content;

	if (options?.method != 'POST' || options.nobatch === true || m?.method != 'call' || !Array.isArray(m.params) ||
	    typeof target != 'string' || target.indexOf(rpc.getBaseURL()) != 0) {
		/* LuCI's own forms: Save & Apply is one */
		if (String(options?.method).toUpperCase() == 'POST' && String(target).indexOf(L.env.scriptname) == 0)
			changed();

		return post.apply(this, arguments);
	}

	return ask(m, options);
};

/* the session ended: LuCI asks session access after a refused call */
rpc.addInterceptor((msg, req) => { if (msg?.error?.code == -32002 && req?.object == 'session') forget(); });

function forget() {
	forgot = true;
	hang();
	last.clear();
	fresh.clear();
	drop(STORE);
	drop(SEEN);
}

/* the header's "Updating…" while the page shows answers older than a view's
   own refresh would, or misses some */
const MARK = 10000;

function mark(p, stays) {
	const old = p && Date.now() - p.since;
	const as = p && Number.isFinite(p.since) ? _('Shown as of %s').format(new Date(p.since).toLocaleTimeString()) : null;

	document.body.classList.toggle('cx-old', !!p && !stays);
	document.querySelector('[data-indicator="cx-old"]')?.remove();
	if (p && (p.missing || (as && old > MARK)))
		document.getElementById('indicators')?.prepend(E('span', { 'data-indicator': 'cx-old', 'role': 'status',
			'title': as, 'click': stays ? () => location.reload() : null },
			[ !stays ? _('Updating…') : p.missing ? _('Parts are missing. Load again') : as ]));
}

/* a settings page once more, from the new answers */
function redraw(p) {
	const v = p.view, is = v.constructor.prototype, root = document.querySelector('#view > *');

	return Promise.allSettled(p.behind).then(() => page === p ? is.load.call(v) : null).then((r) => {
		if (page !== p)
			return;
		/* a click counts while nothing is missing, or when it opened an editor */
		p.kept = p.typed || (p.used && !p.missing) || !!root?.querySelector('.u-back') || !root?.isConnected || /u-pnl-open|modal-overlay-active/.test(document.body.className);

		return p.kept ? null : Promise.resolve(is.render.call(v, r)).then((node) => root.replaceWith(node));
	});
}

/* the view stands: ask what waited, and draw the new answers as they come */
function shown(p) {
	const run = (fn) => { try { return Promise.resolve(fn()).catch(() => {}); } catch (e) { console.warn(e); } };

	p.opening = p.drawing = false;
	if (page !== p)
		return;

	const more = p.behind.length ? p.behind.concat(p.again.map(run)) : [];

	if (more.length && p.view.redraw)
		more.push(run(() => redraw(p).catch((e) => console.warn(e))));

	p.shown.forEach(run);

	if (more.length)
		mark(p);
	soon();
	Promise.allSettled(more).then(() => {
		p.busy = false;
		if (page !== p)
			return;
		mark(p.kept ? p : null, true);
		p.idle.forEach(run);
		p.idle = null;
	});
}

/* every view passes here: LuCI starts load() and render() in __init__ */
const init = view.prototype.__init__;

view.prototype.__init__ = function() {
	/* L.require() starts every view it loads. Only the page's own first
	   view may do that, all others go through start() */
	if (begun && !starting)
		return;
	begun = true;

	/* a link into a settings page (#new, #latency) waits: it may open a form */
	const p = page = { view: this, late: this.redraw && location.hash ? null : this.late, opening: true, busy: true, since: Infinity, behind: [], again: [], idle: first, leave: [], shown: [] };
	/* a view replaced meanwhile ends here */
	const gone = () => new Promise(() => {});
	const step = (name, done) => {
		const fn = this[name];

		this[name] = (...a) => page !== p ? gone() : new Promise((ok) => ok(fn.apply(this, a))).then((r) => {
			if (page !== p) return gone();
			done?.();
			return r;
		}, (e) => {
			if (page !== p) return gone();
			window.setTimeout(shown, 0, p);
			throw e;
		});
	};

	first = [];
	fresh.clear();
	step('load', () => { p.drawing = !!p.late; });
	step('render', () => window.setTimeout(shown, 0, p));

	return init.apply(this, arguments);
};

/*
 * The router's news. cortex-live counts the changes of a few topics and
 * tells the numbers on one event stream per tab, only while the tab is on
 * show. While it is up, an answer asked after the last change of its topics
 * is still what the router would say, and is not asked again. Without the
 * stream nothing counts and every page polls.
 *
 * What changes all the time comes as a feed (cortex-live FEEDS), only while
 * the view that wants it shows. A tab with feeds has its one stream on an
 * object of its own (cortex.live page), which brings the news and the
 * counters as well.
 */
/* a read -> the topics that tell when it is out of date, and the age (s)
   at which it is asked again all the same */
const COVER = {
	'network.interface.dump': [ 'net', 60 ], 'luci-rpc.getNetworkDevices': [ 'net', 60 ], 'iwinfo.info': [ 'net', 25 ],
	'luci-rpc.getWirelessDevices': [ 'net', 120 ], 'system.board': [ 'net', 600 ], 'luci.getBuiltinEthernetPorts': [ 'net', 600 ],
	'luci-rpc.getHostHints': [ 'clients', 60 ], 'luci-rpc.getDHCPLeases': [ 'clients', 60 ],
	'cortex.clientid.list': [ 'clients', 25 ], 'iwinfo.assoclist': [ 'clients', 25 ],
	'file.list': [ 'net clients', 60 ], 'file.read': [ 'net clients', 60 ]	/* the bridge tables (KEEP_PATH) */
};
const OWN_AGAIN = 30000;	/* ms: so often a feed that did not come is asked for again */
const WAIT_MAX = 300000, AWAKE = 1500000;	/* ms: the longest wait before a new try; a tab whose page polls asks this often, also hidden, so it stays signed in as before */

let line = null;	/* the stream: { ctl, up, fast (counters come), born, page (its own object, null: asked and refused), fed (the feeds that came), given (those the router said yes to) } */
let said = null;	/* what the router told last: { epoch, ver } */
let tries = 0, again = 0, renew = 0, back = 0, lease = 0, used = false;
let hear = [];		/* [ topics, fn, stays ] of the view on show; one that stays is the whole page's */
let rate = null;	/* { names, fn }: the counters it wants */
const feeds = new Map();	/* name -> { take, open, lost }: the feeds it wants, see feed() */
let nudged = 0, later = 0;

const topics = (name) => COVER[name]?.[0].split(' ') ?? [];
const run = (fn) => { try { Promise.resolve(fn()).catch(() => {}); } catch (e) { console.warn(e); } };

function seal(name) {
	const t = topics(name);

	return said && t.length && t.every((n) => n in said.ver) ? `${said.epoch} ${t.map((n) => said.ver[n])}` : null;
}

const holds = (name, e) => line?.up && e?.v && e.v == seal(name) && Math.abs(Date.now() - e.t) < COVER[name][1] * 1000;

/* a topic whose number is new has changed; numbers only grow */
function learn({ epoch, ver }) {
	const old = said, same = old?.epoch == epoch;

	said = { epoch, ver: same ? Object.assign({}, old.ver) : {} };
	for (const n in ver)
		said.ver[n] = Math.max(ver[n], said.ver[n] ?? 0);

	const hit = old ? Object.keys(said.ver).filter((n) => !same || said.ver[n] != old.ver[n]) : [];
	const of = (list) => list.some((n) => hit.includes(n));

	/* a service says so itself: what its feed brought is older */
	if (hit.some((n) => n != 'net' && n != 'clients')) brought.clear();

	/* an answer on its way may be from before the change */
	[ fly, fresh ].forEach((m) => m.forEach((p, k) => { if (of(topics(k.split(' ')[0]))) m.delete(k); }));
	hear.forEach(([ t, fn ]) => { if (of(t)) run(fn); });
}

/* the counters end with their lease: asked for again at two thirds of it */
function renewal() {
	window.clearTimeout(renew);
	if (rate?.names.length)
		renew = window.setTimeout(() => { if (line?.up) watch().catch(renewal); }, lease * 667);
}

/* these feeds do not come (now). Who wants to know is told, and they are asked for again */
function missing(list) {
	list = list.filter((f) => f.lost);
	if (!list.length)
		return;
	list.forEach((f) => run(f.lost));
	later ||= window.setTimeout(() => {
		later = 0;
		if (!line?.up || !feeds.size) return;
		if (line.page) watch().catch(renewal);
		else { hang(true); listen(); }
	}, OWN_AGAIN);
}

/* names the counters and feeds the view wants; the answer: the topics' numbers now, and what of them will come */
function watch() {
	const l = line, asked = l?.page ? Array.from(feeds) : [];

	return callWatch(rate?.names ?? [], ...(l?.page ? [ l.page, asked.map(([ name ]) => name) ] : [])).then((w) => {
		if (!w?.ver)
			throw new Error('no news from this router');
		lease = w.lease;
		renewal();
		if (line)
			line.fast = !!w.rates?.length;
		learn(w);
		if (line !== l)
			return;
		/* the view may want others by now */
		const now = asked.filter(([ name, f ]) => feeds.get(name) === f), yes = ([ name ]) => w.feeds?.includes(name);

		now.filter(yes).forEach(([ name, f ]) => {
			if (!l.given.has(name) && f.open) run(() => f.open(l.page));
			l.given.add(name);
		});
		missing(now.filter((e) => !yes(e)).map(([ , f ]) => f));
	});
}

/* the feeds the view wants are others: said once, or with a stream that can bring them */
function nudge() {
	nudged ||= window.setTimeout(() => {
		nudged = 0;
		if (line && line.page === undefined && !line.asks && feeds.size)
			hang(true);
		if (!line)
			listen();
		else if (line.page)
			watch().catch(() => { renewal(); missing(Array.from(feeds.values())); });
		else if (line.page === null)
			missing(Array.from(feeds.values()));
	}, 0);
}

/* quiet: another stream follows at once */
function hang(quiet) {
	const l = line;

	window.clearTimeout(again);
	window.clearTimeout(renew);
	line = null;
	l?.ctl.abort();
	if (l && !quiet) feeds.forEach((f) => f.lost && run(f.lost));
}

async function listen() {
	if (line || !used || forgot || document.hidden || !L.env.sessionid || !window.ReadableStream)
		return;

	const l = line = { ctl: new AbortController(), up: false, fast: false, born: Date.now(), asks: feeds.size > 0, fed: new Set(), given: new Set() }, dec = new TextDecoder();
	let buf = '', dog = 0, clean = false;
	const arm = () => { window.clearTimeout(dog); dog = window.setTimeout(() => l.ctl.abort(), rate && l.fast ? 5000 : 35000); };

	window.clearTimeout(again);
	arm();
	try {
		let on = 'cortex.live';

		if (l.asks) {
			const p = await callPage().catch(() => null);

			if (line !== l) throw new Error('left');
			l.page = p?.id ?? null;
			on = p?.stream ?? on;
			l.asks = false;
			if (!l.page) missing(Array.from(feeds.values()));
		}

		const res = await fetch(`${rpc.getBaseURL().replace(/\/+$/, '')}/subscribe/${on}`, { headers: { 'Authorization': `Bearer ${L.env.sessionid}` }, cache: 'no-store', signal: l.ctl.signal });
		const ok = /event-stream/.test(res.headers.get('Content-Type') || '');
		/* the router tells every change from now on; the numbers so far. Refused: LuCI says so if the session is over */
		const first = watch().then(() => {
			if (!ok || line !== l) throw new Error('no stream');
			l.up = true;
			arm();
			catchUp();
		});

		if (!ok)
			await first;
		first.catch(() => l.ctl.abort());

		/* a loop: a chain of promises would keep some 100 bytes for every event of a day */
		for (const rd = res.body.getReader(); ; ) {
			const { done, value } = await rd.read();

			if (done || line !== l) { clean = done; break; }
			arm();
			buf += dec.decode(value, { stream: true });
			for (let k; (k = buf.indexOf('\n\n')) >= 0; buf = buf.slice(k + 2)) {
				const m = /(?:^|\n)event: (\w+)\ndata: (.*)$/.exec(buf.slice(0, k));

				if (m?.[1] == 'rates') run(() => rate?.fn(JSON.parse(m[2])));
				else if (m?.[1] == 'changed') learn(JSON.parse(m[2]));
				else if (feeds.has(m?.[1])) {
					const d = JSON.parse(m[2]), key = d.of ? `${d.of[0]} ${JSON.stringify(d.of[1])}` : null;

					l.fed.add(m[1]);
					if (key) {
						/* a question on its way may get an older answer */
						fly.delete(key); fresh.delete(key); last.delete(key);
						d.r ? brought.set(key, { feed: m[1], text: JSON.stringify({ jsonrpc: '2.0', id: 0, result: [ 0, d.r ] }) }) : brought.delete(key);
					}
					run(() => feeds.get(m[1]).take(d));
					hear.forEach(([ t, fn ]) => { if (t.includes(m[1])) run(fn); });
				}
			}
		}
	}
	catch (e) {}
	window.clearTimeout(dog);
	if (line !== l)
		return;
	const stood = l.up && Date.now() - l.born > 5000;

	hang();
	if (stood) tries = 0;
	/* ended by the router: it wants to be asked again */
	again = window.setTimeout(listen, clean && stood ? 0 : Math.min(WAIT_MAX, 1000 * 2 ** tries++) * (0.5 + Math.random() / 2));
}

/* back on show: every poll once; what still counts comes from memory */
function catchUp() {
	if (back && poll.active()) poll.tick = 0;
	window.clearTimeout(back);
	back = 0;
}

const step = poll.step;
poll.step = () => document.hidden || step();
document.addEventListener('visibilitychange', () => {
	window.clearTimeout(back);
	back = 0;
	if (document.hidden)
		return hang();
	tries = 0;
	back = window.setTimeout(catchUp, 1000);
	listen();
});
window.addEventListener('online', () => { tries = 0; listen(); });
window.setInterval(() => { if (!forgot && L.env.sessionid && poll.active()) callAccess('ubus', 'session', 'access').catch(() => {}); }, AWAKE);

const callWatch = rpc.declare({ object: 'cortex.live', method: 'watch', params: [ 'rates', 'page', 'feeds' ], expect: { '': {} } });
const callPage = rpc.declare({ object: 'cortex.live', method: 'page', expect: { '': {} } });
const callAccess = rpc.declare({ object: 'session', method: 'access', params: [ 'scope', 'object', 'function' ] });

[ 'click', 'input', 'change' ].forEach((t) => document.addEventListener(t, (ev) => {
	if (page && ev.target.closest?.('#view'))
		page[t == 'click' ? 'used' : 'typed'] = true;
}, true));
restore();
window.addEventListener('pagehide', () => { hang(); save(); });
/* the back button after a sign-out: not this page from the browser's memory */
window.addEventListener('pageshow', (ev) => { if (ev.persisted && forgot) location.reload(); else if (ev.persisted) listen(); });

return baseclass.extend({
	SLOW, KEEP, SEEN, splitter, forget,
	/* known as a call that changes nothing on the page (tests/net) */
	reads: (name) => KEEP.has(name) || READ.test(name) || ASIDE.has(name),

	/* the time (ms) of the oldest answer the page still shows, Infinity when
	   something is missing, null when everything is new */
	old: () => page?.busy && page.behind.length ? page.since : null,

	/* run fn when the view shows, if its first answers were old or missing */
	again: (fn) => { page?.again.push(fn); },
	/* run fn once the page has everything it waits for */
	idle: (fn) => {
		if (page)
			return page.idle ? page.idle.push(fn) : fn();
		first.push(fn);
		/* a page without a view */
		window.setTimeout(() => { if (first.includes(fn)) { first = first.filter((f) => f !== fn); fn(); } }, 3000);
	},
	/* run fn when the view that is opening shows */
	onShow: (fn) => { page?.opening ? page.shown.push(fn) : fn(); },
	/* undo what a view did outside its own nodes (listeners on the
	   document, panels, timers) when it goes */
	onLeave: (fn) => { page?.leave.push(fn); },

	/* the stream is up */
	live: () => !!line?.up,
	/* something was typed or chosen in this view: a page that loads again would lose it */
	typed: () => !!page?.typed,
	/* the same as onNews() for every view of this page, when a view has the stream open: it opens none */
	onNewsAlways: (names, fn) => { hear.push([ names.split(' '), fn, true ]); },
	/* run fn when one of these topics changed, until the view goes or the function it returns is called */
	onNews: (names, fn) => {
		const h = [ names.split(' '), fn ];

		hear.push(h);
		used = true;
		page?.idle ? page.idle.push(listen) : listen();
		return () => { hear = hear.filter((x) => x !== h); };
	},
	/* fn(sample) for the counters of these devices while the view shows; again whenever they are others */
	rates: (names, fn) => {
		const same = String(rate?.names) == String(names);

		rate = { names, fn };
		if (!same && line) watch().catch(renewal);
	},

	/* fn(data) for a feed while the view shows, null to end it. After every
	   new stream the first data has all: true. Instead of fn: { take (the
	   fn), open(id): the router will send it, on the page's own stream with
	   this id, lost(): it ended or does not come now; net asks again by
	   itself }. false: no streams here */
	feed: (name, fn) => {
		const had = feeds.has(name);

		if (fn) feeds.set(name, fn.take ? fn : { take: fn });
		else { feeds.delete(name); line?.fed.delete(name); line?.given.delete(name); }
		used = true;
		/* who goes on from an answer waits for the stream; the others wait for the page */
		if (had != !!fn)
			page?.idle && !fn?.open ? page.idle.push(nudge) : nudge();
		return !!window.ReadableStream && !!L.env.sessionid && !forgot;
	},
	/* resolves when one of these topics or feeds has news, or after ms
	   without a stream; rest: after this long all the same. For a page that
	   follows a job step by step */
	next: (names, ms, rest = 15000) => new Promise((ok) => {
		const t0 = Date.now();
		let off = null;
		const end = () => { window.clearInterval(t); off?.(); ok(); };
		const t = window.setInterval(() => { if (!line?.up || Date.now() - t0 >= rest) end(); }, ms);
		const h = [ names.split(' '), end ];

		hear.push(h);
		used = true;
		if (!line) listen();
		off = () => { hear = hear.filter((x) => x !== h); };
	}),
	/* this feed is coming: what it says is newer than any answer */
	fed: (name) => !!line?.up && line.fed.has(name),

	/* a function that tells whether the view showing now still does: for work
	   that ends later */
	here: () => { const p = page; return () => page === p; },
	hold, held: () => held > 0,
	/* the session has ended */
	over: () => forgot,

	/* the page's own view has started: other views' modules may be loaded */
	begun: () => begun,

	start(v) {
		starting = true;
		try { return new v.constructor(); }
		finally { starting = false; }
	},

	/* the view goes, the page stays: its polls, listeners and typed but not
	   saved settings go with it */
	leave() {
		const p = page;

		page = null;
		begun = true;
		/* what waited for this page to be done waits for the next one */
		first = p?.idle || [];
		mark(null);
		hear = hear.filter((h) => h[2]); rate = null;
		/* the next view may want the same ones: told when it shows */
		if (feeds.size) first.push(nudge);
		feeds.clear();
		brought.clear();
		line?.fed.clear();
		line?.given.clear();
		p?.leave.forEach((fn) => { try { fn(); } catch (e) { console.warn(e); } });
		poll.queue.slice().forEach((e) => poll.remove(e.fn));
		poll.tick = 0;
		uci.unload(Object.keys(Object.assign({}, uci.state.values, uci.loaded, uci.state.creates)));
		uci.state.reorder = {};
		/* what it had not asked yet is not asked any more */
		queue.splice(0).forEach((c) => c.read && !FRAME.has(c.name) ? c.fail(late()) : queue.push(c));
		if (queue.length) soon();
	}
});
