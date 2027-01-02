'use strict';
'require view';
'require cortex.dom as dom';
'require fs';
'require cortex.modal as ui';
'require cortex.data as data';
'require cortex.net as net';
'require cortex.ui as cui';
'require cortex.e as E';

/*
 * Cortex events: the system log (logread) as a dense table with a
 * category, the reporting program, the message, a four-step severity bar
 * and the time. The plain System Log and Kernel Log tabs stay next to it.
 * logread only goes back an hour or so; firmware that keeps the log on the
 * flash (g2425g-logs) has the days before it, over restarts.
 * Licensed to the public under the Apache License 2.0.
 */

const MAX = 500;
const KEPT = '/usr/sbin/g2425g-logs';
const KEPT_KIND = { messages: _('System log'), crash: _('Crash record'), console: _('Kernel log before a restart') };

/* syslog priority -> 1 (info) .. 4 (error and worse) */
const LEVEL = { emerg: 4, alert: 4, crit: 4, err: 4, warn: 3, warning: 3, notice: 2, info: 1, debug: 1 };
const LEVEL_NAME = [ null, _('Info'), _('Notice'), _('Warning'), _('Error') ];

const CATEGORY = {
	kern: _('System'), user: _('Programs'), daemon: _('Services'), auth: _('Security'), authpriv: _('Security'),
	cron: _('Scheduler'), syslog: _('Logging'), mail: _('Services'), news: _('Services'), lpr: _('Services')
};

const WINDOWS = [ [ 1, '1D' ], [ 3, '3D' ], [ 7, '1W' ], [ 14, '2W' ], [ 30, '1M' ] ];

function eventType(program, msg) {
	if (program === 'netifd') {
		if (/link is down/i.test(msg)) return _('Network link down');
		if (/link is up/i.test(msg)) return _('Network link up');
		return _('Network interface');
	}
	if (program === 'hostapd') return _('WiFi access point');
	if (program === 'dnsmasq-dhcp' || program === 'odhcpd') return _('Address assignment');
	if (program === 'dropbear') return _('SSH');
	return program;
}

function parse(text) {
	const out = [];

	String(text || '').split('\n').forEach((l, i) => {
		/* the logread line format: cortex/ui.js parseLog() */
		const m = cui.parseLog(l);

		if (!m)
			return;

		const program = m.tag.replace(/\[\d+\]$/, '');

		out.push({
			id: i,
			t: m.t,
			facility: m.fac,
			cat: CATEGORY[m.fac] || m.fac,
			level: LEVEL[m.prio] || 1,
			prog: program,
			event: eventType(program, m.msg),
			/* the plain System Log (Advanced) keeps the line as it is */
			msg: data.plainText(m.msg)
		});
	});

	return out.reverse();
}

function sevBar(n) {
	return E('span', { 'class': `u-sev s${n}`, 'data-tip': LEVEL_NAME[n], 'role': 'img', 'aria-label': LEVEL_NAME[n] }, [ E('i'), E('i'), E('i'), E('i') ]);
}

function when(d) {
	const now = new Date();
	const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
	const diff = Math.round((day(now) - day(d)) / 86400000);
	const time = data.fmtDateTime(d.getTime() / 1000, { format: Object.assign({ second: '2-digit' }, data.TIMEOFDAY) });

	if (diff == 0) return `${_('Today at')} ${time}`;
	if (diff == 1) return `${_('Yesterday at')} ${time}`;

	return `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${time}`;
}

/* 10.6: the categories (no heading), then Events; severity is the
   four-bar selector above */
const GROUPS = [
	[ 'cat', _('Category'), (r) => r.cat ],
	[ 'event', _('Events'), (r) => r.event ]
];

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
		this.rows = parse(text);
		this.ok = text != null;
		this.kept = 0;	/* days asked for; null: this firmware keeps none */
		this.query = '';
		this.filters = {};
		this.minLevel = 0;
		this.days = 1;
		this.type = 'general';

		this.table = new cui.Table([
			{ key: 'cat', title: _('Category'), cls: 'u-c-cat' },
			{ key: 'event', title: _('Event'), cls: 'u-c-prog' },
			/* LG05: one dense line per event on every width; the list scrolls sideways */
			{ key: 'msg', title: _('Description'), fixed: true, phone: true, action: true, cls: 'u-c-msg' },
			{ key: 'level', title: _('Severity'), phone: true, render: (r) => sevBar(r.level) },
			{ key: 't', title: _('Date / Time'), value: (r) => r.t.getTime(), render: (r) => when(r.t) }
		], { id: 'logs', rowKey: 'id', noun: _('Events'), onclick: (r) => this.detail(r),
			noData: [ _('No events yet'), _('The system log is empty.') ],
			unavailable: () => this.type == 'audit' ? [ _('Audit log unavailable'), _('This router does not keep a separate audit log.') ] :
				this.ok || this.rows.length ? null : [ _('Log unavailable'), _('The system log could not be read.') ] });

		this.groupsBox = E('div');
		this.failure = E('span', { 'role': 'status' });
		this.note = E('span');
		this.sev = E('div', { 'class': 'u-sevsel', 'role': 'group', 'aria-label': _('Minimum severity') }, [ 1, 2, 3, 4 ].map((n) =>
			E('button', { 'type': 'button', 'aria-label': `${LEVEL_NAME[n]}+`, 'data-tip': `${LEVEL_NAME[n]}+`,
				'click': () => { this.minLevel = (this.minLevel == n) ? 0 : n; this.draw(); } }, [ sevBar(n) ])));
		const search = cui.search(_('Search'), (q) => { this.query = q; this.draw(); });
		const ranges = E('div');
		const drawRanges = () => dom.content(ranges, cui.cap(WINDOWS.map(([ id, label ]) => ({ id, label })), this.days, (days) => {
			this.days = days;
			this.draw();
			this.older();
		}, 'u-cap-sm'));
		drawRanges();

		/* 10.6 column order: Search with refresh, the info strip, time
		   window, severity, General | Audit, Similarity Grouping, the
		   category and event groups, then the links. Raw System Log and
		   Kernel Log are advanced links here instead of a tab strip (LG01). */
		this.typeBox = E('div', { 'class': 'u-fradios u-logs-type' });
		const drawType = () => dom.content(this.typeBox, [ [ 'general', _('General'), this.rows.length ], [ 'audit', _('Audit'), 0 ] ].map(([ id, label, n ]) =>
			E('label', { 'class': 'u-fcheck' }, [ E('input', { 'type': 'radio', 'name': 'logs-type', 'checked': this.type == id ? '' : null,
				'change': () => { this.type = id; this.draw(); } }), E('span', {}, [ `${label} (${n})` ]) ])));
		this.drawType = drawType;
		drawType();

		const phonebar = cui.side([
			E('div', { 'class': 'u-logs-search' }, [ search,
				E('button', { 'type': 'button', 'class': 'u-iconbtn', 'aria-label': _('Refresh'), 'data-tip': _('Refresh'), 'click': () => this.refresh() }, [ data.icon('refresh-cw') ]) ]),
			E('div', { 'class': 'u-snote' }, [ data.icon('info'), E('span', {}, [ _('Traffic logs → '),
				E('a', { 'href': L.url('admin/insights') }, [ _('Flows') ]), _(' section.') ]) ]),
			ranges,
			this.sev,
			this.typeBox,
			cui.toggle(_('Similarity Grouping'), false, null, _('Events are listed one by one; the router does not group similar events.')),
			this.groupsBox,
			cui.links([
				[ _('Clear Filters'), () => {
					search.querySelector('input').value = '';
					this.query = '';
					this.filters = {};
					this.minLevel = 0;
					this.days = 1;
					drawRanges();
					this.draw();
				} ],
				[ _('Push Notification Settings'), () => ui.showModal(_('Push Notification Settings'), [
					E('p', {}, [ _('Push notifications are not available on this router.') ]),
					E('div', { 'class': 'button-row' }, [ E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Close') ]) ])
				]) ],
				[ _('Export to SIEM Server'), () => ui.showModal(_('Export to SIEM Server'), [
					E('p', {}, [ _('SIEM export is not available on this router. Download the retained events as CSV instead.') ]),
					E('div', { 'class': 'button-row' }, [
						E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Close') ]),
						E('button', { 'class': 'btn primary', 'click': () => { ui.hideModal(); this.download(); } }, [ _('Download CSV') ])
					])
				]) ],
				[ _('Customize Columns'), () => this.table.customize() ],
				[ _('Saved Logs'), () => this.saved() ],
				[ _('System Log'), () => { location.href = L.url('admin/status/logs/syslog'); } ],
				[ _('Kernel Log'), () => { location.href = L.url('admin/status/logs/dmesg'); } ]
			])
		]);

		this.draw();
		/* new lines as they are logged (cortex-live); the whole log without the stream */
		net.feed('log', (m) => m.text ? this.append(m.text) : this.refresh());
		data.poll(() => net.fed('log') ? Promise.resolve() : this.refresh(), 15);
		this.older();

		return E('div', { 'class': 'u-list u-logs' }, [ phonebar, this.table.node, E('div', { 'class': 'u-tbl-bar' }, [ this.table.foot,
			E('p', { 'class': 'u-tbl-note' }, [ this.failure, ' ', this.note ]) ]) ]);
	},

	detail(event) {
		ui.showModal(event.event, [
			...cui.kv([ [ _('Program'), event.prog ], [ _('Facility'), event.facility ], [ _('Severity'), LEVEL_NAME[event.level] ],
				[ _('Date / Time'), event.t.toLocaleString() ] ]),
			E('pre', {}, [ event.msg ]),
			E('div', { 'class': 'button-row' }, [ E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Close') ]) ])
		]);
	},

	download() {
		const header = [ _('Date / Time'), _('Category'), _('Event'), _('Program'), _('Severity'), _('Description') ];
		const rows = (this.filteredRows || []).map((r) => [ r.t.toISOString(), r.cat, r.event, r.prog, LEVEL_NAME[r.level], r.msg ]);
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
			this.rows = parse(this.text = cui.joinLog(text, this.text));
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
		this.rows = parse(this.text = Date.now() - this.read < 3000 ? cui.joinLog(this.text, text) : this.text + text);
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
					this.rows = parse(this.text = all);
			}
			this.draw();
		}).finally(() => { this.pending = null; });

		return this.pending;
	},

	draw() {
		this.drawType?.();

		const q = this.query;
		const earliest = Date.now() - this.days * 86400000;
		const available = this.type == 'general' ? this.rows : [];
		const searched = available.filter((r) => r.t.getTime() >= earliest && r.level >= this.minLevel &&
			(!q || [ r.msg, r.prog, r.cat, r.event ].some((v) => String(v).toLowerCase().indexOf(q) >= 0)));
		const rows = searched.filter((r) => GROUPS.every(([ id, , fn ]) => !this.filters[id] || this.filters[id].indexOf(fn(r)) >= 0));

		this.sev.querySelectorAll('button').forEach((b, i) => {
			const on = this.minLevel == i + 1;
			b.classList.toggle('on', on);
			b.setAttribute('aria-pressed', String(on));
		});

		dom.content(this.groupsBox, GROUPS.map(([ id, title, fn ]) => {
			const counts = {};

			searched.forEach((r) => { const v = fn(r); if (v != null) counts[v] = (counts[v] || 0) + 1; });

			const keys = Object.keys(counts).sort((a, b) => counts[b] - counts[a]);

			return keys.length ? cui.group(`logs.${id}`, title, keys.slice(0, 15).map((k) => cui.check(k, counts[k], (this.filters[id] || []).indexOf(k) >= 0, (on) => {
				const f = (this.filters[id] || []).filter((x) => x != k);

				if (on) f.push(k);
				if (f.length) this.filters[id] = f; else delete this.filters[id];

				this.draw();
			}))) : '';
		}));

		this.filteredRows = rows;
		this.table.update(rows.slice(0, MAX), (available.length && !rows.length) || q || this.minLevel || Object.keys(this.filters).length);

		const failure = !this.ok && available.length ? _('Refresh failed. Showing the last available events.') : '';
		if (this.failure.textContent != failure)
			this.failure.textContent = failure;

		this.note.textContent = rows.length > MAX ? _('Newest %d of %d shown').format(MAX, rows.length) : '';
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
