'use strict';
'require baseclass';
'require dom';
'require rpc';
'require ui';
'require cortex.data as data';
'require cortex.net as net';
'require cortex.ui as cui';

/*
 * Insights > Flows: the connections the recorder (cortex-flowd) keeps, or
 * the ones that are open now (Live). Filters, search and counts are the
 * recorder's: what the lists offer is what the whole table holds, not what
 * is loaded. Which side of a flow is ours, and the country and name of the
 * other side, come with each flow; nothing here guesses them.
 *
 * One question brings the picture (the list, the counts, the recorder's
 * state), then the router tells what changes, filtered by the recorder as the
 * list was, on the page's event stream (cortex/net.js, stream()). Each
 * message goes from one number to the next; after a gap the page asks once
 * more. Without the stream Live asks again at the chosen interval.
 * Licensed to the public under the Apache License 2.0.
 */

/* what query and live take alike */
const FILTERS = [ 'status', 'search', 'addrs', 'since', 'direction', 'proto', 'ports', 'country', 'src', 'dst', 'policy', 'hosts' ];
const declare = (method, params) => rpc.declare({ object: 'cortex.flows', method, params, expect: { '': {} }, reject: true });
const CALL = {
	history: declare('query', FILTERS.concat('offset', 'limit', 'counts', 'watch')),
	live: declare('live', FILTERS.concat('offset', 'limit', 'counts', 'watch')),
	setMode: declare('set_mode', [ 'mode' ]),
	/* a stream of this page's own: { id, stream } */
	open: rpc.declare({ object: 'cortex.live', method: 'flows', expect: { '': {} }, reject: true })
};
const ask = (method, f, ...more) => CALL[method](...FILTERS.map((k) => f[k]), ...more);

/* rows per request: what fills a tall screen twice; all the recorder gives at once */
const PAGE = { history: 100, live: 500 };
const EXPORT = 200, EXPORT_MAX = 100000;
const VALUES = 250;		/* values per list in counts */
const INTERVALS = [ 10, 30, 45, 60 ];
/* ms between two full questions, at least: after a gap; when the router had
   more news than a message holds; when its counts may be a little off (a full
   filter list, a forgotten name, a time filter); in any case */
const AGAIN = { gap: 2000, flood: 10000, drift: 60000, always: 300000 };
const GRACE = 4000;		/* ms that the stream may be away before the page asks by itself */
const CALM = 5000;		/* ms between two new orders of the filter lists, and two looks at the clock in Live */
const DEEP = 5;			/* answers of EXPORT rows asked again for a list that is scrolled */
const TRIM = 600;		/* rows of History kept while its top is on show */
const PHONE = '(max-width: 768px)';

const SERVICES = {
	21: 'FTP', 22: 'SSH', 23: 'Telnet', 25: 'SMTP', 53: 'DNS', 80: 'HTTP', 110: 'POP3', 123: 'NTP',
	143: 'IMAP', 443: 'HTTPS', 445: 'SMB', 465: 'SMTPS', 587: 'Submission', 853: 'DoT', 993: 'IMAPS', 995: 'POP3S',
	1194: 'OpenVPN', 1883: 'MQTT', 3306: 'MySQL', 3389: 'RDP', 5060: 'SIP', 5061: 'SIPS', 5228: 'Google Push',
	8080: 'HTTP-Alt', 8443: 'HTTPS-Alt', 8883: 'MQTT/TLS', 9100: 'Printer', 51820: 'WireGuard'
};
const DIRECTION = { incoming: _('Incoming'), outgoing: _('Outgoing'), internal: _('Internal') };
const MODE = { off: _('Off'), blocked: _('Blocked Only'), all: _('All Traffic') };
const AGES = [ [ 3600, _('Last hour') ], [ 21600, _('Last 6 hours') ], [ 86400, _('Last 24 hours') ] ];

/* flags.png: 20 x 15 px flags of flag-icons (MIT, flags-licence.txt), 20 in a row, in this order */
const FLAGS = (
	'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC ' +
	'CD CF CG CH CI CK CL CM CN CO CP CR CU CV CW CX CY CZ DE DG DJ DK DM DO DZ EC EE EG EH ER ES ET EU FI FJ FK FM FO FR ' +
	'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU IC ID IE IL IM IN IO IQ IR IS IT JE JM JO ' +
	'JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS ' +
	'MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PC PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS ' +
	'RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ ' +
	'UA UG UM UN US UY UZ VA VC VE VG VI VN VU WF WS XK XX YE YT ZA ZM ZW').split(' ');

const regions = (() => { try { return new Intl.DisplayNames([ 'en' ], { type: 'region' }); } catch (e) { return null; } })();

function countryName(cc) {
	if (!cc || cc == 'unknown') return _('Unknown');
	try { return regions?.of(cc) || cc; } catch (e) { return cc; }
}

function flag(cc) {
	const i = FLAGS.indexOf(cc);

	return i < 0 ? E('span', { 'class': 'u-flag u-flag-txt' }, [ cc ]) :
		E('span', { 'class': 'u-flag', 'role': 'img', 'aria-label': countryName(cc), 'style': `background-position:${-16 * (i % 20)}px ${-12 * Math.floor(i / 20)}px` });
}

const country = (cc) => E('span', { 'class': 'u-fl-side' }, [ FLAGS.includes(cc) ? flag(cc) : '', E('span', {}, [ countryName(cc) ]) ]);

function service(port, proto) {
	if (!+port) return String(proto || _('Other')).toUpperCase();
	return SERVICES[port] || `${String(proto || '').toUpperCase()}/${port}`.replace(/^\//, '');
}

const when = (t, o) => new Date(t * 1000).toLocaleString(undefined, Object.assign({ hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }, o));
const clock = (t) => when(t);
const stamp = (t) => _('%s at %s').format(new Date(t * 1000).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }), clock(t));
const now = () => Math.floor(Date.now() / 1000);

/* the table: cui's, with its Customize Columns, drawn as rows of 24 px with a filter in each title */
const FlowTable = cui.Table.extend({
	/* Rows that did not change stay as they are, and what is on show stays in
	   its place when others come above it. */
	update(rows, filtered = this.filtered) {
		const cols = this.cols.filter((c) => this.visible(c));
		const head = JSON.stringify(cols.map((c) => [ c.key, c.title, this.opts.active(c.menu) > 0 ]));
		const focus = document.activeElement?.closest?.('.u-fl-t tr')?.dataset.key;

		this.rows = rows;
		this.filtered = !!filtered;
		const back = this.place();
		if (head != this.head) {
			this.head = head;
			this.build(cols);
		}

		const ids = new Set(rows.map((r) => r.id));
		this.lines.forEach((l, id) => { if (!ids.has(id)) { l.tr.remove(); this.lines.delete(id); } });

		let at = this.body.firstChild;
		rows.forEach((r) => {
			const old = this.lines.get(r.id);
			let tr = old?.tr;

			if (old?.r !== r) {
				tr = this.line(r, cols);
				if (old) {
					if (at === old.tr) at = tr;
					old.tr.replaceWith(tr);
				}
				this.lines.set(r.id, { r, tr });
			}
			if (tr === at) at = tr.nextSibling;
			else this.body.insertBefore(tr, at);
		});
		this.tick();
		if (focus && document.activeElement?.closest?.('.u-fl-t tr')?.dataset.key != focus)
			this.lines.get(focus)?.tr.focus({ preventScroll: true });
		back?.();

		if (!rows.length)
			this.showEmpty();
		else if (this.status.hasChildNodes()) {
			delete this.status.dataset.emptyKind;
			dom.content(this.status, '');
		}
	},

	/* how long each connection has been open by now */
	tick() {
		const cols = this.cols.filter((c) => this.visible(c)), dur = this.opts.running() ? cols.findIndex((c) => c.key == 'dur') : -1;

		if (dur >= 0)
			this.lines?.forEach(({ r, tr }) => {
				const td = tr.cells[dur], v = cols[dur].render(r) ?? '-';
				if (td.textContent != v) td.textContent = v;
			});
	},

	build(cols) {
		/* the width of what follows Service: it goes behind an open panel */
		const at = cols.findIndex((c) => c.key == 'service');
		const sum = (list) => list.reduce((n, c) => n + c.w, 0);
		this.node.style.setProperty('--fl-rest', `${sum(cols.slice(at + 1))}px`);
		this.node.style.setProperty('--fl-min', `${sum(cols)}px`);

		this.lines = new Map();		/* id -> { r, tr } */
		this.body = E('tbody');
		dom.content(this.content, E('table', { 'class': 'u-tbl u-fl-t' }, [
			E('thead', {}, [ E('tr', {}, cols.map((c) => E('th', { 'scope': 'col', 'class': `u-fl-c-${c.key}${c.phone ? ' u-ph' : ''}` }, [
				E('span', { 'class': 'u-fl-h' }, [ E('span', {}, [ c.title ]), c.menu ? E('button', {
					'type': 'button', 'class': `u-fl-f${this.opts.active(c.menu) ? ' active' : ''}`, 'data-filter': c.menu,
					'aria-label': _('Filter by %s').format(c.title), 'aria-haspopup': 'true', 'aria-pressed': String(!!this.opts.active(c.menu)),
					'click': (ev) => this.opts.menu(c, ev.currentTarget)
				}, [ data.icon('list-filter') ]) : '' ]) ]))) ]),
			this.body
		]));
		cols.forEach((c, i) => { if (c.key != 'dst_name') this.content.querySelectorAll('th')[i].style.width = `${c.w}px`; });
	},

	line(r, cols) {
		return E('tr', { 'class': `u-click${r.id == this.selected ? ' sel' : ''}`, 'data-key': r.id, 'tabindex': '0',
			'click': () => this.opts.onclick(r),
			'keydown': (ev) => { if (ev.key == 'Enter') this.opts.onclick(r); }
		}, cols.map((c) => {
			const v = c.render ? c.render(r) : r[c.key];

			return E('td', { 'class': `u-fl-c-${c.key}${c.phone ? ' u-ph' : ''}` }, [ v == null || v === '' ? '-' : v ]);
		}));
	},

	/* null while the first row is on show. Else a function that, after a
	   change, scrolls so that the rows on show are where they were */
	place() {
		const first = this.body?.rows[0];
		if (!first || !first.offsetHeight) return null;

		const edge = this.content.querySelector('thead th').getBoundingClientRect().bottom, top = first.getBoundingClientRect().top, h = first.offsetHeight;
		if (top > edge - 1) return null;

		/* the first one that is still there then */
		const from = Math.floor((edge - top) / h), ids = Array.from(this.body.rows).slice(from).map((tr) => tr.dataset.key);

		return () => {
			const i = ids.findIndex((id) => this.lines.has(id));
			const by = i < 0 ? 0 : this.lines.get(ids[i]).tr.getBoundingClientRect().top - (top + (from + i) * h);

			/* when those above it went, it moves up into their place */
			if (by) window.scrollBy({ top: i ? by + i * h : by, behavior: 'instant' });
		};
	}
});

const asset = (name) => L.Request.get(`${L.resource('cortex/' + name)}?v=${L.env.resource_version}`)
	.then((res) => res.ok ? res.json() : Promise.reject(new Error(`${name}: ${res.status}`)))
	.catch((e) => { console.warn('cortex.flows:', e); return null; });

const Flows = baseclass.extend({
	/* snap: data.load()'s; side: the node for the filters */
	__init__(snap, side) {
		this.side = side;
		this.mode = cui.store('cortex.ins.fview') == 'live' ? 'live' : 'history';
		this.interval = INTERVALS.includes(+cui.store('cortex.ins.livei')) ? +cui.store('cortex.ins.livei') : INTERVALS[0];
		this.map = cui.store('cortex.ins.map') ?? true;
		this.apps = [];
		this.query = '';
		this.filters = {};
		this.rows = [];
		this.pages = 1;
		this.req = 0;
		this.watch = null;	/* the stream's id; null: there is none */
		this.ver = null;	/* the number of the news that the page has; null: an answer is on its way */
		this.waits = [];	/* news that came meanwhile */
		this.missed = 0;	/* changes that were too many to be told */
		this.alone = false;	/* without a stream */
		this.setClients(snap);

		/* collapsed until somebody opens them */
		[ 'status', 'source', 'destination', 'service', 'direction', 'country', 'policy', 'recording' ].forEach((id) => {
			if (cui.store(`cortex.grp.fl.${id}`) == null) cui.store(`cortex.grp.fl.${id}`, true);
		});

		this.panel = new cui.Panel({ onclose: () => { this.open = null; this.table.select(null); } });
		this.table = new FlowTable(this.columns(), {
			id: 'flows', onclick: (r) => this.show(r),
			active: (id) => this.values(id).length, running: () => this.mode == 'live', menu: (c, button) => this.openMenu(c, button),
			noData: [], unavailable: () => this.failed ? [ _('Flows unavailable'), _('The router did not answer. Reload this page to try again.') ] : null
		});
		this.more = E('div', { 'class': 'u-fl-more', 'role': 'status' });
		this.end = E('div', { 'class': 'u-fl-end' }, [ this.more ]);
		this.bar = E('div', { 'class': 'u-fl-bar' });
		this.flood = E('div', { 'class': 'u-fl-flood', 'role': 'status', 'hidden': '' }, [ _('Too many changes to show each one. The newest are here, and the list is complete again every %d seconds.').format(AGAIN.flood / 1000) ]);
		this.node = E('div', { 'class': 'u-fl' }, [ this.bar, this.flood, this.table.node, this.end ]);
		this.news = { event: 'flows', open: () => this.opened(), take: (ev) => this.take(ev), lost: () => this.lost() };
		this.search = cui.search(_('Search'), (q) => {
			window.clearTimeout(this.typing);
			this.typing = window.setTimeout(() => { this.query = q; this.changed(); }, 250);
		});
		this.build();

		new IntersectionObserver((list) => { if (list[0].isIntersecting) this.next(); }, { rootMargin: '600px' }).observe(this.end);
		const away = (ev) => { if (this.menu && !ev.target.closest('.u-fl-menu, .u-fl-f')) this.closeMenu(); };
		const key = (ev) => { if (ev.key == 'Escape') { this.closeMenu(true); this.sheet(false); } };
		const seen = () => { if (document.visibilityState == 'visible' && !this.flying) this.arm(); };
		const scrim = document.getElementById('u-scrim'), shut = () => this.sheet(false);

		document.addEventListener('pointerdown', away);
		document.addEventListener('keydown', key);
		document.addEventListener('visibilitychange', seen);
		scrim?.addEventListener('click', shut);
		net.onLeave(() => {
			this.hide();
			document.removeEventListener('pointerdown', away);
			document.removeEventListener('keydown', key);
			document.removeEventListener('visibilitychange', seen);
			scrim?.removeEventListener('click', shut);
		});

		/* the page does not wait for these */
		asset('applications.json').then((r) => { this.apps = r || []; this.draw(); });
		asset('map.json').then((r) => { this.world = r || false; this.drawMap(); });
	},

	/* -- when it runs ----------------------------------------------------- */

	start() {
		this.on = true;
		this.node.hidden = false;
		document.body.classList.add('u-flows');
		dom.content(this.side, this.parts);
		/* there was none before: it is asked for again, but nobody waits for that */
		if (!net.stream(this.news) || this.alone) this.goAlone();
	},

	hide() {
		this.on = false;
		this.node.hidden = true;
		net.stream(null);
		[ this.timer, this.soon ].forEach((t) => window.clearTimeout(t));
		this.keep();
		this.closeMenu();
		this.sheet(false);
		this.panel.close();
		document.body.classList.remove('u-flows');
	},

	/* the stream opens: what it will tell goes on from the answer asked for now */
	opened() {
		return CALL.open().then((r) => {
			if (!r.stream || !this.on) return null;
			this.keep();
			this.watch = r.id;
			if (this.alone) {
				this.alone = false;
				this.buildTop();
			}
			this.refresh(!!this.seen && !this.moved);
			return r.stream;
		});
	},

	/* it ended, or there is none. It comes back by itself (net.js) */
	lost() {
		this.watch = this.ver = null;
		window.clearTimeout(this.soon);
		/* from the first loss on, however often it is tried again meanwhile */
		if (this.on && !this.alone)
			this.grace ??= window.setTimeout(() => {
				this.grace = null;
				if (!this.watch && !document.hidden) this.goAlone();
			}, this.seen ? GRACE : 0);
	},

	/* no need to go on without the stream */
	keep() {
		window.clearTimeout(this.grace);
		this.grace = null;
	},

	goAlone() {
		this.alone = true;
		this.buildTop();
		this.refresh(!!this.seen && !this.moved);
	},

	/* the filters over the page, on a phone */
	sheet(open) {
		document.body.classList.toggle('u-fl-open', open);
		this.bar.querySelector('.u-fl-filters')?.setAttribute('aria-expanded', String(open));
	},

	/* Live goes on by itself: with the stream only the durations do; without
	   it the next refresh comes, counted from the last one */
	arm() {
		window.clearTimeout(this.timer);
		if (!this.on || this.mode != 'live') return;
		if (!this.alone)
			this.timer = window.setTimeout(() => {
				if (!document.hidden) this.table.tick();
				this.arm();
			}, CALM);
		else
			this.timer = window.setTimeout(() => {
				/* the answer on its way, or the tab when it shows again, goes on */
				if (!this.flying && document.visibilityState != 'hidden') this.refresh(true);
			}, Math.max(0, this.asked + this.interval * 1000 - Date.now()));
	},

	setMode(mode) {
		if (mode == this.mode) return;
		this.mode = mode;
		cui.store('cortex.ins.fview', mode);
		this.panel.close();
		this.buildTop();
		this.changed();
	},

	/* other filters, another search, the other view: from the first row on */
	changed() {
		window.clearTimeout(this.typing);
		this.pages = 1;
		this.moved = true;
		this.drawFilters();
		this.refresh();
	},

	/* -- asking the recorder ---------------------------------------------- */

	args() {
		const f = this.filters, list = (id) => (f[id] || []).join(',');
		const hosts = (f.application || []).flatMap((a) => this.apps.filter((r) => r.a == a).map((r) => r.s));
		const q = this.query;

		return {
			status: f.status?.[0] || '', direction: list('direction'), country: list('country'), ports: list('service'),
			src: list('source'), dst: list('destination'), policy: f.policy?.[0] || '', proto: f.protocol?.[0] || '',
			hosts: hosts.join(','), since: this.mode == 'history' && f.time ? now() - f.time[0] : 0,
			search: q, addrs: !q ? '' : Object.keys(this.clients).filter((a) => this.clients[a].display.toLowerCase().includes(q)).slice(0, 32).join(',')
		};
	},

	/*
	 * Every question has a number, and an answer that is not the newest's is
	 * dropped: a slow reply to an old filter cannot replace a newer one.
	 * quiet: the same view once more; the list stays where it is.
	 */
	refresh(quiet) {
		const req = ++this.req, mode = this.mode, f = this.args(), live = mode == 'live', watch = this.watch || '';
		/* as many rows as are on the page already; of History only those that
		   somebody has scrolled to */
		const want = quiet && !live && this.table.place() ? Math.ceil((this.rows.length + this.missed) / EXPORT) : 0, deep = Math.min(DEEP, want);
		const size = deep ? EXPORT : PAGE[mode], n = live ? this.pages : deep || 1;

		this.asked = Date.now();
		this.due = Infinity;
		window.clearTimeout(this.soon);
		this.ver = null;
		this.waits = [];
		if (!live) this.pages = 1;

		/* the router answers in this order: the first one names the stream */
		const p = this.flying = Promise.allSettled([ Promise.all(Array.from({ length: n }, (x, i) => ask(mode, f, i * size, size, i ? 0 : VALUES, watch))) ]).then(([ r ]) => {
			if (req != this.req) return;
			this.flying = null;
			if (r.reason) console.warn('cortex.flows:', r.reason);

			const pages = r.value || [], old = this.rows, first = pages[0] || {};
			this.status = first.status || false;
			this.counts = first.counts || null;
			this.failed = !r.value;
			this.rows = [];
			this.total = 0;
			pages.forEach((page) => this.add(page, old));
			this.missed = 0;
			/* the rest of a long list follows on, unless something between was missed */
			if (deep && deep == want && this.hasMore) {
				const low = this.rows[this.rows.length - 1].e.i;
				this.rows.push(...old.filter((o) => o.e.i < low));
			}
			this.seen = now();
			this.drawFilters();
			this.follow();
			this.moved = false;

			/* the news that came after this answer */
			if (watch && watch == this.watch) {
				this.ver = first.ver ?? null;
				if (this.ver == null) this.again(AGAIN.flood);
				else this.again(f.since ? AGAIN.drift : AGAIN.always);
				this.waits.splice(0).forEach((ev) => this.take(ev, true));
			}
			this.draw();
			this.arm();
		});
		this.draw();

		return p;
	},

	/* the full question once more, so long after the last one */
	again(ms) {
		const at = Math.max(Date.now(), this.asked + ms);

		if (at >= this.due) return;
		this.due = at;
		window.clearTimeout(this.soon);
		this.soon = window.setTimeout(() => {
			if (!this.on || !this.watch || document.hidden) return;
			this.refresh(true);
		}, at - Date.now());
	},

	/*
	 * News: { from, ver, flows: new and changed ones, gone: [ i ], ends:
	 * [ i, duration, ... ], total and counts: by how much they changed, first:
	 * the oldest record there is, more: so many that are not in the message,
	 * again, stale }. i is a connection's number.
	 */
	take(ev, quiet) {
		if (!this.on || !this.watch) return;
		if (this.ver == null) {
			/* from before the answer on its way, or after it: seen then */
			if (this.flying && this.waits.length < 50) this.waits.push(ev);
			return;
		}
		if (ev.ver <= this.ver) return;
		if (ev.from != this.ver) {
			this.ver = null;
			return this.again(AGAIN.gap);
		}
		this.ver = ev.ver;

		const live = this.mode == 'live', gone = new Set(ev.gone || []), by = new Map(this.rows.map((r) => [ r.e.i, r ]));
		/* older ones come when the list is scrolled to them */
		const low = this.hasMore && this.rows.length ? Math.min(...this.rows.map((r) => r.e.i)) : -Infinity;

		for (let i = 0; i < (ev.ends || []).length; i += 2) {
			const r = by.get(ev.ends[i]);
			if (r) by.set(r.e.i, this.row(Object.assign({}, r.e, { dur: ev.ends[i + 1], end: r.e.start + ev.ends[i + 1] })));
		}
		ev.flows.forEach((e) => { if (live || e.i >= low) by.set(e.i, this.row(e)); });
		this.rows = Array.from(by.values()).filter((r) => !gone.has(r.e.i) && (live || r.e.i >= ev.first));
		this.order();
		this.total += ev.total || 0;
		this.count(ev);

		if (!live && this.rows.length > TRIM && !this.table.place()) {
			this.rows.length = PAGE.history;
			this.hasMore = true;
		}
		if (ev.more) {
			this.flooded = Date.now();
			this.missed += ev.more;
			window.clearTimeout(this.calm);
			this.calm = window.setTimeout(() => this.draw(), 3100);
		}
		if (ev.more || ev.again) this.again(AGAIN.flood);
		else if (ev.stale) this.again(AGAIN.drift);

		this.seen = now();
		this.follow(gone);
		if (quiet) return;
		this.recount();
		this.draw();
	},

	/* the counts of the filter lists, and with them the map */
	count({ counts, devices }) {
		if (!this.counts || !counts) return;
		Object.assign(this.counts.devices ??= {}, devices);
		for (const col in counts) {
			const c = this.counts[col] ??= {};

			for (const k in counts[col]) {
				/* a value that did not fit into the list is in its rest */
				const at = k in c || !('_rest' in c) ? k : '_rest';

				if (at == '_rest') this.again(AGAIN.drift);
				c[at] = (c[at] || 0) + counts[col][k];
				if (c[at] <= 0) delete c[at];
			}
		}
	},

	next() {
		if (!this.on || this.flying || !this.hasMore) return;

		const req = this.req, size = PAGE[this.mode], live = this.mode == 'live';
		const p = this.flying = ask(this.mode, this.args(), live ? this.pages * size : this.rows.length, size, 0, this.watch || '').then((page) => {
			if (req != this.req) return;
			this.pages++;
			this.add(page);
		}, (e) => {
			console.warn('cortex.flows:', e);
			if (req == this.req) this.hasMore = false;
		}).then(() => {
			if (this.flying !== p) return;
			this.flying = null;
			this.draw();
			this.arm();
		});
	},

	/* a page of answers behind the rows that are there; a row that new ones
	   have pushed onto the next page comes twice. old: rows to go on with
	   where nothing changed */
	add(page, old = []) {
		const have = new Set(this.rows.map((r) => r.id)), was = new Map(old.map((r) => [ r.id, r ]));

		(page.flows || []).map((e) => this.row(e)).forEach((r) => {
			const o = was.get(r.id);
			if (!have.has(r.id)) this.rows.push(o && JSON.stringify(o.e) == JSON.stringify(r.e) ? o : r);
		});
		this.order();
		this.total = page.total || 0;
		this.hasMore = !!page.has_more;
	},

	/* the newest first. The kernel's list has no order: by what does not change then */
	order() {
		this.rows.sort(this.mode == 'live' ? (a, b) => (b.start || 0) - (a.start || 0) || (a.id < b.id ? -1 : 1) :
			(a, b) => b.e.i - a.e.i);
	},

	/* -- what a flow says ------------------------------------------------- */

	setClients(snap) {
		this.snap = snap;
		this.clients = {};
		(snap.clients || []).forEach((c) => [ c.ip, ...(c.ipaddrs || []), ...(c.ip6addrs || []) ].forEach((a) => { if (a) this.clients[a] = c; }));
	},

	/* an address of this side: { name, client, mac, vendor }. known: what the
	   router says about it (rpcd cortex.flows, devices()) */
	device(addr, known = {}) {
		const c = this.clients[addr];
		if (c) return { name: c.display, client: c, mac: c.mac, vendor: c.vendor, model: c.model };
		if (known.self) return { name: this.snap.board?.hostname || _('This router'), client: { kind: 'gateway' } };
		/* the router behind a passthrough port: its maker and the end of its MAC */
		if (known.mac) return { name: `${known.vendor || _('Device')} ${known.mac.slice(-5).toLowerCase()}`, client: { kind: 'router' }, mac: known.mac, vendor: known.vendor };
		return known.name ? { name: known.name, client: {} } : {};
	},

	app(host) {
		const h = `.${host || ''}`;

		return host ? this.apps.find((r) => h.endsWith(r.s)) : null;
	},

	row(e) {
		const remote = e.remote == 'src' ? 'src' : e.dir == 'internal' ? null : 'dst';
		const side = (k) => {
			const d = this.device(e[k], { self: e[`${k}_self`], mac: e[`${k}_mac`], vendor: e[`${k}_vendor`], name: e[`${k}_name`] });
			const far = k == remote && !d.name;

			return Object.assign(d, { addr: e[k], port: e[k == 'src' ? 'sport' : 'dport'], zone: e[`${k}_zone`], net: e[`${k}_net`],
				country: far ? e.country : null, host: far ? e.hostname : null });
		};
		const src = side('src'), dst = side('dst'), live = this.mode == 'live', start = e.start;
		const label = (s) => s.name || (s.host ? `${s.host} (${s.addr})` : s.addr);

		return {
			/* a connection keeps its two ends, and its number */
			id: [ e.proto, e.src, e.sport, e.dst, e.dport, e.i ].join(' '),
			e, src, dst, src_name: label(src), dst_name: label(dst),
			status: live ? _('Active') : e.result == 'blocked' ? _('Blocked') : _('Allowed'), blocked: e.result == 'blocked',
			service: service(e.dport, e.proto), rule: e.rule, direction: DIRECTION[e.dir], dir: e.dir,
			start, get dur() { return e.dur ?? (live && start ? Math.max(0, now() - start) : null); },
			country: e.country, host: e.hostname, proto: String(e.proto || '').toUpperCase(), family: e.family == 'ipv6' ? 'IPv6' : 'IPv4'
		};
	},

	columns() {
		const text = (s) => E('span', { 'title': s }, [ s ]);
		const side = (s, label) => E('span', { 'class': 'u-fl-side' }, [
			s.client ? (s.client.kind ? cui.client(s.client, 16) : '') : s.country && FLAGS.includes(s.country) ? flag(s.country) : '', text(label) ]);

		return [
			{ key: 'status', title: _('Status'), w: 80, fixed: true, phone: true, menu: 'status', render: (r) => r.blocked ? E('span', { 'class': 'u-bad' }, [ r.status ]) : r.status },
			{ key: 'src_name', title: _('Source'), w: 190, fixed: true, phone: true, menu: 'source', render: (r) => side(r.src, r.src_name) },
			{ key: 'dst_name', title: _('Destination'), w: 210, fixed: true, phone: true, menu: 'destination', render: (r) => side(r.dst, r.dst_name) },
			{ key: 'service', title: _('Service'), w: 86, fixed: true, menu: 'service' },
			{ key: 'app', title: _('Application'), w: 130, hidden: true, menu: 'application', render: (r) => this.app(r.host)?.a },
			{ key: 'category', title: _('App Category'), w: 130, hidden: true, render: (r) => this.app(r.host)?.c },
			{ key: 'rule', title: _('Policy'), w: 160, hidden: true, menu: 'policy', render: (r) => r.rule ? text(r.rule) : null },
			{ key: 'direction', title: _('Direction'), w: 100, hidden: true, menu: 'direction' },
			{ key: 'country', title: _('Country'), w: 150, hidden: true, menu: 'country', render: (r) => r.country ? country(r.country) : null },
			{ key: 'proto', title: _('Protocol'), w: 90, hidden: true, menu: 'protocol' },
			{ key: 'start', title: _('Time'), w: 90, menu: this.mode == 'history' ? 'time' : null, render: (r) => r.start ? clock(r.start) : null },
			{ key: 'dur', title: _('Duration'), w: 90, hidden: true, render: (r) => r.dur == null ? null : data.fmtDuration(r.dur) },
			{ key: 'sport', title: _('Source Port'), w: 100, hidden: true, render: (r) => r.src.port ? String(r.src.port) : null },
			{ key: 'dport', title: _('Dest. Port'), w: 100, hidden: true, render: (r) => r.dst.port ? String(r.dst.port) : null },
			{ key: 'family', title: _('IP Version'), w: 100, hidden: true }
		/* without one known start the column would be a row of dashes */
		].filter((c) => c.key != 'start' || this.mode == 'history' || this.rows.some((r) => r.start));
	},

	/* -- filters ---------------------------------------------------------- */

	values(id) { return this.filters[id] || []; },
	filtered() { return !!this.query || Object.keys(this.filters).length > 0; },

	/* one: only one value at a time (the recorder's filter takes one) */
	pick(id, value, on, one) {
		const v = one ? [] : this.values(id).filter((x) => x != value);

		if (on) v.push(value);
		if (v.length) this.filters[id] = v; else delete this.filters[id];
		this.changed();
	},

	/* -> [ { value, label, n } ]: what a filter offers, the most frequent
	   first; what is picked stays on the list */
	options(id) {
		const c = this.counts || {}, known = c.devices || {};
		const list = (counts, label) => Object.keys(counts || {}).filter((k) => k != '_rest').map((k) => ({ value: k, label: label(k), n: counts[k] }));
		/* one entry per name: a device and a service have several addresses or ports */
		const merge = (l) => {
			const by = new Map();
			l.forEach((o) => { const h = by.get(o.label); if (h) { h.value += `,${o.value}`; h.n += o.n; } else by.set(o.label, o); });
			return Array.from(by.values());
		};
		const fixed = (o, counts) => Object.keys(o).map((k) => ({ value: k, label: o[k], n: counts?.[k] || 0 }));
		const device = (a) => this.device(a, known[a]).name || a;
		let l;

		switch (id) {
		case 'status': return fixed({ allowed: _('Allowed'), blocked: _('Blocked') }, c.result);
		case 'direction': return fixed(DIRECTION, c.direction);
		case 'time': return AGES.map(([ s, label ]) => ({ value: String(s), label }));
		case 'source': l = merge(list(c.source, device)); break;
		/* a name is asked for in full: "=" */
		case 'destination': l = merge(list(c.site, device).map((o) => Object.assign(o, { value: /^[\d.]+$|:/.test(o.value) ? o.value : `=${o.value}` }))); break;
		case 'service': l = merge(list(c.port, (k) => +k ? SERVICES[k] || k : 'ICMP')); break;
		case 'country': l = list(c.country, countryName); break;
		case 'policy': l = list(c.policy, (k) => k); break;
		case 'protocol': l = list(c.protocol, (k) => k == 'other' ? _('Other') : k.toUpperCase()); break;
		case 'application': l = merge(list(c.hostname, (k) => this.app(k)?.a).filter((o) => o.label)).map((o) => Object.assign(o, { value: o.label })); break;
		default: return [];
		}
		this.names ??= {};
		this.values(id).forEach((v, i, on) => {
			const label = this.names[`${id} ${v}`] || v, o = l.find((o) => o.label == label);

			/* the same name, with one more address by now */
			if (o) on[i] = o.value;
			else l.push({ value: v, label, n: 0 });
		});
		l.forEach((o) => this.names[`${id} ${o.value}`] = o.label);

		return l.sort((a, b) => b.n - a.n || a.label.localeCompare(b.label, undefined, { numeric: true }));
	},

	checks(id, max) {
		const one = [ 'status', 'policy', 'protocol', 'time' ].includes(id);
		const all = this.options(id), on = this.values(id);
		const l = all.filter((o, i) => i < max || on.includes(o.value));

		return l.map((o) => {
			const c = cui.check(id == 'country' ? country(o.value) : E('span', { 'title': o.label }, [ o.label ]), o.n, on.includes(o.value), (v) => this.pick(id, o.value, v, one));
			c.dataset.of = JSON.stringify([ id, o.label ]);
			return c;
		})
			.concat(all.length > l.length ? E('div', { 'class': 'u-fl-note' }, [ _('%d more: use the search').format(all.length - l.length) ]) :
				!l.length ? E('div', { 'class': 'u-fl-note' }, [ _('None in this view') ]) : []);
	},

	/* After news: the numbers at once. New entries and another order only now
	   and then, and never under a pointer or the keyboard's focus: what is
	   about to be clicked must not move away */
	recount() {
		const side = this.parts[0], lists = {};

		this.drawMap();
		if (!this.menu && !side.matches(':hover') && !side.contains(document.activeElement) && Date.now() - this.drawn > CALM)
			return this.drawFilters();
		[ side, this.menu?.node ].forEach((node) => node?.querySelectorAll('[data-of]').forEach((c) => {
			const [ id, label ] = JSON.parse(c.dataset.of), n = `(${(lists[id] ??= this.options(id)).find((o) => o.label == label)?.n || 0})`;
			const cnt = c.querySelector('.u-cnt');

			if (cnt && cnt.textContent != n) cnt.textContent = n;
		}));
	},

	openMenu(c, button) {
		const again = this.menu?.id == c.menu;

		this.closeMenu();
		if (again) return;

		const node = E('div', { 'class': 'u-fl-menu', 'role': 'group', 'aria-label': _('Filter by %s').format(c.title) });
		this.menu = { id: c.menu, node, button: () => this.table.node.querySelector(`[data-filter="${c.menu}"]`) };
		this.drawMenu();
		document.body.appendChild(node);

		const b = button.getBoundingClientRect();
		node.style.left = `${Math.max(8, Math.min(b.left - 8, innerWidth - node.offsetWidth - 8))}px`;
		node.style.top = `${b.bottom + 6}px`;
		node.style.maxHeight = `${Math.min(360, innerHeight - b.bottom - 18)}px`;
		node.querySelector('input')?.focus({ preventScroll: true });
	},

	drawMenu() {
		if (this.menu) dom.content(this.menu.node, this.checks(this.menu.id, 100));
	},

	closeMenu(refocus) {
		const m = this.menu;

		this.menu = null;
		m?.node.remove();
		if (refocus) m?.button()?.focus();
	},

	/* -- the side column -------------------------------------------------- */

	build() {
		this.top = E('div', { 'class': 'u-fl-top' });
		this.mapBox = E('div', { 'class': 'u-fl-map' });
		this.note = E('div', { 'class': 'u-fl-state', 'role': 'status', 'hidden': '' });
		this.groups = E('div');
		this.links = E('div', { 'class': 'u-fl-links' });
		this.parts = [
			E('div', { 'class': 'u-fl-scroll' }, [
				E('div', { 'class': 'u-fl-search' }, [ this.search, E('button', { 'type': 'button', 'class': 'u-fl-refresh', 'aria-label': _('Refresh'), 'data-tip': _('Refresh'),
					'click': () => this.refresh(true) }, [ data.icon('refresh-cw') ]) ]),
				this.top,
				cui.toggle(_('Flows on Map'), this.map, (on) => { this.map = on; cui.store('cortex.ins.map', on); this.drawMap(); }),
				this.mapBox, this.note, this.groups
			]),
			this.links
		];
		this.buildTop();
		this.drawFilters();
	},

	buildTop() {
		const live = this.mode == 'live';

		dom.content(this.top, [
			cui.cap([ { id: 'history', label: _('History') }, { id: 'live', label: E('span', {}, [ live ? cui.dot('ok') : '', _('Live') ]) } ], this.mode, (id) => this.setMode(id), 'u-fl-seg'),
			live && this.alone ? E('div', { 'class': 'u-fl-cap', 'id': 'u-fl-int' }, [ _('Refresh Interval') ]) : '',
			live && this.alone ? cui.cap(INTERVALS.map((s) => ({ id: s, label: `${s}s` })), this.interval, (s) => {
				this.interval = s;
				cui.store('cortex.ins.livei', s);
				this.arm();
			}, 'u-fl-seg') : ''
		]);
		this.top.querySelectorAll('.u-fl-seg button').forEach((b) => b.setAttribute('aria-label', b.textContent));
	},

	drawFilters() {
		const n = Object.values(this.filters).reduce((s, v) => s + v.length, 0) + (this.query ? 1 : 0);
		const live = this.mode == 'live', st = this.status;
		this.drawn = Date.now();
		const at = this.groups.contains(document.activeElement) ? [ ...this.groups.querySelectorAll('input, button') ].indexOf(document.activeElement) : -1;
		const group = (id, title) => {
			const k = this.values(id).length;
			return cui.group(`fl.${id}`, k ? `${title} (${k})` : title, this.checks(id, 30));
		};

		/* nothing about the recorder before it has answered */
		const problem = st == null ? null : !st ? _('The recorder\'s state could not be read.') : st.mode == 'off' ? _('Recording is off.') : !st.running ? _('The flow recorder is not running.') : null;
		this.note.hidden = !problem;
		this.note.textContent = problem || '';

		dom.content(this.groups, [
			group('status', _('Status')), group('source', _('Source')), group('destination', _('Destination')), group('service', _('Service')),
			group('direction', _('Direction')), group('country', _('Country')), group('policy', _('Policy')),
			cui.group('fl.recording', _('Recording'), this.recording())
		]);
		if (at >= 0) this.groups.querySelectorAll('input, button')[at]?.focus({ preventScroll: true });

		dom.content(this.links, [ cui.links([
			[ _('Clear Filters'), () => this.clear(), !n ],
			[ _('Download'), () => this.download() ],
			[ _('Customize Columns'), () => { this.sheet(false); this.table.customize(); } ]
		]) ]);
		dom.content(this.bar, [
			E('button', { 'type': 'button', 'class': 'u-fl-filters', 'aria-expanded': String(document.body.classList.contains('u-fl-open')), 'aria-controls': 'u-side',
				'click': () => this.sheet(!document.body.classList.contains('u-fl-open')) }, [ data.icon('list-filter'), n ? _('Filters (%d)').format(n) : _('Filters') ]),
			E('span', {}, [ live ? cui.dot('ok') : '', live ? _('Live') : _('History') ])
		]);
		this.drawMenu();
		this.drawMap();
	},

	clear() {
		this.filters = {};
		this.query = '';
		this.search.querySelector('input').value = '';
		this.changed();
	},

	/* what is recorded at all: seldom changed, so at the end of the list */
	recording() {
		const st = this.status;

		if (!st)
			return [ E('div', { 'class': 'u-fl-note' }, [ st == null ? _('Asking the router…') : _('Could not be read.') ]) ];

		return Object.keys(MODE).map((m) => E('label', { 'class': 'u-check' }, [
			E('input', { 'type': 'radio', 'name': 'fl-mode', 'checked': st.mode == m ? '' : null, 'change': (ev) => {
				ev.target.closest('.u-fgrp-body').inert = true;
				CALL.setMode(m).catch((e) => {
					console.warn('cortex.flows:', e);
					ui.addNotification(null, E('p', {}, [ _('The recording mode could not be changed.') ]), 'danger');
				}).then(() => this.refresh()).then(() => {
					/* the recorder starts: so can the stream */
					if (this.alone) window.setTimeout(() => { if (this.on && this.alone) { net.stream(null); net.stream(this.news); } }, 2000);
				});
			} }), E('span', {}, [ MODE[m] ]) ])).concat(E('div', { 'class': 'u-fl-note' }, [
				_('Kept in the router\'s memory only, until it restarts or the space is used up. Name lookups (DNS), address requests (DHCP) and traffic between devices on the same network are not recorded.') ]));
	},

	/* -- map -------------------------------------------------------------- */

	drawMap() {
		if (!this.map || !this.world) {
			this.shapes = null;
			dom.content(this.mapBox, [ this.map && this.world === false ? E('div', { 'class': 'u-fl-note' }, [ _('The map could not be loaded.') ]) : '', this.credit() ]);
			return;
		}
		if (!this.shapes) this.buildMap();

		const counts = this.counts?.country || {}, on = this.values('country');
		const max = Math.max(1, ...Object.keys(counts).filter((k) => k != 'unknown' && k != '_rest').map((k) => counts[k]));

		this.shapes.forEach((s) => {
			const n = counts[s.cc] || 0, sel = on.includes(s.cc), shade = n && !sel ? (0.12 + 0.88 * Math.pow(n / max, 0.7)).toFixed(2) : '';
			const look = `${n} ${sel} ${shade}`;

			if (s.look == look) return;
			s.look = look;
			s.el.setAttribute('class', (n ? 'has' : '') + (sel ? ' sel' : ''));
			s.el.style.fillOpacity = shade;
			/* too small for the map: a dot where flows go there */
			s.el.style.display = s.dot && !n && !sel ? 'none' : '';
			s.tip.textContent = `${countryName(s.cc)}: ${n}`;
		});
	},

	credit() {
		return E('a', { 'class': 'u-fl-credit', 'href': 'https://db-ip.com', 'target': '_blank', 'rel': 'noopener noreferrer' }, [ _('IP Geolocation by DB-IP') ]);
	},

	buildMap() {
		const [ w, h ] = this.world.size;
		const svg = data.svgEl('svg', { 'viewBox': `0 0 ${w} ${h}`, 'role': 'img', 'aria-label': _('Flows on Map') });
		const shape = (cc, tag, attrs, dot) => {
			const el = data.svgEl(tag, Object.assign(attrs, { 'data-cc': cc })), tip = data.svgEl('title');

			el.appendChild(tip);
			svg.appendChild(el);
			this.shapes.push({ cc, el, tip, dot });
		};

		this.shapes = [];
		Object.keys(this.world.land).forEach((cc) => shape(cc, 'path', { 'd': this.world.land[cc] }));
		Object.keys(this.world.dot).forEach((cc) => shape(cc, 'circle', { 'cx': this.world.dot[cc][0], 'cy': this.world.dot[cc][1], 'r': 5 }, true));
		svg.addEventListener('click', (ev) => {
			const cc = ev.target.closest('[data-cc]')?.dataset.cc;
			if (cc) this.pick('country', cc, !this.values('country').includes(cc));
		});
		dom.content(this.mapBox, [ svg, this.credit() ]);
	},

	/* -- table ------------------------------------------------------------ */

	draw() {
		const live = this.mode == 'live', st = this.status;

		if (!this.on) return;
		if (!this.seen || (this.moved && this.flying)) {
			/* the answer to the first question, or to another one, is on its way */
			this.node.classList.add('busy');
			if (this.seen) return;
		}
		else this.node.classList.remove('busy');

		/* the note comes and goes above the rows: a scrolled list stays in its place */
		const scrolled = this.table.place(), high = this.flood.offsetHeight;
		this.flood.hidden = !(Date.now() - this.flooded < 3000);
		if (scrolled && this.flood.offsetHeight != high) window.scrollBy({ top: this.flood.offsetHeight - high, behavior: 'instant' });
		this.table.cols = this.columns();
		this.table.opts.noData = !this.seen ? [ _('Loading…') ] :
			st && st.mode == 'off' ? [ _('Recording Off'), _('Turn it on under Recording, the last entry of the filter column.') ] :
			st && !st.running ? [ _('Flow Recorder Not Running'), _('Restart the router, or switch the recording off and on again.') ] :
			live ? [ _('No Active Flows'), _('No connections are open right now.') ] :
			[ _('No Flows'), st && st.mode == 'blocked' ? _('Nothing has been blocked yet. Only blocked connections are recorded.') : _('No connections have been recorded yet.') ];
		this.table.update(this.rows, this.seen && this.filtered() && !(st && (st.mode == 'off' || !st.running)));
		this.more.textContent = !this.rows.length ? '' : this.total > this.rows.length ? _('%d of %d').format(this.rows.length, this.total) :
			live ? _('%d connections').format(this.rows.length) : _('%d flows').format(this.rows.length);
		/* a short first page: the end is on show still */
		if (this.hasMore && this.end.getBoundingClientRect().top < innerHeight + 600)
			window.setTimeout(() => this.next(), 0);
	},

	/* -- one flow --------------------------------------------------------- */

	show(r) {
		this.open = { id: r.id, r, seen: this.seen, gone: false, drawn: Date.now() };
		this.table.select(r.id);
		this.panel.open(this.title(), [ { id: 'flow', render: () => this.detail() } ]);
	},

	title() { return this.open.r.start ? stamp(this.open.r.start) : _('Seen %s').format(clock(this.open.seen)); },

	/* after an answer or news: the panel stays with its connection, wherever
	   its row is now, and says so when it is over */
	follow(ended) {
		const o = this.open;
		if (!o) return;

		const r = this.rows.find((x) => x.id == o.id), body = this.panel.body, at = body.scrollTop, was = o.gone;

		if (!r && this.moved) return this.panel.close();
		/* its duration goes on; not while somebody reads or marks text in it */
		if (ended && r === o.r && !was && (Date.now() - o.drawn < 10000 || this.mode != 'live' || this.panel.body.matches(':hover'))) return;
		if (r) Object.assign(o, { r, seen: this.seen, gone: false });
		else if (this.mode == 'live' && (ended ? ended.has(o.r.e.i) : !this.failed && !this.hasMore)) o.gone = true;
		if (ended && !r && o.gone == was) return;
		o.drawn = Date.now();
		this.panel.title.textContent = this.title();
		this.panel.draw();
		body.scrollTop = at;
	},

	detail() {
		const { r, gone } = this.open, app = this.app(r.host);
		/* what ends at the router itself, or starts there, crosses only one network */
		const netName = (s) => s.net && s.client?.kind != 'gateway' ? data.netLabel(s.net) : null;
		const chip = (t) => t ? data.chip(data.netLabel(t), 'off') : null;
		const who = (s) => !s.name ? null : s.client?.mac ?
			E('a', { 'class': 'u-fl-who', 'href': `${L.url('admin/clients')}#client=${s.client.mac}` }, [ cui.client(s.client, 16), E('span', {}, [ s.name ]) ]) :
			E('span', { 'class': 'u-fl-who' }, [ s.client?.kind ? cui.client(s.client, 16) : '', E('span', {}, [ s.name ]) ]);
		const side = (title, s, id) => cui.section(title, cui.kv([
			[ _('Client'), who(s) ], [ _('Host Name'), s.host ], [ _('IP Address'), s.addr ], [ _('MAC Address'), s.mac?.toLowerCase() ],
			[ _('Vendor'), s.vendor ], [ _('Model'), s.model ], [ _('Country'), s.country ? country(s.country) : null ],
			[ _('Port'), s.port ? String(s.port) : null ], [ _('Zone'), chip(s.zone) ]
		]), { id });

		return [
			gone ? E('div', { 'class': 'u-fl-gone', 'role': 'status' }, [ _('This connection has ended.') ]) : '',
			cui.section(null, cui.kv([
				[ _('Action'), r.blocked ? E('span', { 'class': 'u-bad' }, [ _('Blocked') ]) : _('Allow') ],
				[ _('Service'), r.service ], [ _('Application'), app?.a ], [ _('App Category'), app?.c ],
				[ _('Policy Type'), r.rule ? _('Firewall') : null ], [ _('Policy'), r.rule ], [ _('Direction'), r.direction ],
				[ _('Incoming Network / Interface'), netName(r.src) ], [ _('Outgoing Network / Interface'), netName(r.dst) ],
				[ _('Duration'), r.dur == null || r.blocked ? null : data.fmtDuration(r.dur) ]
			])),
			side(_('Source'), r.src, 'fl.src'), side(_('Destination'), r.dst, 'fl.dst')
		];
	},

	/* -- download: all rows of this view with its filters ------------------ */

	download() {
		const live = this.mode == 'live', size = live ? PAGE.live : EXPORT, f = this.args(), rows = [];
		const page = (at) => ask(this.mode, f, at, size).then((p) => {
			rows.push(...(p.flows || []).map((e) => this.row(e)));
			return p.has_more && p.flows?.length && rows.length < EXPORT_MAX ? page(at + size) : null;
		});
		const time = (t) => t ? when(t, { year: 'numeric', month: '2-digit', day: '2-digit' }) : '';
		const head = [ _('Time'), _('Status'), _('Source'), _('Source Address'), _('Source Port'), _('Destination'), _('Destination Address'), _('Destination Port'),
			_('Service'), _('Protocol'), _('Application'), _('Policy'), _('Direction'), _('Country'), _('Duration (s)') ];

		return page(0).then(() => cui.downloadCSV(live ? 'cortex-flows-live.csv' : 'cortex-flows.csv', [ head ].concat(rows.map((r) => [
			time(r.start), r.status, r.src.name || r.src.host || '', r.src.addr, r.src.port || '', r.dst.name || r.dst.host || '', r.dst.addr, r.dst.port || '',
			r.service, r.proto, this.app(r.host)?.a || '', r.rule || '', r.direction || '', r.country || '', r.dur ?? '' ]))), (e) => {
			console.warn('cortex.flows:', e);
			ui.addNotification(null, E('p', {}, [ _('The flows could not be downloaded.') ]), 'danger');
		});
	}
});

return baseclass.extend({
	Page: Flows
});
