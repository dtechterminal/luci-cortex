'use strict';
'require baseclass';
'require cortex.dom as dom';
'require rpc';
'require cortex.modal as ui';
'require cortex.apps as apps';
'require cortex.country as ccountry';
'require cortex.data as data';
'require cortex.flowdrive as drive';
'require cortex.flowui as fui';
'require cortex.net as net';
'require cortex.ui as cui';
'require cortex.e as E';

/*
 * Insights > Flows: the connections the recorder (cortex-flowd) keeps, or
 * the ones that are open now (Live). Filters, search and counts are the
 * recorder's: what the lists offer is what the whole table holds, not what
 * is loaded. Which side of a flow is ours, and the country and name of the
 * other side, come with each flow; nothing here guesses them.
 *
 * One question brings the picture (the list, the counts, the recorder's
 * state), then the router tells what changes, filtered by the recorder as the
 * list was, on the page's event stream (cortex/net.js, feed()). Each
 * message goes from one number to the next; after a gap the page asks once
 * more. Without the stream, or with a refresh interval, the page asks again
 * by itself. Every name, domain and address here is somebody else's text: it
 * is only ever put on the page as text (children of E() in an array).
 * Licensed to the public under the Apache License 2.0.
 */

/* what query and live take alike */
const FILTERS = [ 'status', 'search', 'addrs', 'since', 'before', 'direction', 'proto', 'ports', 'services', 'country', 'src', 'dst', 'policy', 'app',
	'src_device', 'dst_device', 'src_mac', 'dst_mac', 'dst_ip', 'src_ports', 'src_country', 'dst_country',
	'src_net', 'dst_net', 'src_zone', 'dst_zone', 'not', 'cols' ];
const declare = (method, params) => rpc.declare({ object: 'cortex.flows', method, params, expect: { '': {} }, reject: true });
const CALL = {
	history: declare('query', FILTERS.concat('offset', 'limit', 'counts', 'watch', 'from')),
	live: declare('live', FILTERS.concat('offset', 'limit', 'counts', 'watch', 'from')),
	setMode: declare('set_mode', [ 'mode' ])
};
const ask = (method, f, ...more) => CALL[method](...FILTERS.map((k) => f[k]), ...more);

/* rows per request: what fills a tall screen twice; all the recorder gives at once */
const PAGE = { history: 100, live: 500 };
const LIVE_ALL = 4000;	/* connections of Live that are loaded to sort them; more only as the pages need them */
const EXPORT = 200, EXPORT_MAX = 100000;
const VALUES = 250;		/* values per list in counts */
/* seconds between two questions; 0: the router tells what is new as it happens */
const INTERVALS = [ 0, 10, 30, 45, 60 ];
const RANGES = { '1h': 3600, '1d': 86400, '1w': 7 * 86400, '1m': 30 * 86400 };
const SIZES = [ 25, 50, 100, 200 ];	/* rows per page */
const TOP = 5, TOP_ALL = 30;	/* lines of a card, and of its See More */
/* ms between two full questions, at least: after a gap; when the router had
   more news than a message holds; when its counts may be a little off (a full
   filter list, a forgotten name, a time filter); in any case */
const AGAIN = { gap: 2000, flood: 10000, drift: 60000, always: 300000 };
const GRACE = 4000;		/* ms that the stream may be away before the page asks by itself */
const CALM = 5000;		/* ms between two new orders of the filter lists, and two looks at the clock in Live */
const DEEP = 5;			/* answers of EXPORT rows asked again for a list that is scrolled */
const TRIM = 600;		/* rows of History kept while its top is on show */
const PHONE = '(max-width: 768px), (max-height: 500px) and (pointer: coarse)';	/* also one held sideways; as in app.css */

const SERVICES = {
	21: 'FTP', 22: 'SSH', 23: 'Telnet', 25: 'SMTP', 53: 'DNS', 80: 'HTTP', 110: 'POP3', 123: 'NTP',
	143: 'IMAP', 443: 'HTTPS', 445: 'SMB', 465: 'SMTPS', 587: 'Submission', 853: 'DoT', 993: 'IMAPS', 995: 'POP3S',
	1194: 'OpenVPN', 1883: 'MQTT', 3306: 'MySQL', 3389: 'RDP', 5060: 'SIP', 5061: 'SIPS', 5228: 'Google Push',
	8080: 'HTTP-Alt', 8443: 'HTTPS-Alt', 8883: 'MQTT/TLS', 9100: 'Printer', 51820: 'WireGuard'
};
const DIRECTION = { incoming: _('Incoming'), outgoing: _('Outgoing'), internal: _('Internal') };
const ARROW = { incoming: 'arrow-down', outgoing: 'arrow-up', internal: 'move-horizontal' };
const MODE = { off: _('Off'), blocked: _('Blocked Only'), all: _('All Traffic') };

/* The filters of the side column, in its order. col: the recorder's count with
 * its values; param: what the filter is called there, when not like here */
const SIDES = (k, t, mac, ip, port) => [
	{ id: `${k}_zone`, title: _('%s Zone').format(t), col: k == 'src' ? 'in' : 'out' },
	{ id: `${k}_net`, title: _('%s Network').format(t), col: k == 'src' ? 'in' : 'out' },
	{ id: `${k}_mac`, title: _('%s MAC').format(t), col: `${k}_mac`, typed: /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i },
	{ id: `${k}_ip`, title: _('%s IP').format(t), col: ip, param: ip == 'source' ? 'src' : ip, typed: /^[0-9.]{7,15}$|^[0-9a-f:]*:[0-9a-f:.]*$/i },
	{ id: `${k}_port`, title: _('%s Port').format(t), col: port, param: k == 'src' ? 'src_ports' : 'ports', typed: /^[0-9]{1,5}$/ },
	{ id: `${k}_country`, title: _('%s Region').format(t), col: `${k}_country` }
];
const GROUPS = [
	{ id: 'source', title: _('Source'), col: 'src_device', param: 'src_device' }, ...SIDES('src', _('Source'), 'src_mac', 'source', 'src_port'),
	{ id: 'destination', title: _('Destination'), col: 'site', param: 'dst' }, ...SIDES('dst', _('Destination'), 'dst_mac', 'dst_ip', 'port'),
	{ id: 'service', title: _('Service'), col: 'port', param: 'services' },
	{ id: 'application', title: _('Application'), col: 'app', param: 'app', sep: '\n' },
	{ id: 'protocol', title: _('Protocol'), col: 'protocol', param: 'proto' },
	{ id: 'policy', title: _('Policy'), col: 'policy', sep: '\n' }
];
const GROUP = Object.fromEntries(GROUPS.map((g) => [ g.id, g ]));
/* the cards over the table */
const CARDS = [
	{ id: 'site', title: _('Top Destinations'), group: 'destination' },
	{ id: 'client', title: _('Top Clients') },
	{ id: 'app', title: _('Top Apps'), group: 'application' }
];

/* flags.png: 20 x 15 px flags of flag-icons (MIT, flags-licence.txt), 20 in a row, in this order */
const FLAGS = (
	'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC ' +
	'CD CF CG CH CI CK CL CM CN CO CP CR CU CV CW CX CY CZ DE DG DJ DK DM DO DZ EC EE EG EH ER ES ET EU FI FJ FK FM FO FR ' +
	'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU IC ID IE IL IM IN IO IQ IR IS IT JE JM JO ' +
	'JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS ' +
	'MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PC PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS ' +
	'RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ ' +
	'UA UG UM UN US UY UZ VA VC VE VG VI VN VU WF WS XK XX YE YT ZA ZM ZW').split(' ');

const countryName = (cc) => !cc || cc == 'unknown' ? _('Unknown') : ccountry.name(cc);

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

const CLOCK = { hour: 'numeric', minute: '2-digit', second: '2-digit' };
const clock = (t) => data.fmtDateTime(t, { format: CLOCK });
const day = (t, year) => data.fmtDateTime(t, { format: { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}) } });
const stamp = (t) => _('%s at %s').format(day(t, true), clock(t));
/* "Today at 4:21:35 PM" */
const since = (t) => _('%s at %s').format(new Date(t * 1000).toDateString() == new Date().toDateString() ? _('Today') : day(t), clock(t));
/* when it began. Of one that was open before the router knew of it: before when.
   year: with the year, as in the panel */
const began = (r, year) => r.start ? (year ? stamp : since)(r.start) : !r.before ? null :
	_('Before %s').format(year || new Date(r.before * 1000).toDateString() != new Date().toDateString() ? (year ? stamp : since)(r.before) : clock(r.before));
const lasted = (r) => r.dur != null ? data.fmtDuration(r.dur) : r.least ? _('At least %s').format(data.fmtDuration(r.least)) : null;
const amount = (n) => Number(n || 0).toLocaleString();
const pct = (n, all) => !all ? '0%' : n && n / all < .001 ? '<0.1%' : `${(n / all * 100).toFixed(1).replace(/^(0|100)\.0$/, '$1')}%`;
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
		/* p: px on a phone, where the table is moved sideways */
		const sum = cols.reduce((n, c) => n + c.w, 0), slim = cols.reduce((n, c) => n + (c.p ?? c.w), 0);
		this.node.style.setProperty('--fl-min', `${sum}px`);
		this.node.style.setProperty('--fl-min-p', `${slim}px`);

		this.lines = new Map();		/* id -> { r, tr } */
		this.body = E('tbody');
		dom.content(this.content, E('table', { 'class': 'u-tbl u-fl-t' }, [
			E('thead', {}, [ E('tr', {}, cols.map((c) => E('th', { 'scope': 'col', 'class': `u-fl-c-${c.key}`, 'style': `--w: ${(c.w / sum * 100).toFixed(2)}%; --wp: ${((c.p ?? c.w) / slim * 100).toFixed(2)}%` }, [
				E('span', { 'class': 'u-fl-h' }, [ E('span', {}, [ c.title ]), c.menu ? E('button', {
					'type': 'button', 'class': `u-fl-f${this.opts.active(c.menu) ? ' active' : ''}`, 'data-filter': c.menu,
					'aria-label': _('Filter by %s').format(c.title), 'aria-haspopup': 'true', 'aria-pressed': String(!!this.opts.active(c.menu)),
					'click': (ev) => this.opts.menu(c, ev.currentTarget)
				}, [ data.icon('list-filter') ]) : '' ]) ]))) ]),
			this.body
		]));
		if (this.opts.edge) this.content.append(this.opts.edge);
	},

	line(r, cols) {
		return E('tr', { 'class': `u-click${r.blocked ? ' no' : ''}${r.id == this.selected ? ' sel' : ''}`, 'data-key': r.id, 'tabindex': '0',
			'click': () => this.opts.onclick(r),
			'keydown': (ev) => { if (ev.key == 'Enter') this.opts.onclick(r); }
		}, cols.map((c) => {
			const v = c.render ? c.render(r) : r[c.key];

			return E('td', { 'class': `u-fl-c-${c.key}` }, [ v == null || v === '' ? '-' : v ]);
		}));
	},

	/* the table has its own scroll bar; on a phone the cards and the pages move with it */
	scroller() { return matchMedia(PHONE).matches ? this.node.parentNode : this.content; },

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
			if (by) this.scroller().scrollBy({ top: i ? by + i * h : by, behavior: 'instant' });
		};
	}
});

const asset = (name) => L.Request.get(`${L.resource('cortex/' + name)}?v=${L.env.resource_version}`)
	.then((res) => res.ok ? res.json() : Promise.reject(new Error(`${name}: ${res.status}`)))
	.catch((e) => { console.warn('cortex.flows:', e); return null; });

/* an application: its icon and name */
const appTag = (name) => E('span', { 'class': 'u-fl-side' }, [ apps.icon(name), E('span', { 'title': name }, [ name ]) ]);

const isAddr = (v) => /^[\d.]+(,|$)|:/.test(v);
/* a network as the other pages call it; the one of a passthrough's port has the port's name */
let through = null;
const netName = (n) => through?.own.includes(n) && n != through.iface && n != `${through.iface}_6` ? (through.port ? data.portLabel(through.port) : data.devName(through.downstream)) : data.netLabel(n);
const zoneLabel = (z) => z == '-' ? _('This router') : netName(z);
const zoneName = (s) => s.client?.kind == 'gateway' ? zoneLabel('-') : s.zone ? zoneLabel(s.zone) : null;

const Flows = baseclass.extend({
	/* snap: data.load()'s; side: the node for the filters */
	__init__(snap, side) {
		this.side = side;
		this.mode = cui.store('cortex.ins.fview') == 'live' ? 'live' : 'history';
		this.interval = INTERVALS.includes(+cui.store('cortex.ins.every')) ? +cui.store('cortex.ins.every') : 0;
		this.map = cui.store('cortex.ins.map') ?? true;
		this.summary = cui.store('cortex.ins.fcards') ?? true;
		this.range = cui.store('cortex.ins.frange') in RANGES ? cui.store('cortex.ins.frange') : '1d';
		this.size = SIZES.includes(+cui.store('cortex.ins.fsize')) ? +cui.store('cortex.ins.fsize') : 100;
		this.page = 0;
		this.anchor = null;	/* on a further page: the first row of the list, as it was then */
		this.query = '';
		this.filters = {};	/* id -> [ value ] */
		this.not = new Set();	/* the ids of those that leave out what they name */
		this.names = {};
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
		[ ...GROUPS.map((g) => g.id), 'recording' ].forEach((id) => {
			if (cui.store(`cortex.grp.fl.${id}`) == null) cui.store(`cortex.grp.fl.${id}`, true);
		});

		this.panel = new cui.Panel({ onclose: () => { this.open = null; this.table.select(null); } });
		this.table = new FlowTable(this.columns(), {
			id: 'flows', onclick: (r) => this.show(r),
			active: (id) => this.values(id).length, running: () => this.mode == 'live', menu: (c, button) => this.openMenu(c, button),
			edge: E('div', { 'class': 'u-fl-edge' }, [ E('button', { 'type': 'button', 'aria-label': _('More columns'), 'click': () =>
				this.pane.scrollBy({ left: this.pane.clientWidth * .6, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' }) }, [ data.icon('chevron-right') ]) ]),
			noData: [], unavailable: () => this.failed ? [ _('Flows unavailable'), _('The router did not answer. Reload this page to try again.') ] : null
		});
		this.cards = E('div', { 'class': 'u-fl-cards' });
		this.foot = this.buildPager();
		this.table.node.prepend(this.cards);
		this.table.node.append(this.foot);
		this.bar = E('div', { 'class': 'u-fl-bar' });
		this.flood = E('div', { 'class': 'u-fl-flood', 'role': 'status', 'hidden': '' }, [ _('Too many changes to show each one. The newest are here, and the list is complete again every %d seconds.').format(AGAIN.flood / 1000) ]);
		this.pane = E('div', { 'class': 'u-fl-pane' }, [ this.table.node ]);
		this.pane.addEventListener('scroll', () => this.edge(), { passive: true });
		new ResizeObserver(() => this.edge()).observe(this.pane);
		this.node = E('div', { 'class': 'u-fl' }, [ this.bar, this.flood, this.pane ]);
		this.news = { open: (id) => this.opened(id), take: (ev) => this.take(ev), lost: () => this.lost() };
		this.search = cui.search(_('Search'), (q) => {
			window.clearTimeout(this.typing);
			this.typing = window.setTimeout(() => { this.query = q; this.changed(); }, 250);
		});
		this.build();

		const away = (ev) => { if (this.menu && !ev.target.closest('.u-fl-menu, .u-fl-f, .u-fl-calb')) this.closeMenu(); };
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
		apps.load().then(() => this.draw());
		asset('map.json').then((r) => { this.world = r || false; this.drawMap(); });
	},

	/* -- when it runs ----------------------------------------------------- */

	start() {
		this.on = true;
		this.node.hidden = false;
		document.body.classList.add('u-flows');
		dom.content(this.side, this.parts);
		/* there was none before: it is asked for again, but nobody waits for that */
		if (this.interval || !net.feed('flows', this.news) || this.alone) this.goAlone();
	},

	setEvery(s) {
		this.interval = s;
		cui.store('cortex.ins.every', s);
		if (!s) {
			/* asked for until it comes; then the questions stop */
			if (!net.feed('flows', this.news)) this.goAlone();
			return;
		}
		this.watch = this.ver = null;
		this.keep();
		net.feed('flows', null);
		this.goAlone();
	},

	hide() {
		this.on = false;
		this.node.hidden = true;
		net.feed('flows', null);
		[ this.timer, this.soon ].forEach((t) => window.clearTimeout(t));
		this.keep();
		this.closeMenu();
		this.sheet(false);
		this.panel.close();
		document.body.classList.remove('u-flows');
	},

	/* the stream is there: what it will tell goes on from the answer asked for now */
	opened(id) {
		if (!this.on || this.interval) return;
		this.keep();
		this.watch = id;
		this.alone = false;
		this.refresh(!!this.seen && !this.moved);
	},

	/* it ended, or there is none. It comes back by itself (net.js) */
	lost() {
		if (this.interval) return;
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
		this.refresh(!!this.seen && !this.moved);
	},

	/* the filters over the page, on a phone */
	sheet(open) {
		document.body.classList.toggle('u-fl-open', open);
		this.bar.querySelector('.u-fl-filters')?.setAttribute('aria-expanded', String(open));
	},

	/* With the stream only the durations of Live go on; without it the next
	   question comes, counted from the last one, and never so soon that the
	   router does little else */
	arm() {
		window.clearTimeout(this.timer);
		if (!this.on) return;
		if (!this.alone) {
			if (this.mode == 'live')
				this.timer = window.setTimeout(() => {
					if (!document.hidden) this.table.tick();
					this.arm();
				}, CALM);
			return;
		}
		const every = Math.max((this.interval || INTERVALS[1]) * 1000, 10 * (this.took || 0));
		this.timer = window.setTimeout(() => {
			/* the answer on its way, or the tab when it shows again, goes on */
			if (!this.flying && document.visibilityState != 'hidden') this.refresh(true);
		}, Math.max(0, this.asked + every - Date.now()));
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
		this.page = 0;
		this.anchor = null;
		this.moved = true;
		this.drawFilters();
		this.refresh();
	},

	/* -- asking the recorder ---------------------------------------------- */

	/* the counts that are on show: the cards, the map, the open lists */
	cols() {
		const on = [ 'result' ];

		if (this.summary && this.mode == 'history') on.push(...CARDS.map((c) => c.id));
		if (this.map) on.push('country');
		GROUPS.forEach((g) => { if (this.menu?.id == g.id || !cui.store(`cortex.grp.fl.${g.id}`)) on.push(g.col); });
		return [ ...new Set(on) ].join(',');
	},

	/* from and to, in seconds; 0: open */
	span() {
		if (this.mode != 'history') return [ 0, 0 ];
		return this.custom ? this.custom.map((t) => Math.floor(t / 1000)) : [ now() - RANGES[this.range], 0 ];
	},

	args() {
		const f = this.filters, q = this.query, [ since, before ] = this.span();
		const a = {
			status: this.mode == 'history' ? f.status?.[0] || '' : '', direction: (f.direction || []).join(','), country: (f.country || []).join(','),
			since, before, search: q, cols: this.cols(), not: [ ...this.not ].filter((id) => f[id]).map((id) => GROUP[id].param || id).join(',')
		};

		/* a device by what it is called here: by its MAC and its addresses */
		if (q) a.addrs = [ ...new Set(this.snap.clients.filter((c) => c.display?.toLowerCase().includes(q)).flatMap((c) => [ c.mac?.toLowerCase(), c.ip, ...(c.ipaddrs || []), ...(c.ip6addrs || []) ])) ].filter(Boolean).slice(0, 50).join(',');
		GROUPS.forEach((g) => { if (f[g.id]) a[g.param || g.id] = f[g.id].join(g.sep || ','); });
		return Object.assign(Object.fromEntries(FILTERS.map((k) => [ k, '' ])), a);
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
		const want = quiet && !live && !this.page && this.table.place() ? Math.ceil((this.rows.length + this.missed) / EXPORT) : 0, deep = Math.min(DEEP, want);
		/* a further page stays as it is: only the counts are asked for */
		const still = quiet && !live && this.page > 0;
		const size = still ? 1 : deep ? EXPORT : PAGE[mode], n = live ? this.pages : deep || 1;

		this.asked = Date.now();
		this.due = Infinity;
		window.clearTimeout(this.soon);
		this.ver = null;
		this.waits = [];
		if (!live) this.pages = 1;

		/* the router answers in this order: the first one names the stream */
		const p = this.flying = Promise.allSettled([ Promise.all(Array.from({ length: n }, (x, i) => ask(mode, f, i * size, size, i ? 0 : VALUES, watch, 0))) ]).then(([ r ]) => {
			if (req != this.req) return;
			this.flying = null;
			this.took = Date.now() - this.asked;
			if (r.reason) console.warn('cortex.flows:', r.reason);

			const pages = r.value || [], old = this.rows, first = pages[0] || {};
			/* what was open by then was open before every later answer, too; unless the router's clock was set */
			const was = this.status?.now, step = first.status?.now - was - (this.asked - this.heard) / 1000;
			if (live && Math.abs(step) < 10) {
				const key = (e) => `${e.i} ${e.src} ${e.sport}`, by = new Map(old.map((r) => [ key(r.e), r.before ]));
				pages.forEach((page) => page.flows?.forEach((e) => { if (e.before > by.get(key(e))) e.before = by.get(key(e)); }));
			}
			this.heard = this.asked;
			this.status = first.status || false;
			this.counts = first.counts || null;
			this.failed = !r.value;
			if (still && r.value) {
				this.total = first.total || 0;
				this.gap = true;
			} else {
				this.rows = [];
				this.total = 0;
				this.gap = false;
				pages.forEach((page) => this.add(page, old));
			}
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
				else this.again(this.mode == 'history' && (f.before || f.since > (this.status.oldest || 0)) ? AGAIN.drift : AGAIN.always);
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
			if (r) by.set(r.e.i, this.row(Object.assign({}, r.e, r.before ? { end: r.before + ev.ends[i + 1] } : { dur: ev.ends[i + 1], end: r.e.start + ev.ends[i + 1] })));
		}
		ev.flows.forEach((e) => { if (live || e.i >= low) by.set(e.i, this.row(e)); });
		this.rows = Array.from(by.values()).filter((r) => !gone.has(r.e.i) && (live || ev.first == null || r.e.i >= ev.first));
		this.order();
		this.total += ev.total || 0;
		this.count(ev);

		if (!live && !this.page && this.rows.length > Math.max(TRIM, this.size) && !this.table.place()) {
			this.rows.length = Math.max(PAGE.history, this.size);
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
		const p = this.flying = ask(this.mode, this.args(), live ? this.pages * size : 0, size, 0, this.watch || '', live ? 0 : this.rows.at(-1)?.e.i || 0).then((page) => {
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
	before(a, b) {
		return this.mode == 'live' ? (b.start || b.before || 0) - (a.start || a.before || 0) || (a.id < b.id ? -1 : 1) : b.e.i - a.e.i;
	},

	order() { this.rows.sort((a, b) => this.before(a, b)); },

	/* -- pages ------------------------------------------------------------- */

	/* the rows of the page on show. What came after the list was left for its
	   further pages waits on the first one: nothing moves meanwhile. A list
	   that is scrolled grows, so what is on show does not fall off its end */
	slice() {
		const rows = this.anchor ? this.rows.filter((r) => r === this.anchor || this.before(r, this.anchor) > 0) : this.rows;
		let end = (this.page + 1) * this.size;

		if (!this.page && this.last && this.table.place()) end = Math.max(end, rows.findIndex((r) => r.id == this.last) + 1);
		return rows.slice(this.page * this.size, end);
	},

	/* how many flows the pages are made of */
	all() { return this.anchor ? this.anchorTotal : this.total || 0; },

	turn(step) {
		const page = this.page + step;

		if (page < 0 || (step > 0 && page * this.size >= this.all())) return;
		if (!this.page && page) {
			this.anchor = this.rows[0];
			this.anchorTotal = this.total;
		}
		this.page = page;
		this.last = null;
		if (!page) this.anchor = null;
		this.draw();
		this.table.scroller().scrollTop = 0;
		if (!page && this.gap) this.refresh();
	},

	buildPager() {
		const step = (n, label, icon) => E('button', { 'type': 'button', 'class': 'u-fl-step', 'aria-label': label, 'click': () => this.turn(n) }, [ data.icon(icon) ]);

		this.prevPage = step(-1, _('Previous'), 'chevron-left');
		this.nextPage = step(1, _('Next'), 'chevron-right');
		this.more = E('span', { 'class': 'u-fl-more', 'role': 'status' });
		return E('div', { 'class': 'u-fl-foot' }, [ this.prevPage, this.nextPage, this.more,
			E('label', { 'class': 'u-fl-size' }, [ _('Rows Per Page:'), E('select', { 'change': (ev) => {
				this.size = +ev.target.value;
				cui.store('cortex.ins.fsize', this.size);
				this.page = 0;
				this.anchor = this.last = null;
				this.draw();
				this.table.scroller().scrollTop = 0;
			} }, SIZES.map((n) => E('option', { 'value': n, 'selected': n == this.size ? '' : null }, [ String(n) ]))) ]) ]);
	},

	drawPager(rows) {
		const at = this.page * this.size, all = this.all(), live = this.mode == 'live';

		this.more.textContent = !rows.length ? '' : (live ? _('%s-%s of %s Connections') : _('%s-%s of %s Flows')).format(amount(at + 1), amount(at + rows.length), amount(all));
		this.prevPage.disabled = !this.page;
		this.nextPage.disabled = at + rows.length >= all;
		this.foot.hidden = !rows.length && !this.page;
	},

	/* -- what a flow says ------------------------------------------------- */

	setClients(snap) {
		this.snap = snap;
		through = data.passthroughWan(snap.netcfg);
		snap.clients ??= [];
		this.clients = {};
		snap.clients.forEach((c) => [ c.mac?.toLowerCase(), c.ip, ...(c.ipaddrs || []), ...(c.ip6addrs || []) ].forEach((a) => { if (a) this.clients[a] = c; }));
	},

	/* an address or a MAC of this side: { name, client, mac, vendor }. known: what
	   the router says about it (rpcd cortex.flows, devices()) */
	device(addr, known = {}) {
		const c = this.clients[addr] || this.clients[known.mac?.toLowerCase()];
		if (c) return { name: c.display, client: c, mac: c.mac, vendor: c.vendor, model: c.model };
		if (known.self) return { name: this.snap.board?.hostname || _('This router'), client: { kind: 'gateway' } };
		const mac = known.mac ? { mac: known.mac, vendor: known.vendor } : {};
		/* the router behind a passthrough port: its maker and the end of its MAC */
		if (known.behind && known.mac) return { name: `${known.vendor || _('Device')} ${known.mac.slice(-5).toLowerCase()}`, client: this.clients[known.mac.toLowerCase()] ?? { kind: 'router' }, ...mac };
		return known.name ? { name: known.name, client: {}, ...mac } : mac;
	},

	row(e) {
		const remote = e.remote == 'src' ? 'src' : e.dir == 'internal' ? null : 'dst';
		const side = (k) => {
			const d = this.device(e[k], { self: e[`${k}_self`], behind: e[`${k}_behind`], mac: e[`${k}_mac`], vendor: e[`${k}_vendor`], name: e[`${k}_name`] });
			const far = k == remote && !d.name;

			return Object.assign(d, { addr: e[k], port: e[k == 'src' ? 'sport' : 'dport'], zone: e[`${k}_zone`], net: e[`${k}_net`],
				country: far ? e.country : null, host: far ? e.hostname : null });
		};
		const src = side('src'), dst = side('dst'), live = this.mode == 'live', start = e.start;
		const place = (k, dev) => k.client?.kind == 'gateway' ? null : k.net ? netName(k.net) : dev;
		const label = (s) => s.name || (s.host ? `${s.host} (${s.addr})` : s.addr);

		return {
			/* a connection keeps its two ends, and its number */
			id: [ e.proto, e.src, e.sport, e.dst, e.dport, e.i ].join(' '),
			e, src, dst, src_name: label(src), dst_name: label(dst),
			action: e.result == 'blocked' ? _('Block') : _('Allow'), blocked: e.result == 'blocked', app: e.app || apps.of(e.hostname),
			from: place(src, e['in']), to: place(dst, e.out),
			service: service(e.dport, e.proto), rule: e.rule, direction: DIRECTION[e.dir], dir: e.dir,
			start, before: e.before, get dur() { return e.dur ?? (live && start ? Math.max(0, now() - start) : null); },
			/* where the start is not known */
			get least() { return e.before ? Math.max(0, (e.end ?? (live ? now() : e.before)) - e.before) : null; },
			country: e.country, host: e.hostname, proto: String(e.proto || '').toUpperCase(), family: e.family == 'ipv6' ? 'IPv6' : 'IPv4'
		};
	},

	columns() {
		const text = (s) => E('span', { 'title': s }, [ s ]);
		const side = (s, label) => E('span', { 'class': 'u-fl-side' }, [
			s.client ? (s.client.kind ? cui.client(s.client, 16) : '') : s.country && FLAGS.includes(s.country) ? flag(s.country) : '', text(label) ]);

		const hide = (key, title, w, render, menu = key) => ({ key, title, w, render, menu, hidden: true });
		const per = (k, t) => [
			hide(`${k}_mac`, _('%s MAC').format(t), 140, (r) => r[k].mac?.toLowerCase()),
			hide(`${k}_ip`, _('%s IP').format(t), 140, (r) => text(r[k].addr)),
			hide(`${k}_port`, _('%s Port').format(t), 90, (r) => r[k].port ? String(r[k].port) : null),
			hide(`${k}_country`, _('%s Region').format(t), 140, (r) => r[k].country ? country(r[k].country) : null)
		];
		const zone = (k, t) => hide(`${k}_zone`, _('%s Zone').format(t), 120, (r) => zoneName(r[k]));

		/* w: px at the least, and its share of the room there is beyond that */
		return [
			zone('src', _('Src.')),
			{ key: 'src_name', title: _('Source'), w: 168, p: 140, fixed: true, menu: 'source', render: (r) => side(r.src, r.src_name) },
			...per('src', _('Src.')), zone('dst', _('Dst.')),
			{ key: 'dst_name', title: _('Destination'), w: 262, p: 210, fixed: true, menu: 'destination', render: (r) => side(r.dst, r.dst_name) },
			...per('dst', _('Dst.')),
			{ key: 'service', title: _('Service'), w: 92, menu: 'service' },
			{ key: 'app', title: _('Application'), w: 120, menu: 'application', render: (r) => r.app ? appTag(r.app) : null },
			hide('proto', _('Protocol'), 96, null, 'protocol'),
			{ key: 'dir', title: _('Dir.'), w: 66, menu: 'direction', render: (r) => r.dir ? E('span', { 'class': 'u-fl-dir', 'role': 'img', 'aria-label': r.direction, 'title': r.direction }, [ data.icon(ARROW[r.dir]) ]) : null },
			{ key: 'in', title: _('In'), w: 76, menu: 'src_net', render: (r) => r.from ? text(r.from) : null },
			{ key: 'out', title: _('Out'), w: 76, menu: 'dst_net', render: (r) => r.to ? text(r.to) : null },
			hide('policy', _('Policy'), 160, (r) => r.rule ? text(r.rule) : null),
			{ key: 'action', title: _('Action'), w: 82, menu: this.mode == 'history' ? 'status' : null },
			hide('category', _('Category'), 130, (r) => apps.category(r.app), null),
			hide('family', _('IP Version'), 90, null, null),
			hide('dur', _('Duration'), 90, lasted, null),
			{ key: 'start', title: _('Date / Time'), w: 160, render: (r) => r.start ? began(r) : r.before ? E('span', { 'title': _('It was open before the router began to watch it.') }, [ began(r) ]) : null }
		/* a recorder from before "before": without one known start it would be a row of dashes */
		].filter((c) => c.key != 'start' || this.mode == 'history' || this.rows.some((r) => r.start || r.before));
	},

	/* -- filters ---------------------------------------------------------- */

	values(id) { return this.filters[id] || []; },
	filtered() { return !!this.query || Object.keys(this.filters).length > 0; },

	/* how many single values the recorder takes in one filter */
	room(values) { return values.flatMap((v) => v.split(',')).length <= (this.status?.list_max || 32); },

	/* one: only one value at a time */
	pick(id, values, on, one) {
		const v = one ? [] : this.values(id).filter((x) => !values.includes(x));

		if (on) v.push(...values);
		if (!this.room(v)) {
			ui.addTimeLimitedNotification(null, E('p', {}, [ _('That is too much for one filter. Take some out first.') ]), 5000, 'warning');
			return this.drawFilters();
		}
		if (v.length) this.filters[id] = v;
		else {
			delete this.filters[id];
			if (!on) this.not.delete(id);
		}
		this.changed();
	},

	/* -> [ { value, label, n, node() } ]: what a filter offers, the most
	   frequent first; what is picked stays on the list */
	options(id) {
		const g = GROUP[id], c = this.counts || {}, known = c.devices || {}, nets = c.nets || {}, counts = c[g.col] || {};
		const list = (label) => Object.keys(counts).filter((k) => k != '_rest').map((k) => ({ value: k, label: label(k), n: counts[k] })).filter((o) => o.label);
		/* one entry per name: a device has several addresses, a service several ports */
		const merge = (l, same) => {
			const by = new Map();
			l.forEach((o) => { const h = by.get(o.label); if (h) { if (!same) h.value += `,${o.value}`; h.n += o.n; } else by.set(o.label, o); });
			return Array.from(by.values());
		};
		const device = (a) => this.device(a, known[a]).name || a;
		const withIcon = (l) => l.map((o) => {
			const a = o.value.split(',')[0], c = this.device(a, known[a]).client;
			return c?.kind ? Object.assign(o, { node: () => E('span', { 'class': 'u-fl-side' }, [ cui.client(c, 16), E('span', { 'title': o.label }, [ o.label ]) ]) }) : o;
		});
		const kind = id.replace(/^(src|dst)_/, '');
		let l;

		switch (kind) {
		case 'source': l = withIcon(merge(list(device))); break;
		/* a name is asked for in full: "=" */
		case 'destination': l = withIcon(merge(list(device))).map((o) => Object.assign(o, { value: isAddr(o.value) ? o.value : `=${o.value}` })); break;
		case 'zone': l = merge(list((k) => nets[k]?.zone).map((o) => Object.assign(o, { value: o.label, label: zoneLabel(o.label) })), true); break;
		case 'net': l = merge(list((k) => nets[k]?.name).map((o) => Object.assign(o, { value: o.label, label: o.label == '-' ? _('This router') : netName(o.label) })), true); break;
		case 'country': l = list(countryName).map((o) => Object.assign(o, { node: () => country(o.value) })); break;
		case 'service': l = merge(list((k) => +k ? SERVICES[k] || null : 'ICMP')); break;
		case 'protocol': l = list((k) => k == 'other' ? _('Other') : k.toUpperCase()); break;
		case 'application': l = list((k) => k).map((o) => Object.assign(o, { node: () => appTag(o.value) })); break;
		default: l = list((k) => k);
		}
		this.values(id).forEach((v, i, on) => {
			const label = this.names[`${id} ${v}`] || v.replace(/^=/, ''), o = l.find((o) => o.label == label);

			/* the same name, with one more address by now */
			if (o) on[i] = o.value;
			else l.push({ value: v, label, n: 0 });
		});
		l.forEach((o) => this.names[`${id} ${o.value}`] = o.label);

		return l.sort((a, b) => b.n - a.n || a.label.localeCompare(b.label, undefined, { numeric: true }));
	},

	/* the list of a filter, in the side column or under a column's title */
	box(id) {
		const g = GROUP[id];

		return new fui.FilterBox({
			title: g.title, options: () => this.options(id), values: () => this.values(id), excluded: () => this.not.has(id),
			pick: (values, on) => this.pick(id, values, on), room: (values) => this.room([ ...new Set([ ...this.values(id), ...values ]) ]),
			exclude: (on) => {
				this.not[on ? 'add' : 'delete'](id);
				if (this.values(id).length) this.changed();
				else this.drawFilters();
			},
			typed: (text) => g.typed?.test(text) ? { value: text.toLowerCase(), label: text.toLowerCase(), n: null } :
				id == 'destination' && /^[a-z0-9.:-]{3,63}$/i.test(text) ? { value: text.toLowerCase(), label: _('%s (any part of the name)').format(text.toLowerCase()), n: null } : null
		});
	},

	/* the count of a list that nobody saw yet comes with the next answer */
	need(id) {
		if (this.counts && !(GROUP[id].col in this.counts)) this.refresh(true);
	},

	/* After news: the numbers at once. New entries and another order only now
	   and then, and never under a pointer or the keyboard's focus: what is
	   about to be clicked must not move away */
	recount() {
		const side = this.parts[0];

		this.drawMap();
		this.drawCards();
		if (!this.menu && !side.matches(':hover') && !side.contains(document.activeElement) && Date.now() - this.drawn > CALM)
			return this.drawFilters();
		GROUPS.forEach((g) => { if (this.isOpen(g.id)) this.boxes[g.id].recount(); });
		this.menu?.box?.recount();
	},

	isOpen(id) { return !cui.store(`cortex.grp.fl.${id}`); },

	openMenu(c, button) {
		const again = this.menu?.id == c.menu;

		this.closeMenu();
		if (again) return;

		const node = E('div', { 'class': 'u-fl-menu', 'role': 'group', 'aria-label': _('Filter by %s').format(c.title) });
		this.menu = { id: c.menu, node, button: () => this.table.node.querySelector(`[data-filter="${c.menu}"]`) };
		if (GROUP[c.menu]) {
			this.menu.box = this.box(c.menu);
			node.append(this.menu.box.node);
			node.classList.add('wide');
			this.need(c.menu);
		}
		this.drawMenu();
		document.body.appendChild(node);

		const b = button.getBoundingClientRect();
		node.style.left = `${Math.max(8, Math.min(b.left - 8, innerWidth - node.offsetWidth - 8))}px`;
		node.style.top = `${b.bottom + 6}px`;
		node.style.maxHeight = `${Math.min(400, innerHeight - b.bottom - 18)}px`;
		node.querySelector('input[type=search], input')?.focus({ preventScroll: true });
	},

	drawMenu() {
		const m = this.menu;

		if (m?.box) return m.box.draw();
		if (m) dom.content(m.node, (m.id == 'direction' ? Object.keys(DIRECTION).map((d) => [ d, DIRECTION[d] ]) : [ [ 'allowed', _('Allow') ], [ 'blocked', _('Block') ] ]).map(([ v, t ]) =>
			cui.check(E('span', {}, [ t ]), null, this.values(m.id).includes(v), (on) => this.pick(m.id, [ v ], on, m.id == 'status'))));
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
		this.dirs = E('div', { 'class': 'u-fl-dirs' });
		this.boxes = Object.fromEntries(GROUPS.map((g) => [ g.id, this.box(g.id) ]));
		this.heads = {};
		this.recBox = cui.group('fl.recording', _('Recording'), []);
		this.groups = E('div', {}, [ ...GROUPS.map((g) => {
			const node = cui.group(`fl.${g.id}`, g.title, [ this.boxes[g.id].node ]), head = node.querySelector('button');

			this.heads[g.id] = head.querySelector('span');
			head.addEventListener('click', () => {
				if (!this.isOpen(g.id)) return;
				this.boxes[g.id].draw();
				this.need(g.id);
			});
			return node;
		}), this.recBox ]);
		this.links = E('div', { 'class': 'u-fl-links' });
		this.parts = [
			E('div', { 'class': 'u-fl-scroll' }, [
				E('div', { 'class': 'u-fl-search' }, [ this.search, E('button', { 'type': 'button', 'class': 'u-fl-refresh', 'aria-label': _('Refresh'), 'data-tip': _('Refresh'),
					'click': () => this.refresh(true) }, [ data.icon('refresh-cw') ]) ]),
				this.top, this.note,
				cui.toggle(_('Flows on Map'), this.map, (on) => { this.map = on; cui.store('cortex.ins.map', on); this.drawMap(); if (on && this.counts && !this.counts.country) this.refresh(true); }),
				this.mapBox, this.dirs, this.groups
			]),
			this.links
		];
		this.buildTop();
		this.drawFilters();
	},

	buildTop() {
		const live = this.mode == 'live', btn = (on, label, icon, fn) => E('button', { 'type': 'button', 'class': `u-fl-q${on ? ' active' : ''}`, 'aria-pressed': String(on), 'aria-label': label, 'title': label, 'click': fn }, [ data.icon(icon) ]);
		const status = this.filters.status?.[0];

		dom.content(this.top, [
			cui.cap([ { id: 'history', label: _('History') }, { id: 'live', label: _('Live'), dot: true } ].map((o) => ({ id: o.id, label: E('span', {}, [ o.dot ? cui.dot(live ? 'ok' : '') : '', o.label ]) })), this.mode, (id) => this.setMode(id), 'u-fl-seg'),
			live ? '' : this.ranges = E('div', { 'class': 'u-cap u-fl-seg', 'role': 'group', 'aria-label': _('Time Range') }, [
				...[ [ '1h', '1h' ], [ '1d', '1D' ], [ '1w', '1W' ], [ '1m', '1M' ] ].map(([ id, t ]) => E('button', { 'type': 'button', 'class': !this.custom && this.range == id ? 'active' : '', 'aria-pressed': String(!this.custom && this.range == id),
					'click': () => this.setRange(id) }, [ t ])),
				E('button', { 'type': 'button', 'class': `u-fl-calb${this.custom ? ' active' : ''}`, 'aria-pressed': String(!!this.custom), 'aria-haspopup': 'dialog', 'aria-label': _('Choose a time'), 'title': _('Choose a time'),
					'click': (ev) => this.openCalendar(ev.currentTarget) }, [ data.icon('calendar-days') ]) ]),
			(this.reached = null, this.reach = E('div', { 'class': 'u-fl-reach' })),
			E('div', { 'class': 'u-fl-cap', 'id': 'u-fl-int' }, [ _('Refresh Interval') ]),
			cui.cap(INTERVALS.map((s) => ({ id: s, label: s ? `${s}s` : _('Now') })), this.interval, (s) => this.setEvery(s), 'u-fl-seg'),
			...(live ? [] : [
				E('div', { 'class': 'u-fl-quick' }, [
					btn(status == 'allowed', _('Allowed'), 'circle-check', () => this.pick('status', [ 'allowed' ], status != 'allowed', true)),
					btn(status == 'blocked', _('Blocked'), 'circle-x', () => this.pick('status', [ 'blocked' ], status != 'blocked', true)) ]),
				cui.toggle(_('Flow Summary'), this.summary, (on) => {
					this.summary = on;
					cui.store('cortex.ins.fcards', on);
					this.drawCards();
					if (on && this.counts && !CARDS.every((c) => c.id in this.counts)) this.refresh(true);
				}),
				cui.group('fl.flows', _('Flows'), [ [ null, _('All Flows') ], [ 'blocked', _('Blocked') ] ].map(([ v, t ]) => E('label', { 'class': 'u-check' }, [
					E('input', { 'type': 'radio', 'name': 'fl-status', 'checked': (status ?? null) == v ? '' : null, 'change': () => this.pick('status', [ v ], !!v, true) }), E('span', {}, [ t ]) ])))
			])
		]);
		this.top.querySelectorAll('.u-fl-seg button:not([aria-label])').forEach((b) => b.setAttribute('aria-label', b.textContent));
		this.drawReach();
	},

	setRange(id, custom) {
		this.custom = custom || null;
		if (id) {
			this.range = id;
			cui.store('cortex.ins.frange', id);
		}
		this.closeMenu();
		this.buildTop();
		this.changed();
	},

	openCalendar(button) {
		const again = this.menu?.id == 'time';

		this.closeMenu();
		if (again) return;

		const cal = new fui.Calendar({
			from: this.custom?.[0] ?? Date.now() - RANGES[this.range] * 1000, to: this.custom?.[1] ?? Date.now(), oldest: this.status?.oldest ? this.status.oldest * 1000 : null,
			apply: (from, to) => this.setRange(null, [ from, to ]), cancel: () => this.closeMenu(true)
		});
		const node = E('div', { 'class': 'u-fl-menu cal' }, [ cal.node ]), b = button.getBoundingClientRect();

		this.menu = { id: 'time', node, button: () => this.top.querySelector('.u-fl-calb') };
		document.body.appendChild(node);
		node.style.left = `${Math.max(8, Math.min(b.left - 8, innerWidth - node.offsetWidth - 8))}px`;
		node.style.top = `${Math.max(8, Math.min(b.bottom + 6, innerHeight - node.offsetHeight - 8))}px`;
		node.querySelector('.u-cal-days .end')?.focus({ preventScroll: true });
	},

	/* how far back the list really goes, when that is less than was asked for */
	drawReach() {
		const st = this.status, [ from ] = this.span(), old = st?.oldest;

		if (!this.reach) return;
		const short = this.mode == 'history' && st?.running && old && from < old - 60;
		const age = short ? now() - old : 0, full = st?.entries >= st?.capacity;
		/* a history on a USB drive: what is wrong with it, or that there could be one */
		const h = st?.history, bad = this.mode == 'history' && drive.problem(h);
		const offer = short && h?.usable && !h.on;
		const text = bad ? bad : !short ? '' : full || h?.on ? _('Keeps about the last %s.').format(data.fmtDuration(age)) : _('Goes back %s so far.').format(data.fmtDuration(age));

		const key = `${text}|${offer}`;
		this.reach.hidden = !text;
		this.reach.classList.toggle('bad', !!bad);
		if (this.reached == key) return;
		this.reached = key;
		const link = (label) => E('a', { 'class': 'u-link', 'href': L.url('admin/settings/storage') }, [ label ]);
		dom.content(this.reach, [ text, ...(offer ? [ ' ', link(_('Plug in a USB drive to keep more.')) ] : bad ? [ ' ', link(_('Storage Settings')) ] : []) ]);
	},

	/* -- cards ------------------------------------------------------------- */

	/* the most frequent of a count: [ { label, n, node } ] */
	top5(card, max) {
		const c = this.counts || {}, known = c.devices || {}, counts = c[card.id] || {}, by = new Map();
		const g = card.group, on = g ? this.values(g).flatMap((v) => v.split(',')).map((v) => v.replace(/^=/, '')) : [], not = this.not.has(g);

		for (const k in counts) {
			/* a filter's own values are all in the count: here only what the list shows */
			if (k == '_rest' || (on.length && (card.id == 'app' ? on.includes(k) : on.some((v) => v == k || (!isAddr(v) && k.includes(v)))) == not)) continue;
			const d = card.id == 'app' ? {} : this.device(k, known[k]), label = d.name || k, o = by.get(label);

			if (o) o.n += counts[k];
			else by.set(label, { label, n: counts[k], client: d.client, app: card.id == 'app' ? k : null });
		}
		return Array.from(by.values()).sort((a, b) => b.n - a.n || a.label.localeCompare(b.label)).slice(0, max);
	},

	lines(list) {
		return list.map((o) => E('div', { 'class': 'u-fl-line' }, [
			E('span', { 'class': 'u-fl-side' }, [ o.app ? apps.icon(o.app) : o.icon ? data.icon(o.icon) : o.client?.kind ? cui.client(o.client, 16) : '', E('span', { 'title': o.label }, [ o.label ]) ]), E('span', {}, [ o.text ?? amount(o.n) ]) ]));
	},

	drawCards() {
		const c = this.counts, on = this.summary && this.mode == 'history' && !this.failed;

		this.cards.hidden = !on;
		if (!on) return;

		const res = c?.result || {}, st = this.filters.status?.[0], n = (k) => st && st != k ? 0 : res[k] || 0, all = n('allowed') + n('blocked');
		const old = Math.max(this.status?.oldest || 0, this.span()[0]), till = this.span()[1] || now();
		const cards = [ { title: _('Flow Summary'), list: !c ? [] : [
			{ label: _('Total'), icon: 'arrow-down-up', n: all },
			{ label: _('Allowed'), icon: 'circle-check', text: `${amount(n('allowed'))} (${pct(n('allowed'), all)})` },
			{ label: _('Blocked'), icon: 'circle-x', text: `${amount(n('blocked'))} (${pct(n('blocked'), all)})` },
			...(this.status?.oldest && till > old ? [ { label: _('Time Covered'), icon: 'clock', text: data.fmtDuration(till - old) } ] : [])
		] }, ...CARDS.map((k) => ({ ...k, list: this.top5(k, TOP) })) ];
		const look = JSON.stringify(cards);

		if (look == this.cardLook && this.cards.hasChildNodes()) return;
		this.cardLook = look;
		const focus = this.cards.contains(document.activeElement) ? document.activeElement.dataset.card : null;
		dom.content(this.cards, cards.map((k) => E('section', { 'class': 'u-fl-card', 'aria-label': k.title }, [
			E('div', { 'class': 'u-fl-card-h' }, [ E('span', {}, [ k.title ]), k.id && k.list.length ? E('button', { 'type': 'button', 'class': 'u-link', 'data-card': k.id, 'aria-label': _('See More: %s').format(k.title), 'click': () => this.showTop(k) }, [ _('See More') ]) : '' ]),
			...(k.list.length ? this.lines(k.list) : [ E('div', { 'class': 'u-fl-note' }, [ !c ? _('Loading…') : k.id == 'app' ? _('No known apps yet') : _('None') ]) ])
		])));
		if (focus) this.cards.querySelector(`[data-card="${focus}"]`)?.focus({ preventScroll: true });
	},

	showTop(card) {
		const list = this.top5(card, TOP_ALL);

		this.open = null;
		this.table.select(null);
		this.panel.open(card.title, [ { id: 'top', render: () => [
			cui.section(null, this.lines(list)),
			E('div', { 'class': 'u-fl-note' }, [ card.id == 'app' ? _('By number of flows, for the sites whose app is known.') : _('By number of flows.'), ' ', _('Showing %d records.').format(list.length) ])
		] } ]);
	},

	drawFilters() {
		const n = Object.values(this.filters).reduce((s, v) => s + v.length, 0) + (this.query ? 1 : 0);
		const live = this.mode == 'live', st = this.status;
		this.drawn = Date.now();
		const recAt = this.recBox.contains(document.activeElement) ? document.activeElement.value : null;
		const topAt = this.top.contains(document.activeElement) ? [ ...this.top.querySelectorAll('input, button') ].indexOf(document.activeElement) : -1;

		GROUPS.forEach((g) => {
			const k = this.values(g.id).length, t = k ? `${g.title} (${k})` : g.title;

			if (this.heads[g.id].textContent != t) this.heads[g.id].textContent = t;
			if (this.isOpen(g.id)) this.boxes[g.id].draw();
		});
		this.buildTop();
		const dir = this.values('direction'), dirAt = this.dirs.contains(document.activeElement) ? document.activeElement.dataset.dir : null;
		dom.content(this.dirs, [ E('span', {}, [ _('Direction') ]), ...Object.keys(DIRECTION).map((d) => E('button', {
			'type': 'button', 'class': `u-fl-q${dir.includes(d) ? ' active' : ''}`, 'data-dir': d, 'aria-pressed': String(dir.includes(d)), 'aria-label': DIRECTION[d], 'title': DIRECTION[d],
			'click': () => this.pick('direction', [ d ], !dir.includes(d)) }, [ data.icon(ARROW[d]) ])) ]);
		if (dirAt) this.dirs.querySelector(`[data-dir="${dirAt}"]`)?.focus({ preventScroll: true });

		/* nothing about the recorder before it has answered */
		const problem = st == null ? null : !st ? _('The recorder\'s state could not be read.') : st.mode == 'off' ? _('Recording is off.') : !st.running ? _('The flow recorder is not running.') :
			/* packages can be installed one at a time */
			!st.list_max ? _('The flow recorder is older than this page: some filters and cards do not work. Update the router, or the package cortex-flowd.') : null;
		this.note.hidden = !problem;
		this.note.textContent = problem || '';

		dom.content(this.recBox.querySelector('.u-fgrp-body'), this.recording());
		if (recAt) this.recBox.querySelector(`input[value="${recAt}"]`)?.focus({ preventScroll: true });
		if (topAt >= 0) this.top.querySelectorAll('input, button')[topAt]?.focus({ preventScroll: true });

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
		this.not.clear();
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
			E('input', { 'type': 'radio', 'name': 'fl-mode', 'value': m, 'checked': st.mode == m ? '' : null, 'change': (ev) => {
				ev.target.closest('.u-fgrp-body').inert = true;
				CALL.setMode(m).catch((e) => {
					console.warn('cortex.flows:', e);
					ui.addNotification(null, E('p', {}, [ _('The recording mode could not be changed.') ]), 'danger');
				}).then(() => this.refresh()).then(() => {
					/* the recorder starts: so can the stream */
					if (this.alone) window.setTimeout(() => { if (this.on && this.alone && !this.interval) { net.feed('flows', null); net.feed('flows', this.news); } }, 2000);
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
		if (this.landBox.dataset.on != String(on)) {
			this.landBox.dataset.on = String(on);
			dom.content(this.landBox, this.lands());
		}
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

	/* the countries picked on the map, each with a button that takes it back */
	lands() {
		return this.values('country').map((cc) => E('button', { 'type': 'button', 'class': 'u-fl-land', 'title': _('Remove'), 'click': () => this.pick('country', [ cc ], false) }, [ country(cc), data.icon('x') ]));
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
			if (cc) this.pick('country', [ cc ], !this.values('country').includes(cc));
		});
		this.landBox = E('div', { 'class': 'u-fl-lands' });
		dom.content(this.mapBox, [ svg, this.landBox, this.credit() ]);
	},

	/* -- table ------------------------------------------------------------ */

	/* on a phone: is there more of the table to the right? */
	edge() {
		const p = this.pane;

		p.classList.toggle('more', p.scrollLeft + p.clientWidth < p.scrollWidth - 8);
	},

	draw() {
		const live = this.mode == 'live', st = this.status;

		if (!this.on) return;
		if (!this.seen || (this.moved && this.flying)) {
			/* the answer to the first question, or to another one, is on its way */
			this.node.classList.add('busy');
			if (this.seen) return;
		}
		else this.node.classList.remove('busy');

		this.flood.hidden = !(Date.now() - this.flooded < 3000);
		this.table.cols = this.columns();
		this.table.opts.noData = !this.seen ? [ _('Loading…') ] :
			st && st.mode == 'off' ? [ _('Recording Off'), _('Turn it on under Recording, the last entry of the filter column.') ] :
			st && !st.running ? [ _('Flow Recorder Not Running'), _('Restart the router, or switch the recording off and on again.') ] :
			live ? [ _('No Active Flows'), _('No connections are open right now.') ] :
			[ _('No Flows'), st && st.mode == 'blocked' ? _('Nothing has been blocked yet. Only blocked connections are recorded.') : _('No connections have been recorded yet.') ];
		const rows = this.slice(), at = (this.page + 1) * this.size;
		this.table.update(rows, this.seen && this.filtered() && !(st && (st.mode == 'off' || !st.running)));
		this.last = rows.at(-1)?.id;
		this.drawPager(rows);
		this.edge();
		this.drawCards();
		this.drawReach();
		/* the rest of this page, and for Live all there are: the kernel's list has no order */
		if (this.hasMore && !this.flying && (live ? this.rows.length < Math.max(LIVE_ALL, at + this.size) : rows.length < this.size && at - this.size < this.all()))
			window.setTimeout(() => this.next(), 0);
	},

	/* -- one flow --------------------------------------------------------- */

	show(r) {
		this.open = { id: r.id, r, seen: this.seen, gone: false, drawn: Date.now() };
		this.table.select(r.id);
		this.panel.open(this.title(), [ { id: 'flow', render: () => this.detail() } ]);
	},

	title() { return began(this.open.r, true) || _('Seen %s').format(clock(this.open.seen)); },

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
		const { r, gone } = this.open, far = (s) => s.client?.kind != 'gateway' && s.net ? netName(s.net) : null;
		const chip = (t) => t ? data.chip(t, 'off') : null;
		const who = (s) => !s.name ? null : s.client?.mac ?
			E('a', { 'class': 'u-fl-who', 'href': `${L.url('admin/clients')}#client=${s.client.mac}` }, [ cui.client(s.client, 16), E('span', {}, [ s.name ]) ]) :
			E('span', { 'class': 'u-fl-who' }, [ s.client?.kind ? cui.client(s.client, 16) : '', E('span', {}, [ s.name ]) ]);
		const side = (title, s, id) => cui.section(title, cui.kv([
			[ s.client?.kind == 'gateway' ? _('Device') : _('Client'), who(s) ], [ _('IP Address'), s.addr ], [ _('MAC Address'), s.mac?.toLowerCase() ], [ _('Hostname'), s.host ],
			[ _('Vendor'), s.vendor ], [ _('Model'), s.model ], [ _('Region'), s.country ? country(s.country) : null ],
			[ _('Port'), s.port ? String(s.port) : null ], [ _('Zone'), chip(zoneName(s)) ], [ _('Network'), far(s) ]
		]), { id });

		return [
			gone ? E('div', { 'class': 'u-fl-gone', 'role': 'status' }, [ _('This connection has ended.') ]) : '',
			cui.section(null, cui.kv([
				[ _('Action'), r.action ], [ _('Policy'), r.rule ], [ _('Policy Type'), r.rule ? _('Firewall') : null ],
				[ _('Direction'), r.dir ? E('span', { 'class': 'u-fl-side' }, [ data.icon(ARROW[r.dir]), E('span', {}, [ r.direction ]) ]) : null ],
				[ _('Service'), r.service ], [ _('Application'), r.app ? appTag(r.app) : null ], [ _('Category'), apps.category(r.app) ],
				[ _('Incoming Network / Interface'), r.from ], [ _('Outgoing Network / Interface'), r.to ]
			])),
			side(_('Source'), r.src, 'fl.src'), side(_('Destination'), r.dst, 'fl.dst'),
			cui.section(_('Traffic Info'), cui.kv([
				[ _('Protocol'), r.proto ], [ _('IP Version'), r.family ],
				[ _('Duration'), r.blocked ? null : lasted(r) ],
				[ _('Session Started'), began(r, true) ], [ _('Session Ended'), r.e.end && !r.blocked ? stamp(r.e.end) : null ]
			]), { id: 'fl.info' })
		];
	},

	/* -- download: all rows of this view with its filters ------------------ */

	download() {
		const live = this.mode == 'live', size = live ? PAGE.live : EXPORT, f = this.args(), rows = [];
		const page = (at, from) => ask(this.mode, f, at, size, 0, '', from).then((p) => {
			rows.push(...(p.flows || []).map((e) => this.row(e)));
			return p.has_more && p.flows?.length && rows.length < EXPORT_MAX ? live ? page(at + size, 0) : page(0, p.flows.at(-1).i) : null;
		});
		/* local time, as spreadsheets read it */
		const time = (t) => t ? new Date((t - new Date(t * 1000).getTimezoneOffset() * 60) * 1000).toISOString().slice(0, 19).replace('T', ' ') : '';
		const head = [ _('Time'), _('Action'), _('Source'), _('Source Address'), _('Source Port'), _('Destination'), _('Destination Address'), _('Destination Port'),
			_('Service'), _('Protocol'), _('Application'), _('Policy'), _('Direction'), _('Region'), _('In'), _('Out'), _('Duration (s)') ];

		return page(0, 0).then(() => cui.downloadCSV(live ? 'cortex-flows-live.csv' : 'cortex-flows.csv', [ head ].concat(rows.map((r) => [
			r.before ? _('Before %s').format(time(r.before)) : time(r.start), r.action, r.src.name || r.src.host || '', r.src.addr, r.src.port || '', r.dst.name || r.dst.host || '', r.dst.addr, r.dst.port || '',
			r.service, r.proto, r.app || '', r.rule || '', r.direction || '', r.country || '', r.from || '', r.to || '', r.dur ?? '' ]))), (e) => {
			console.warn('cortex.flows:', e);
			ui.addNotification(null, E('p', {}, [ _('The flows could not be downloaded.') ]), 'danger');
		});
	}
});

return baseclass.extend({
	Page: Flows
});
