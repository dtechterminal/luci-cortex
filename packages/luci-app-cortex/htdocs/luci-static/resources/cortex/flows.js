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
 * Licensed to the public under the Apache License 2.0.
 */

/* what query, live and counts take alike */
const FILTERS = [ 'status', 'search', 'addrs', 'since', 'direction', 'proto', 'ports', 'country', 'src', 'dst', 'policy', 'hosts' ];
const declare = (method, params) => rpc.declare({ object: 'cortex.flows', method, params, expect: { '': {} }, reject: true });
const CALL = {
	history: declare('query', FILTERS.concat('offset', 'limit')),
	live: declare('live', FILTERS.concat('offset', 'limit')),
	counts: declare('counts', FILTERS.concat('limit', 'live')),
	status: declare('status'),
	setMode: declare('set_mode', [ 'mode' ])
};
const ask = (method, f, ...more) => CALL[method](...FILTERS.map((k) => f[k]), ...more);

/* rows per request: what fills a tall screen twice; all the recorder gives at once */
const PAGE = { history: 100, live: 500 };
const EXPORT = 200, EXPORT_MAX = 100000;
const VALUES = 250;		/* values per list in counts */
const INTERVALS = [ 10, 30, 45, 60 ];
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
	update(rows, filtered = this.filtered) {
		const cols = this.cols.filter((c) => this.visible(c));
		const focus = document.activeElement?.closest?.('.u-fl-t tr')?.dataset.key;

		this.rows = rows;
		this.filtered = !!filtered;
		/* the width of what follows Service: it goes behind an open panel */
		const at = cols.findIndex((c) => c.key == 'service');
		const sum = (list) => list.reduce((n, c) => n + c.w, 0);
		this.node.style.setProperty('--fl-rest', `${sum(cols.slice(at + 1))}px`);
		this.node.style.setProperty('--fl-min', `${sum(cols)}px`);

		dom.content(this.content, E('table', { 'class': 'u-tbl u-fl-t' }, [
			E('thead', {}, [ E('tr', {}, cols.map((c) => E('th', { 'scope': 'col', 'class': `u-fl-c-${c.key}${c.phone ? ' u-ph' : ''}` }, [
				E('span', { 'class': 'u-fl-h' }, [ E('span', {}, [ c.title ]), c.menu ? E('button', {
					'type': 'button', 'class': `u-fl-f${this.opts.active(c.menu) ? ' active' : ''}`, 'data-filter': c.menu,
					'aria-label': _('Filter by %s').format(c.title), 'aria-haspopup': 'true', 'aria-pressed': String(!!this.opts.active(c.menu)),
					'click': (ev) => this.opts.menu(c, ev.currentTarget)
				}, [ data.icon('list-filter') ]) : '' ]) ]))) ]),
			E('tbody', {}, rows.map((r) => E('tr', { 'class': `u-click${r.id == this.selected ? ' sel' : ''}`, 'data-key': r.id, 'tabindex': '0',
				'click': () => this.opts.onclick(r),
				'keydown': (ev) => { if (ev.key == 'Enter') this.opts.onclick(r); }
			}, cols.map((c) => {
				const v = c.render ? c.render(r) : r[c.key];

				return E('td', { 'class': `u-fl-c-${c.key}${c.phone ? ' u-ph' : ''}` }, [ v == null || v === '' ? '-' : v ]);
			}))))
		]));
		cols.forEach((c, i) => { if (c.key != 'dst_name') this.content.querySelectorAll('th')[i].style.width = `${c.w}px`; });
		if (focus)
			this.content.querySelector(`tr[data-key="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });

		if (!rows.length)
			this.showEmpty();
		else if (this.status.hasChildNodes()) {
			delete this.status.dataset.emptyKind;
			dom.content(this.status, '');
		}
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
		this.setClients(snap);

		/* collapsed until somebody opens them */
		[ 'status', 'source', 'destination', 'service', 'direction', 'country', 'policy', 'recording' ].forEach((id) => {
			if (cui.store(`cortex.grp.fl.${id}`) == null) cui.store(`cortex.grp.fl.${id}`, true);
		});

		this.panel = new cui.Panel({ onclose: () => { this.open = null; this.table.select(null); } });
		this.table = new FlowTable(this.columns(), {
			id: 'flows', onclick: (r) => this.show(r),
			active: (id) => this.values(id).length, menu: (c, button) => this.openMenu(c, button),
			noData: [], unavailable: () => this.failed ? [ _('Flows unavailable'), _('The router did not answer. Reload this page to try again.') ] : null
		});
		this.more = E('div', { 'class': 'u-fl-more', 'role': 'status' });
		this.end = E('div', { 'class': 'u-fl-end' }, [ this.more ]);
		this.bar = E('div', { 'class': 'u-fl-bar' });
		this.node = E('div', { 'class': 'u-fl' }, [ this.bar, this.table.node, this.end ]);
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
		if (!this.flying) this.refresh();
	},

	hide() {
		this.on = false;
		this.node.hidden = true;
		window.clearTimeout(this.timer);
		this.closeMenu();
		this.sheet(false);
		this.panel.close();
		document.body.classList.remove('u-flows');
	},

	/* the filters over the page, on a phone */
	sheet(open) {
		document.body.classList.toggle('u-fl-open', open);
		this.bar.querySelector('.u-fl-filters')?.setAttribute('aria-expanded', String(open));
	},

	/* the next refresh, counted from the last one; only while Live is on show */
	arm() {
		window.clearTimeout(this.timer);
		if (this.on && this.mode == 'live')
			this.timer = window.setTimeout(() => {
				/* the answer on its way, or the tab when it shows again, goes on */
				if (!this.flying && document.visibilityState != 'hidden') this.refresh();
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
	 */
	refresh() {
		const req = ++this.req, mode = this.mode, f = this.args(), size = PAGE[mode], live = mode == 'live';
		const mine = () => req == this.req;
		const rows = (i) => ask(mode, f, i * size, size);

		this.asked = Date.now();
		/* as many rows as are on the page already */
		const list = Promise.all(Array.from({ length: live ? this.pages : 1 }, (x, i) => rows(i)));
		if (!live) this.pages = 1;

		const p = this.flying = Promise.allSettled([ list, CALL.status(), ask('counts', f, VALUES, live) ]).then(([ r, status, counts ]) => {
			if (!mine()) return;
			this.flying = null;
			[ r, status, counts ].forEach((x) => { if (x.reason) console.warn('cortex.flows:', x.reason); });
			this.status = status.value || false;
			this.counts = counts.value || null;
			this.failed = !r.value;
			this.rows = [];
			this.total = 0;
			(r.value || []).forEach((page) => this.take(page));
			this.seen = now();
			this.drawFilters();
			this.draw();
			this.follow();
			this.moved = false;
			this.arm();
		});
		this.draw();

		return p;
	},

	next() {
		if (!this.on || this.flying || !this.hasMore) return;

		const req = this.req, size = PAGE[this.mode];
		const p = this.flying = ask(this.mode, this.args(), this.pages * size, size).then((page) => {
			if (req != this.req) return;
			this.pages++;
			this.take(page);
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
	   have pushed onto the next page comes twice */
	take(page) {
		const have = new Set(this.rows.map((r) => r.id));

		this.rows = this.rows.concat((page.flows || []).map((e) => this.row(e)).filter((r) => !have.has(r.id)));
		/* the kernel's list has no order: the newest first, then by what does not change */
		if (this.mode == 'live')
			this.rows.sort((a, b) => (b.start || 0) - (a.start || 0) || (a.id < b.id ? -1 : 1));
		this.total = page.total || 0;
		this.hasMore = !!page.has_more;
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
		const src = side('src'), dst = side('dst'), live = this.mode == 'live';
		const label = (s) => s.name || (s.host ? `${s.host} (${s.addr})` : s.addr);

		return {
			/* a connection keeps its two ends; a recorded one is told from an earlier one by its start */
			id: [ e.proto, e.src, e.sport, e.dst, e.dport ].concat(live ? [] : [ e.start, e.result ]).join(' '),
			e, src, dst, src_name: label(src), dst_name: label(dst),
			status: live ? _('Active') : e.result == 'blocked' ? _('Blocked') : _('Allowed'), blocked: e.result == 'blocked',
			service: service(e.dport, e.proto), rule: e.rule, direction: DIRECTION[e.dir], dir: e.dir,
			start: e.start, dur: e.dur ?? (live && e.start ? Math.max(0, now() - e.start) : null),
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

		return l.map((o) => cui.check(id == 'country' ? country(o.value) : E('span', { 'title': o.label }, [ o.label ]), o.n, on.includes(o.value), (v) => this.pick(id, o.value, v, one)))
			.concat(all.length > l.length ? E('div', { 'class': 'u-fl-note' }, [ _('%d more: use the search').format(all.length - l.length) ]) :
				!l.length ? E('div', { 'class': 'u-fl-note' }, [ _('None in this view') ]) : []);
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
					'click': () => this.refresh() }, [ data.icon('refresh-cw') ]) ]),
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
			live ? E('div', { 'class': 'u-fl-cap', 'id': 'u-fl-int' }, [ _('Refresh Interval') ]) : '',
			live ? cui.cap(INTERVALS.map((s) => ({ id: s, label: `${s}s` })), this.interval, (s) => {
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
				}).then(() => this.refresh());
			} }), E('span', {}, [ MODE[m] ]) ])).concat(E('div', { 'class': 'u-fl-note' }, [
				_('Kept in the router\'s memory only, until it restarts or the space is used up. Name lookups (DNS), address requests (DHCP) and traffic between devices on the same network are not recorded.') ]));
	},

	/* -- map -------------------------------------------------------------- */

	drawMap() {
		const credit = E('a', { 'class': 'u-fl-credit', 'href': 'https://db-ip.com', 'target': '_blank', 'rel': 'noopener noreferrer' }, [ _('IP Geolocation by DB-IP') ]);

		if (!this.map || !this.world) {
			dom.content(this.mapBox, [ this.map && this.world === false ? E('div', { 'class': 'u-fl-note' }, [ _('The map could not be loaded.') ]) : '', credit ]);
			return;
		}

		const counts = this.counts?.country || {}, on = this.values('country');
		const max = Math.max(1, ...Object.keys(counts).filter((k) => k != 'unknown' && k != '_rest').map((k) => counts[k]));
		const shape = (cc, tag, attrs) => {
			const n = counts[cc] || 0, sel = on.includes(cc);
			const el = data.svgEl(tag, Object.assign(attrs, { 'data-cc': cc, 'class': (n ? 'has' : '') + (sel ? ' sel' : ''),
				'style': n && !sel ? `fill-opacity:${(0.12 + 0.88 * Math.pow(n / max, 0.7)).toFixed(2)}` : '' }));
			const tip = data.svgEl('title');

			tip.textContent = `${countryName(cc)}: ${n}`;
			el.appendChild(tip);
			return el;
		};
		const [ w, h ] = this.world.size;
		const svg = data.svgEl('svg', { 'viewBox': `0 0 ${w} ${h}`, 'role': 'img', 'aria-label': _('Flows on Map') });

		Object.keys(this.world.land).forEach((cc) => svg.appendChild(shape(cc, 'path', { 'd': this.world.land[cc] })));
		/* too small for the map: a dot where flows go there */
		Object.keys(this.world.dot).forEach((cc) => {
			const [ cx, cy ] = this.world.dot[cc];
			if (counts[cc] || on.includes(cc)) svg.appendChild(shape(cc, 'circle', { cx, cy, 'r': 5 }));
		});
		svg.addEventListener('click', (ev) => {
			const cc = ev.target.closest('[data-cc]')?.dataset.cc;
			if (cc) this.pick('country', cc, !this.values('country').includes(cc));
		});
		dom.content(this.mapBox, [ svg, credit ]);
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

		this.table.cols = this.columns();
		this.table.opts.noData = !this.seen ? [ _('Loading…') ] :
			st && st.mode == 'off' ? [ _('Recording Off'), _('Turn it on under Recording, the last entry of the filter column.') ] :
			st && !st.running ? [ _('Flow Recorder Not Running'), _('Restart the router, or switch the recording off and on again.') ] :
			live ? [ _('No Active Flows'), _('No connections are open right now.') ] :
			[ _('No Flows'), st && st.mode == 'blocked' ? _('Nothing has been blocked yet. Only blocked connections are recorded.') : _('No connections have been recorded yet.') ];
		this.table.update(this.rows, this.seen && this.filtered() && !(st && (st.mode == 'off' || !st.running)));
		this.more.textContent = !this.rows.length ? '' : this.hasMore ? _('%d of %d').format(this.rows.length, this.total) :
			live ? _('%d connections').format(this.rows.length) : _('%d flows').format(this.rows.length);
		/* a short first page: the end is on show still */
		if (this.hasMore && this.end.getBoundingClientRect().top < innerHeight + 600)
			window.setTimeout(() => this.next(), 0);
	},

	/* -- one flow --------------------------------------------------------- */

	show(r) {
		this.open = { id: r.id, r, seen: this.seen };
		this.table.select(r.id);
		this.panel.open(this.title(), [ { id: 'flow', render: () => this.detail() } ]);
	},

	title() { return this.open.r.start ? stamp(this.open.r.start) : _('Seen %s').format(clock(this.open.seen)); },

	/* after a refresh: the panel stays with its connection, wherever its row
	   is now, and says so when it is over */
	follow() {
		const o = this.open;
		if (!o) return;

		const r = this.rows.find((x) => x.id == o.id), body = this.panel.body, at = body.scrollTop;

		if (r) Object.assign(o, { r, seen: this.seen, gone: false });
		else if (this.moved) return this.panel.close();
		else if (this.mode == 'live' && !this.failed && !this.hasMore) o.gone = true;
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
