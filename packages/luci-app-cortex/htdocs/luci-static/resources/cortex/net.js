'use strict';
'require baseclass';
'require request';
'require rpc';
'require poll';
'require uci';
'require view';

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
	'cortex.clientid.list', 'cortex.clientid.get_settings', 'cortex.chanai.status', 'cortex.update.status', 'cortex.isp.status', 'cortex.wan.certs',
	'cortex.latency.status', 'cortex.latency.histories', 'cortex.latency.history', 'cortex.latency.icons', 'cortex.health.status', 'cortex.speedtest.status', 'cortex.speedtest.history',
	'cortex.hw.gpon', 'cortex.hw.offload', 'cortex.gpon.status', 'cortex.multiwan.status', 'iwinfo.freqlist' ]);
/* from this time on a call goes out alone */
const ONE = 40;
/* file reads that may: the bridge tables and the port names */
const KEEP_PATH = /^\/(sys\/class\/net|usr\/share\/nlbwmon)\//;
/* other reads, by their method; any other call may change something: the last
   answers are not used after it (tests/net knows them all) */
const READ = /\.(get\w*|status|list|info|board|dump|histor(y|ies)|read|stat|changes|access|call_log|fxs|logo|wans|scan|temperature|txpowerlist|countrylist)$/;
/* not reads, but nothing a page shows changes with them */
const ASIDE = new Set([ 'cortex.update.check', 'cortex.voice.call_log_seen' ]);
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

	return [ name, keep || (READ.test(name) && name != COUNTERS), keep ];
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
	const w = writes;
	const p = new Promise((resolve, reject) => {
		const over = () => { if (fly.get(key) === p) fly.delete(key); };

		queue.push({ msg, opt, name, wait, read: key != null || name == COUNTERS,
			done: (text) => {
				over();
				if (key != null && w == writes && text.indexOf('"result":[0') >= 0) {
					fresh.set(key, text);
					if (keep) last.set(key, { t: Date.now(), text });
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

/* something may have changed: nothing asked before counts any more */
function changed() {
	writes++;
	fly.clear();
	fresh.clear();
	last.clear();
}

const late = () => Object.assign(new Error('not answered yet'), { late: true });

function ask(msg, opt) {
	const [ name, shared, keep ] = kind(msg);
	const key = shared ? `${name} ${JSON.stringify(msg.params[3])}` : null;

	if (key == null) {
		if (name != COUNTERS && !ASIDE.has(name)) changed();
		return send(msg, opt, name, null);
	}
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
	if (p && ((p.missing && !stays) || (as && old > MARK)))
		document.getElementById('indicators')?.prepend(E('span', { 'data-indicator': 'cx-old', 'role': 'status',
			'title': as }, [ stays ? as : _('Updating…') ]));
}

/* a settings page once more, from the new answers */
function redraw(p) {
	const v = p.view, is = v.constructor.prototype, root = document.querySelector('#view > *');

	return Promise.allSettled(p.behind).then(() => page === p ? is.load.call(v) : null).then((r) => {
		if (page !== p)
			return;
		p.kept = p.used || !root?.isConnected || /u-pnl-open|modal-overlay-active/.test(document.body.className);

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
		more.push(run(() => redraw(p)));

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

[ 'click', 'input', 'change' ].forEach((t) => document.addEventListener(t, (ev) => { if (page && ev.target.closest?.('#view')) page.used = true; }, true));
restore();
window.addEventListener('pagehide', save);
/* the back button after a sign-out: not this page from the browser's memory */
window.addEventListener('pageshow', (ev) => { if (ev.persisted && forgot) location.reload(); });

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
