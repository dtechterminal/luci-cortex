'use strict';
'require view';
'require poll';
'require dom';
'require fs';
'require cortex.data as data';
'require cortex.ui as cui';

/*
 * Cortex events: the system log (logread) as a dense table with a
 * category, the reporting program, the message, a four-step severity bar
 * and the time. The plain System Log and Kernel Log tabs stay next to it.
 * Licensed to the public under the Apache License 2.0.
 */

const MAX = 500;

/* syslog priority -> 1 (info) .. 4 (error and worse) */
const LEVEL = { emerg: 4, alert: 4, crit: 4, err: 4, warn: 3, warning: 3, notice: 2, info: 1, debug: 1 };
const LEVEL_NAME = [ null, _('Info'), _('Notice'), _('Warning'), _('Error') ];

const CATEGORY = {
	kern: _('System'), user: _('Programs'), daemon: _('Services'), auth: _('Security'), authpriv: _('Security'),
	cron: _('Scheduler'), syslog: _('Logging'), mail: _('Services'), news: _('Services'), lpr: _('Services')
};

const LINE = /^\w{3} (\w{3}) +(\d+) (\d\d:\d\d:\d\d) (\d{4}) (\w+)\.(\w+) ([^:]+?): ?(.*)$/;
const MON = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };

function parse(text) {
	const out = [];

	String(text || '').split('\n').forEach((l, i) => {
		const m = l.match(LINE);

		if (!m)
			return;

		const [ hh, mm, ss ] = m[3].split(':').map(Number);

		out.push({
			id: i,
			t: new Date(+m[4], MON[m[1]] ?? 0, +m[2], hh, mm, ss),
			cat: CATEGORY[m[5]] || m[5],
			level: LEVEL[m[6]] || 1,
			prog: m[7].replace(/\[\d+\]$/, ''),
			msg: m[8]
		});
	});

	return out.reverse();
}

function sevBar(n) {
	return E('span', { 'class': `u-sev s${n}`, 'data-tip': LEVEL_NAME[n] }, [ E('i'), E('i'), E('i'), E('i') ]);
}

function when(d) {
	const now = new Date();
	const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
	const diff = Math.round((day(now) - day(d)) / 86400000);
	const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' });

	if (diff == 0) return `${_('Today at')} ${time}`;
	if (diff == 1) return `${_('Yesterday at')} ${time}`;

	return `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${time}`;
}

const GROUPS = [
	[ 'level', _('Severity'), (r) => LEVEL_NAME[r.level] ],
	[ 'cat', _('Category'), (r) => r.cat ],
	[ 'prog', _('Program'), (r) => r.prog ]
];

return view.extend({
	load() {
		return Promise.all([
			data.useStyles(),
			L.resolveDefault(fs.exec_direct('/sbin/logread'), null)
		]).then((r) => r[1]);
	},

	render(text) {
		this.rows = parse(text);
		this.ok = text != null;
		this.query = '';
		this.filters = {};
		this.minLevel = 0;

		this.table = new cui.Table([
			{ key: 'cat', title: _('Category'), cls: 'u-c-cat' },
			{ key: 'prog', title: _('Event'), cls: 'u-c-prog' },
			{ key: 'msg', title: _('Description'), fixed: true, phone: true, cls: 'u-c-msg',
				render: (r) => E('span', { 'class': 'u-name-t' }, [ E('span', {}, [ r.msg ]), E('span', { 'class': 'u-sub' }, [ `${r.prog} · ${when(r.t)}` ]) ]) },
			{ key: 'level', title: _('Severity'), phone: true, render: (r) => sevBar(r.level) },
			{ key: 't', title: _('Date / Time'), value: (r) => r.t.getTime(), render: (r) => when(r.t) }
		], { id: 'logs', rowKey: 'id', noun: _('Events'),
			empty: () => E('div', { 'class': 'u-note' }, [ E('strong', {}, [ this.ok ? _('No Events') : _('Log unavailable') ]),
				E('span', {}, [ this.ok ? _('Nothing matches the search or filters.') : _('The system log could not be read.') ]) ]) });

		this.groupsBox = E('div');
		this.sev = E('div', { 'class': 'u-sevsel', 'role': 'group', 'aria-label': _('Minimum severity') }, [ 1, 2, 3, 4 ].map((n) =>
			E('button', { 'type': 'button', 'data-tip': `${LEVEL_NAME[n]}+`, 'click': () => { this.minLevel = (this.minLevel == n) ? 0 : n; this.draw(); } }, [ sevBar(n) ])));

		const phonebar = cui.side([
			cui.search(_('Search'), (q) => { this.query = q; this.draw(); }),
			this.sev,
			this.groupsBox,
			cui.links([
				[ _('Clear Filters'), () => { this.filters = {}; this.minLevel = 0; this.draw(); } ],
				[ _('Refresh'), () => this.refresh() ],
				[ _('Customize Columns'), () => this.table.customize() ]
			])
		]);

		this.draw();
		poll.add(() => this.refresh(), 15);

		return E('div', { 'class': 'u-list u-logs' }, [ phonebar, this.table.node, E('div', { 'class': 'u-tbl-bar' }, [ this.table.foot ]) ]);
	},

	refresh() {
		return L.resolveDefault(fs.exec_direct('/sbin/logread'), null).then((text) => {
			if (text != null) {
				this.ok = true;
				this.rows = parse(text);
				this.draw();
			}
		});
	},

	draw() {
		const q = this.query;
		const searched = this.rows.filter((r) => r.level >= this.minLevel &&
			(!q || [ r.msg, r.prog, r.cat ].some((v) => String(v).toLowerCase().indexOf(q) >= 0)));
		const rows = searched.filter((r) => GROUPS.every(([ id, , fn ]) => !this.filters[id] || this.filters[id].indexOf(fn(r)) >= 0));

		this.sev.querySelectorAll('button').forEach((b, i) => b.classList.toggle('on', this.minLevel == i + 1));

		dom.content(this.groupsBox, GROUPS.map(([ id, title, fn ]) => {
			const counts = {};

			searched.forEach((r) => { const v = fn(r); if (v != null) counts[v] = (counts[v] || 0) + 1; });

			let keys = Object.keys(counts).sort((a, b) => counts[b] - counts[a]);

			if (id == 'level')
				keys = LEVEL_NAME.filter((n) => n && counts[n]);

			return keys.length ? cui.group(`logs.${id}`, title, keys.slice(0, 15).map((k) => cui.check(k, counts[k], (this.filters[id] || []).indexOf(k) >= 0, (on) => {
				const f = (this.filters[id] || []).filter((x) => x != k);

				if (on) f.push(k);
				if (f.length) this.filters[id] = f; else delete this.filters[id];

				this.draw();
			}))) : '';
		}));

		this.table.update(rows.slice(0, MAX));

		if (rows.length > MAX)
			this.table.foot.appendChild(E('span', { 'class': 'u-muted' }, [ ` · ${_('newest %d of %d shown').format(MAX, rows.length)}` ]));
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
