'use strict';
'require view';
'require cortex.dom as dom';
'require fs';
'require cortex.modal as ui';
'require cortex.data as data';
'require cortex.net as net';
'require cortex.ui as cui';
'require cortex.logevents as ev';
'require cortex.filterbox as fb';
'require cortex.e as E';

/*
 * Cortex logs: the system log (logread) as a dense table: a category, what
 * happened and to whom in words (cortex/logevents.js), a four-step severity
 * bar and the time. Lines without words are under Technical; the plain System
 * Log and Kernel Log are linked. logread only goes back an hour or so;
 * firmware that keeps the log on the flash (g2425g-logs) has the days before
 * it, over restarts.
 * Licensed to the public under the Apache License 2.0.
 */

const MAX = 500;
const KEPT = '/usr/sbin/g2425g-logs';
const KEPT_KIND = { messages: _('System log'), crash: _('Crash record'), console: _('Kernel log before a restart') };

const LEVEL_NAME = ev.LEVEL_NAME;
const WINDOWS = [ [ 1, '1D' ], [ 3, '3D' ], [ 7, '1W' ], [ 14, '2W' ], [ 30, '1M' ] ];

/* the log as rows, the newest first; snap: the names in them */
function parse(text, snap) {
	const out = [];

	String(text || '').split('\n').forEach((l, i) => {
		/* the logread line format: cortex/ui.js parseLog() */
		const m = cui.parseLog(l);

		if (m)
			out.push(Object.assign(ev.of(m, snap), { id: i, t: m.t, prog: m.tag.replace(/\[\d+\]$/, ''), facility: m.fac, raw: m.msg }));
	});

	return out.reverse();
}

/* the same thing again and again as one row, with how often */
function alike(rows) {
	const by = new Map();

	rows.forEach((r) => {
		const k = [ r.cat, r.event, r.text ].join('\n'), had = by.get(k);

		if (had) had.n++;
		else by.set(k, { ...r, n: 1 });
	});

	return [ ...by.values() ];
}

function sevBar(n) {
	return E('span', { 'class': `u-sev s${n}`, 'data-tip': LEVEL_NAME[n], 'role': 'img', 'aria-label': LEVEL_NAME[n] }, [ E('i'), E('i'), E('i'), E('i') ]);
}

function when(d) {
	const now = new Date();
	const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
	const diff = Math.round((day(now) - day(d)) / 1000 / data.SPAN['1d']);
	const time = data.fmtDateTime(d.getTime() / 1000, { format: Object.assign({ second: '2-digit' }, data.TIMEOFDAY) });

	if (diff == 0) return `${_('Today at')} ${time}`;
	if (diff == 1) return `${_('Yesterday at')} ${time}`;

	return `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${time}`;
}

return view.extend({
	load() {
		return Promise.all([
			data.useStyles(),
			L.resolveDefault(fs.exec_direct('/sbin/logread'), null),
			/* the WiFi and network names, for the lines that name a device */
			data.learnNames()
		]).then((r) => r[1]);
	},

	render(text) {
		this.text = text || '';
		this.rows = parse(text, this.snap);
		this.ok = text != null;
		this.kept = 0;	/* days asked for; null: this firmware keeps none */
		this.query = '';
		this.picked = { cat: [], event: [], client: [] };
		this.minLevel = 0;
		this.days = 1;
		this.type = 'general';
		this.group = false;

		this.table = new cui.Table([
			{ key: 'cat', w: 150, title: _('Category'), cls: 'u-c-cat' },
			{ key: 'event', w: 220, title: _('Event'), cls: 'u-c-prog' },
			/* one dense line per event on every width; the list scrolls sideways */
			{ key: 'text', w: 620, title: _('Description'), fixed: true, phone: true, action: true, cls: 'u-c-msg', render: (r) => r.n > 1 ? _('%s (%d times)').format(r.text, r.n) : r.text },
			{ key: 'level', w: 90, title: _('Severity'), phone: true, render: (r) => sevBar(r.level) },
			{ key: 't', w: 190, title: _('Date / Time'), value: (r) => r.t.getTime(), render: (r) => when(r.t) }
		], { id: 'logs', rowKey: 'id', noun: _('Events'), pageSize: 100, onclick: (r) => this.detail(r),
			noData: [ _('No events yet'), _('Nothing happened in this time, or the log started again after a restart.') ],
			unavailable: () => this.ok || this.rows.length ? null : [ _('Log unavailable'), _('The system log could not be read.') ] });

		this.failure = E('span', { 'role': 'status' });
		this.note = E('span');
		this.sev = E('div', { 'class': 'u-sevsel', 'role': 'group', 'aria-label': _('Minimum severity') }, [ 1, 2, 3, 4 ].map((n) =>
			E('button', { 'type': 'button', 'aria-label': `${LEVEL_NAME[n]}+`, 'data-tip': `${LEVEL_NAME[n]}+`,
				'click': () => { this.minLevel = (this.minLevel == n) ? 0 : n; this.draw(); } }, [ sevBar(n) ])));
		this.search = cui.search(_('Search'), (q) => { this.query = q; this.draw(); });
		this.ranges = E('div', { 'class': 'u-ins-ranges' });
		this.typeBox = E('div', { 'class': 'u-logs-type' });
		this.catBox = E('div', { 'class': 'u-logs-cats' });
		this.boxes = {};
		this.groupsBox = E('div');
		this.linkBox = E('div', { 'class': 'u-contents' });
		this.drawRanges();

		const side = cui.side([
			E('div', { 'class': 'u-logs-search' }, [ this.search,
				E('button', { 'type': 'button', 'class': 'u-iconbtn', 'aria-label': _('Refresh'), 'data-tip': _('Refresh'), 'click': () => this.refresh() }, [ data.icon('refresh-cw') ]) ]),
			this.ranges, this.sev, this.typeBox,
			cui.toggle(_('Similarity Grouping'), false, (on) => { this.group = on; this.draw(); }),
			this.catBox, this.groupsBox, this.linkBox
		]);

		this.draw();
		/* new lines as they are logged (cortex-live); the whole log without the stream */
		net.feed('log', (m) => m.text ? this.append(m.text) : this.refresh());
		data.poll(() => net.fed('log') ? Promise.resolve() : this.refresh(), 15);
		this.older();
		/* who the addresses are, behind the first picture */
		data.load(false, { bandwidth: false }).then((s) => {
			this.snap = s;
			this.rows = parse(this.text, s);
			this.draw();
		});

		return E('div', { 'class': 'u-list u-logs' }, [ side, this.table.node, E('div', { 'class': 'u-tbl-bar' }, [ this.table.foot,
			E('p', { 'class': 'u-tbl-note' }, [ this.failure, ' ', this.note ]) ]) ]);
	},

	drawRanges() {
		dom.content(this.ranges, cui.cap(WINDOWS.map(([ id, label ]) => ({ id, label })), this.days, (days) => {
			this.days = days;
			this.draw();
			this.older();
		}, 'u-cap-sm'));
	},

	detail(event) {
		ui.showModal(event.event, [
			...cui.kv([ [ _('Program'), event.prog ], [ _('Facility'), event.facility ], [ _('Severity'), LEVEL_NAME[event.level] ],
				[ _('Date / Time'), event.t.toLocaleString() ] ]),
			E('p', {}, [ event.text ]),
			E('pre', {}, [ data.plainText(event.raw) ]),
			E('div', { 'class': 'button-row' }, [ E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Close') ]) ])
		]);
	},

	download() {
		const header = [ _('Date / Time'), _('Category'), _('Event'), _('Program'), _('Severity'), _('Description') ];
		const rows = (this.filteredRows || []).map((r) => [ r.t.toISOString(), r.cat, r.event, r.prog, LEVEL_NAME[r.level], r.text ]);
		cui.downloadCSV('cortex-events.csv', [ header, ...rows ]);
	},

	/* the days before what logread has, behind the first picture */
	older() {
		const days = this.days;

		if (this.kept == null || days <= this.kept)
			return;

		L.resolveDefault(fs.exec_direct(KEPT, [ 'read', String(days) ]), null).then((text) => {
			if (!text) {
				this.kept = this.kept || null;
				return;
			}
			if (days <= this.kept)
				return;
			this.kept = days;
			this.rows = parse(this.text = cui.joinLog(text, this.text), this.snap);
			this.draw();
		});
	},

	/* the files on the flash: packed logs, and what the kernel said before a crash */
	saved() {
		const body = E('div', {}, [ E('p', { 'class': 'u-muted' }, [ _('Loading…') ]) ]);

		ui.showModal(_('Saved Logs'), [ body, E('div', { 'class': 'button-row' }, [ E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Close') ]) ]) ]);

		return L.resolveDefault(fs.exec_direct(KEPT, [ 'list' ]), '').then((text) => {
			const files = String(text || '').trim().split('\n').map((l) => l.split('\t')).filter((f) => f.length == 4).sort((a, b) => b[3] - a[3]);

			dom.content(body, files.length ? [
				E('p', { 'class': 'u-muted' }, [ _('These stay on the router over a restart or a power cut. A factory reset deletes them.') ]),
				E('div', { 'style': 'max-height:50vh;overflow:auto' }, cui.kv(files.map(([ kind, name, bytes, t ]) => [
					`${KEPT_KIND[kind] || kind}, ${when(new Date(t * 1000))}`,
					E('button', { 'type': 'button', 'class': 'u-link', 'click': (ev) => {
						ev.target.disabled = true;
						return fs.exec_direct(KEPT, [ 'show', name ], 'blob')
							.then((blob) => cui.download(`${name.replace(/\.gz$/, '')}.txt`, blob))
							.catch((e) => ui.addNotification(null, E('p', {}, [ e.message ])))
							.finally(() => { ev.target.disabled = false; });
					} }, [ `${_('Download')} (${'%1024.1mB'.format(+bytes)})` ])
				])))
			] : cui.note(_('This router has no saved logs.')));
		});
	},

	append(text) {
		if (this.pending)
			return this.pending.then(() => this.append(text));
		this.ok = true;
		/* the log just read may have these lines already */
		this.rows = parse(this.text = Date.now() - this.read < 3000 ? cui.joinLog(this.text, text) : this.text + text, this.snap);
		this.draw();
	},

	refresh() {
		if (this.pending)
			return this.pending;

		this.pending = L.resolveDefault(fs.exec_direct('/sbin/logread'), null).then((text) => {
			this.ok = text != null;
			this.read = Date.now();
			if (this.ok) {
				const all = this.kept ? cui.joinLog(this.text, text) : text;

				if (all != this.text)
					this.rows = parse(this.text = all, this.snap);
			}
			this.draw();
		}).finally(() => { this.pending = null; });

		return this.pending;
	},

	pick(id, values, on) {
		this.picked[id] = on ? [ ...new Set([ ...this.picked[id], ...values ]) ] : this.picked[id].filter((v) => !values.includes(v));
		this.draw();
	},

	clear() {
		this.search.querySelector('input').value = '';
		this.query = '';
		this.picked = { cat: [], event: [], client: [] };
		this.minLevel = 0;
		this.days = 1;
		this.drawRanges();
		this.draw();
	},

	/* a filter with a box around it, only when it has something to choose */
	box(id, title, values, counts, show = {}) {
		if (!values.length)
			return '';

		const b = this.boxes[id] ??= {};

		b.options = values.map((v) => ({ value: v, label: show.label?.(v) ?? v, n: counts.get(v) || 0, node: show.node && (() => show.node(v)) }));
		b.list ??= new fb.FilterBox({ title, options: () => b.options, values: () => this.picked[id], pick: (v, on) => this.pick(id, v, on) });
		b.list.draw();

		return cui.group(`logs.${id}`, title, [ b.list.node ]);
	},

	draw() {
		const q = this.query, earliest = Date.now() - this.days * data.SPAN['1d'] * 1000, on = this.picked;
		const inTime = this.rows.filter((r) => r.t.getTime() >= earliest), general = inTime.filter((r) => r.said);
		const searched = (this.type == 'general' ? general : inTime.filter((r) => !r.said)).filter((r) => r.level >= this.minLevel &&
			(!q || [ r.text, r.raw, r.prog, r.cat, r.event ].some((v) => String(v).toLowerCase().includes(q))));
		const pass = (r, but) => [ [ 'cat', r.cat ], [ 'event', r.event ], [ 'client', r.mac ] ].every(([ id, v ]) => id == but || !on[id].length || on[id].includes(v));
		const found = searched.filter((r) => pass(r)), rows = this.group ? alike(found) : found;
		/* each filter counts what the others leave */
		const count = (id, of) => searched.reduce((m, r) => { const v = of(r); return v && pass(r, id) ? m.set(v, (m.get(v) || 0) + 1) : m; }, new Map());
		const cats = count('cat', (r) => r.cat), events = count('event', (r) => r.event), who = count('client', (r) => r.mac);
		const client = (mac) => this.snap?.clients.find((c) => c.mac == mac), label = (mac) => client(mac)?.display ?? mac.toLowerCase();
		const keys = (m, id, name = String) => [ ...new Set([ ...m.keys(), ...on[id] ]) ].sort((a, b) => name(a).localeCompare(name(b)));

		dom.content(this.typeBox, [ [ 'general', _('General'), general.length ], [ 'technical', _('Technical'), inTime.length - general.length ] ].map(([ id, label, n ]) =>
			E('label', { 'class': 'u-check' }, [ E('input', { 'type': 'radio', 'name': 'logs-type', 'checked': this.type == id ? '' : null,
				'change': () => { this.type = id; this.draw(); } }), E('span', {}, [ label ]), E('span', { 'class': 'u-cnt' }, [ `(${n})` ]) ])));
		this.sev.querySelectorAll('button').forEach((b, i) => {
			b.classList.toggle('on', this.minLevel == i + 1);
			b.setAttribute('aria-pressed', String(this.minLevel == i + 1));
		});
		dom.content(this.catBox, Object.values(ev.CAT).map((c) => cui.check(c, cats.get(c) || 0, on.cat.includes(c), (v) => this.pick('cat', [ c ], v))));
		dom.content(this.groupsBox, [ this.box('event', _('Events'), keys(events, 'event'), events),
			this.box('client', _('Filter by Client Devices'), keys(who, 'client', label), who, { label, node: (mac) => E('span', { 'class': 'u-fl-side' }, [ cui.client(client(mac) ?? { kind: 'generic' }, 20), E('span', { 'title': label(mac) }, [ label(mac) ]) ]) }) ]);
		dom.content(this.linkBox, cui.links([
			[ _('Clear Filters'), () => this.clear(), !q && !this.minLevel && this.days == 1 && !Object.values(on).some((l) => l.length) ],
			[ _('Customize Columns'), () => this.table.customize() ],
			[ _('Traffic Logs'), () => { cui.store('cortex.ins.view', 'flows'); location.href = L.url('admin/insights'); } ],
			[ _('Download CSV'), () => this.download() ],
			[ _('Saved Logs'), () => this.saved() ],
			[ _('System Log'), () => { location.href = L.url('admin/status/logs/syslog'); } ],
			[ _('Kernel Log'), () => { location.href = L.url('admin/status/logs/dmesg'); } ],
			[ _('Send to a Log Server'), () => { location.href = L.url('admin/system/system'); } ]
		]));

		this.filteredRows = rows;
		this.table.update(rows.slice(0, MAX), q || this.minLevel || Object.values(on).some((l) => l.length));

		const failure = !this.ok && this.rows.length ? _('Refresh failed. Showing the last available events.') : '';
		if (this.failure.textContent != failure)
			this.failure.textContent = failure;

		this.note.textContent = rows.length > MAX ? _('Newest %d of %d shown').format(MAX, rows.length) : '';
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
