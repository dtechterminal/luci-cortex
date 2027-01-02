'use strict';
'require baseclass';
'require cortex.dom as dom';
'require rpc';
'require cortex.data as data';
'require cortex.net as net';
'require cortex.e as E';

/*
 * Internet speed test (package cortex-speedtest, rpcd object
 * cortex.speedtest), as UniFi has it in the throughput section:
 *
 * - widget(): for the dashboard console. An "ISP Speed Test" button puts
 *   the throughput row into test mode: live ↓/↑ Mbps in the row, the live
 *   line in the dashboard's sparkline (onLive) and the provider under it
 *   (info), then the result; after 15 s
 *   it returns to live throughput. When the last test ran and what it
 *   measured is the button's tooltip and description (10.6 shows no
 *   result line in the console; the history is on Settings › Internet).
 * - settings(): Settings › Internet: schedule (staged in uci, applied with
 *   Save & Apply) and the history.
 *
 * The test runs on the router: it measures the router's own path to the
 * internet (egress interface and gateway are shown with each result).
 * Licensed to the public under the Apache License 2.0.
 */

const callStart = rpc.declare({ object: 'cortex.speedtest', method: 'start', params: [ 'server' ], expect: { '': {} } });
const callStatus = rpc.declare({ object: 'cortex.speedtest', method: 'status', expect: { '': {} } });
const callCancel = rpc.declare({ object: 'cortex.speedtest', method: 'cancel', expect: { '': {} } });
const callHistory = rpc.declare({ object: 'cortex.speedtest', method: 'history', params: [ 'limit' ], expect: { 'results': [] } });
const callGetSchedule = rpc.declare({ object: 'cortex.speedtest', method: 'get_schedule', expect: { '': {} } });
const callServers = rpc.declare({ object: 'cortex.speedtest', method: 'get_servers', expect: { '': {} } });
const callSetServer = rpc.declare({ object: 'cortex.speedtest', method: 'set_server', params: [ 'server' ], expect: { '': {} } });
const callSetSchedule = rpc.declare({ object: 'cortex.speedtest', method: 'set_schedule',
	params: [ 'enabled', 'interval', 'hours', 'time', 'weekday' ], expect: { '': {} } });

const POLL_MS = 400;
const PHASE = {
	start: _('Starting'),
	select: _('Finding servers'),
	latency: _('Measuring latency'),
	download: _('Download'),
	upload: _('Upload')
};

/* which data path moved the bytes: in-kernel module or the userspace loop */
const ENGINE = { kernel: _('kernel'), userspace: _('userspace'), mixed: _('mixed') };
const engine = (e) => e ? (ENGINE[e] || e) : null;

const mbps = (v) => v == null ? '-' : data.fmtMbit(v);
const short = (v) => v == null ? '-' : String(v >= 100 ? Math.round(v) : (+v).toFixed(1));
const ago = (t) => data.ago(t);
const when = (t) => data.fmtDateTime(t);

/* The schedule's choices and defaults are the router's (cortex-speedtest
 * speedtest.uc, sent in get_schedule: choices); these are only for a
 * router that does not send them yet, and the cortex-speedtest tests
 * check they are the same. */
const FALLBACK = { intervals: [ 'daily', 'weekly', 'hours' ], hours: [ 1, 2, 3, 4, 6, 8, 12 ],
	defaults: { enabled: false, interval: 'daily', hours: 6, time: '03:00', weekday: 0 } };
/* set_server: several servers (speedtest.uc SERVER_MULTI, test-checked) */
const MULTI = 'multi';
const REPEAT = { daily: _('Every day'), weekly: _('Every week'), hours: _('Every few hours') };

function server(s) {
	if (!s) return null;

	return [ s.sponsor, s.name ].filter(Boolean).join(' · ') || s.id;
}

/* the servers a test used: a result from before tests used several has only `server` */
const used = (r) => r?.servers?.length ? r.servers : r?.server ? [ r.server ] : [];

/* "4 servers", or the one server's name */
function serversText(r) {
	const l = used(r);

	return l.length > 1 ? _('%d servers').format(l.length) : server(l[0]);
}

/* one server's share of the result: "Example Networks · Frankfurt: ↓ 94.1 ↑ 90.3 Mbps" */
function serverLine(s) {
	const v = [ s.down != null ? `↓ ${short(s.down)}` : '', s.up != null ? `↑ ${short(s.up)}` : '' ].filter(Boolean).join(' ');

	return `${server(s)}${v ? `: ${v} Mbps` : ''}${s.stalled ? ` (${_('stopped answering')})` : ''}`;
}

/* the history's cell: the number opens the list */
function serversCell(r) {
	const l = used(r);

	return l.length > 1 ? E('details', { 'class': 'u-st-srv' }, [ E('summary', {}, [ serversText(r) ]),
		E('ul', {}, l.map((s) => E('li', {}, [ serverLine(s) ]))) ]) : server(l[0]);
}

/* "Internet over LAN 1 via 192.0.2.1" */
function path(r) {
	return r?.iface ? (r.gateway ? _('%s via %s').format(data.wayName(r.iface), r.gateway) : data.wayName(r.iface)) : null;
}

const Widget = baseclass.extend({
	/* o: { onMode(testing) } */
	__init__(o) {
		this.o = o || {};
		this.testing = false;
		this.st = null;
		this.last = null;
		this.timer = null;
		this.back = null;
		this.spoken = 0;

		this.values = E('span', { 'class': 'u-st-val' });
		this.sr = E('span', { 'class': 'u-cx-sr', 'aria-live': 'polite', 'aria-atomic': 'true' });
		/* under the dashboard's sparkline while testing: the provider, or the outcome */
		this.info = E('div', { 'class': 'u-st-line', 'aria-live': 'off' });
		this.lastLine = E('span', { 'class': 'u-cx-sr', 'id': 'u-st-last' });
		this.button = E('button', { 'type': 'button', 'class': 'btn u-st-btn', 'aria-describedby': 'u-st-last', 'click': () => this.press() });
		this.node = E('div', { 'class': 'u-st', 'hidden': '' }, [ this.sr, this.button, this.lastLine ]);
	},

	/* resolves once the object answered; the widget stays hidden without it */
	load() {
		return Promise.all([ callStatus().catch(() => null), callHistory(1).catch(() => null) ]).then(([ st, h ]) => {
			if (!st) return false;

			this.node.hidden = false;
			this.last = (h || [])[0] || null;
			this.st = st;

			if (st.state == 'running')
				this.enter(true);
			else
				this.draw();
			/* a test that somebody else or the schedule started */
			if (!this.news) {
				this.news = true;
				net.onNews('speed', () => this.testing ? null : this.load());
			}

			return true;
		});
	},

	press() {
		if (this.st?.state == 'running')
			return callCancel().then(() => this.poll());

		if (this.testing && this.st?.state != 'running' && this.st?.state != 'start')
			return this.leave();

		this.st = { state: 'start', phase: 'start', live: {} };
		this.enter(false);

		return callStart().then((r) => {
			if (!r?.ok && r?.error != 'running')
				this.st = { state: 'failed', error: r?.error || _('Could not start the test.') };

			this.poll();
		}, (e) => {
			this.st = { state: 'failed', error: e.message };
			this.draw();
		});
	},

	enter(poll) {
		window.clearTimeout(this.back);
		/* the live speed, from the router's stream; asked for without it */
		net.feed('speedtest', () => this.testing && !this.asking ? this.poll() : null);
		this.testing = true;
		this.o.onMode?.(true);
		this.draw();

		if (poll) this.poll();
	},

	leave() {
		window.clearTimeout(this.back);
		window.clearTimeout(this.timer);
		this.testing = false;
		net.feed('speedtest', null);
		this.o.onMode?.(false);
		this.draw();
	},

	poll() {
		window.clearTimeout(this.timer);
		this.asking = true;

		return callStatus().then((st) => {
			const was = this.st?.state;

			this.st = st;

			if (st.state == 'running' || (was == 'start' && st.state == 'idle')) {
				if (document.body.contains(this.node) || !this.node.isConnected)
					this.timer = window.setTimeout(() => this.poll(), net.fed('speedtest') ? POLL_MS * 10 : POLL_MS);
			}
			else if (st.state == 'done') {
				net.feed('speedtest', null);
				return callHistory(1).then((h) => {
					this.last = (h || [])[0] || this.last;
					this.say(_('Speed test finished: download %s, upload %s, latency %s ms.').format(mbps(st.down), mbps(st.up), st.latency ?? '-'));
					this.back = window.setTimeout(() => this.leave(), 15000);
				});
			}
			else if (st.state == 'failed' || st.state == 'cancelled') {
				net.feed('speedtest', null);
				this.say(st.state == 'failed' ? _('Speed test failed.') : _('Speed test cancelled.'));
				this.back = window.setTimeout(() => this.leave(), st.state == 'failed' ? 8000 : 3000);
			}
		}).catch(() => {
			this.timer = window.setTimeout(() => this.poll(), POLL_MS * 4);
		}).finally(() => { this.asking = false; this.draw(); });
	},

	say(text) {
		dom.content(this.sr, text);
		this.spoken = Date.now();
	},

	/* the throughput row's value while testing: ↓ / ↑ */
	draw() {
		const st = this.st || {};
		const run = st.state == 'running' || st.state == 'start';
		const down = st.phase == 'download' && run ? st.mbps : st.down;
		const up = st.phase == 'upload' && run ? st.mbps : st.up;

		dom.content(this.values, [
			E('span', { 'class': down != null ? 'u-down' : 'u-muted' }, [ '↓ ', mbps(down) ]), ' ',
			E('span', { 'class': up != null ? 'u-up' : 'u-muted' }, [ '↑ ', mbps(up) ])
		]);

		/* screen readers: the live value at most every 3 s, phase changes at once */
		if (run && st.phase != this.phase) {
			this.phase = st.phase;
			this.say(PHASE[st.phase] || '');
		}
		else if (run && st.mbps != null && Date.now() - this.spoken > 3000)
			this.say(`${PHASE[st.phase] || ''} ${mbps(st.mbps)}`);

		if (this.testing) {
			const many = used(st).length > 1;
			const prov = many ? serversText(st) : st.server ? (st.server.sponsor && st.server.name ? _('%s to %s').format(st.server.sponsor, st.server.name) : server(st.server)) : null;

			this.o.onLive?.(st);
			this.info.toggleAttribute('data-tip', many);
			if (many)
				this.info.dataset.tip = used(st).map(serverLine).join('\n');
			dom.content(this.info, st.state == 'failed' ? [ E('span', { 'class': 'u-bad' }, [ _('Speed Test Failed') ]), st.error ? ` · ${st.error}` : '' ] :
				st.state == 'cancelled' ? [ _('Cancelled') ] :
				many ? [ _('Speed Test: %s at once').format(prov) ] :
				prov ? [ _('Speed Test Provider: %s').format(prov) ] : [ `${PHASE[st.phase] || PHASE.start}…` ]);
		}

		dom.content(this.button, run ? [ data.icon('x'), _('Cancel') ] : this.testing ? [ _('Close') ] : [ data.icon('gauge'), _('ISP Speed Test') ]);
		this.button.classList.toggle('run', run);

		const l = this.last;

		const what = !l ? _('No speed test yet') : l.error ? _('Last test %s failed').format(ago(l.time)) :
			`${_('Last tested %s').format(ago(l.time))} (${when(l.time)}) · ↓ ${short(l.down)} ↑ ${short(l.up)} Mbps${used(l).length > 1 ? ` · ${serversText(l)}` : ''}`;

		dom.content(this.lastLine, what);
		this.button.toggleAttribute('data-tip', !this.testing);
		if (!this.testing)
			this.button.dataset.tip = what;
	}
});

const DAYS = [ _('Sunday'), _('Monday'), _('Tuesday'), _('Wednesday'), _('Thursday'), _('Friday'), _('Saturday') ];

return baseclass.extend({
	widget: (o) => new Widget(o),
	history: (n) => callHistory(n || 0).catch(() => null),
	schedule: () => callGetSchedule().catch(() => null),
	/* stage a schedule in this session (Save & Apply applies it); the setup wizard uses it too */
	setSchedule: (o) => callSetSchedule(!!o.enabled, o.interval, +o.hours, o.time, +o.weekday),
	DAYS: DAYS,
	fmt: { mbps, ago, when, server, serversText, serverLine, path, engine },

	/*
	 * Settings › Internet: schedule form and history table.
	 * set: the cortex.set module (Form, box, table); onStaged() after a change was staged.
	 */
	settings(set, sched, hist, onStaged) {
		const f = new set.Form();
		const ch = sched.choices || FALLBACK;
		const dflt = Object.assign({}, FALLBACK.defaults, ch.defaults);
		const time = sched.time;
		const msg = E('span', { 'class': 'u-ebar-msg' });
		const btn = E('button', { 'type': 'button', 'class': 'btn' }, [ _('Save') ]);
		const pad = (n) => String(n).padStart(2, '0');

		f.check('enabled', _('Automatic Speed Test'), !!sched.enabled, _('Run a speed test on a schedule'));
		f.select('interval', _('Repeat'), sched.interval || dflt.interval, (ch.intervals || FALLBACK.intervals).map((i) => [ i, REPEAT[i] || i ]),
			{ show: (v) => v.enabled });
		f.select('weekday', _('Day'), String(sched.weekday ?? dflt.weekday), DAYS.map((d, i) => [ String(i), d ]), { show: (v) => v.enabled && v.interval == 'weekly' });
		f.input('time', _('Time'), time, { type: 'time', show: (v) => v.enabled && v.interval != 'hours',
			help: sched.minute != null && sched.hour != null && sched.interval != 'hours' ?
				_('Starts at %s:%s, a few minutes after the chosen time, so routers do not all test at once.').format(pad(sched.hour), pad(sched.minute)) :
				_('Starts up to 14 minutes after the chosen time, so routers do not all test at once.'),
			validate: data.vHHMM });
		f.select('hours', _('Every'), String(sched.hours || dflt.hours), (ch.hours || FALLBACK.hours).map((h) => [ String(h), h == 1 ? _('hour') : _('%d hours').format(h) ]),
			{ show: (v) => v.enabled && v.interval == 'hours',
				help: sched.minute != null && sched.interval == 'hours' ? _('At %s minutes past the hour.').format(sched.minute) : null });

		/* several servers, or one from the router's list of nearby ones (it
		   fetches that in the background); not on a router from before this choice */
		const eng = sched.engine;
		const one = eng?.server;

		if (eng) {
			const row = f.select('server', _('Servers'), one?.id ?? MULTI, [ [ MULTI, _('Multi: %d at once').format(eng.servers) ] ]
				.concat(one ? [ [ one.id, server(one) ] ] : []),
				{ help: _('Multi shows the most your line can do: it loads several nearby servers and adds up their speeds. With one server, that server can be the limit.') });
			const fill = (left) => callServers().then((r) => {
				for (const s of r?.servers || [])
					if (s.id != one?.id)
						row.ctl.append(E('option', { 'value': s.id }, [ server(s) ]));

				if (r?.loading && left)
					window.setTimeout(() => fill(left - 1), 2000);
			}).catch((e) => console.warn('speed test servers', e));

			fill(6);
		}

		const init = f.values();
		const same = (v, keys) => keys.every((k) => v[k] === init[k]);

		btn.addEventListener('click', () => {
			msg.className = 'u-ebar-msg';

			if (!f.validate()) return;

			const v = f.values();

			const newServer = eng && !same(v, [ 'server' ]);
			const newSchedule = !same(v, Object.keys(v).filter((k) => k != 'server'));

			if (!newServer && !newSchedule) {
				dom.content(msg, _('Nothing changed.'));
				return;
			}

			btn.disabled = true;
			const check = (r) => { if (!r?.ok) throw new Error(r?.error || _('The router refused the change.')); };

			Promise.resolve(newSchedule ? callSetSchedule(!!v.enabled, v.interval, +v.hours, v.time, +v.weekday).then(check) : null)
				.then(() => newServer ? callSetServer(v.server).then(check) : null).then(() => {
				Object.assign(init, v);
				dom.content(msg, _('Staged. Use Save & Apply to apply it.'));
				msg.className = 'u-ebar-msg u-ok';
				onStaged?.();
			}).catch((e) => {
				dom.content(msg, e.message);
				msg.className = 'u-ebar-msg u-bad';
			}).finally(() => { btn.disabled = false; });
		});
		f.refresh();

		const last = hist[0];
		const via = last ? path(last) : null;

		return [
			set.info(via ?
				_('Tests run on this router and measure its own path to the internet: last time out through %s. A slower link on that path (for example a 100 Mbit/s port) caps the result.').format(via) :
				_('Tests run on this router and measure its own path to the internet, to nearby speedtest.net servers. A slower link on that path caps the result.')),
			f.node,
			E('div', { 'class': 'u-frow' }, [ E('div', { 'class': 'u-flabel' }), E('div', { 'class': 'u-sacts' }, [ btn, msg ]) ]),
			E('div', { 'class': 'u-fhead' }, [ _('History') ]),
			set.table([
				[ _('Time'), (r) => E('span', { 'title': new Date(r.time * 1000).toLocaleString() }, [ when(r.time) ]) ],
				[ _('Download'), (r) => r.error ? E('span', { 'class': 'u-bad' }, [ _('Failed') ]) : E('span', { 'class': 'u-down' }, [ '↓ ', mbps(r.down) ]) ],
				[ _('Upload'), (r) => r.error ? E('span', { 'class': 'u-muted' }, [ r.error ]) : E('span', { 'class': 'u-up' }, [ '↑ ', mbps(r.up) ]) ],
				[ _('Latency'), (r) => r.latency != null ? `${r.latency} ms` : '-' ],
				[ _('Jitter'), (r) => r.jitter != null ? `${r.jitter} ms` : '-', 'hide-sm' ],
				[ _('Servers'), (r) => serversCell(r) ],
				[ _('Data'), (r) => r.bytes?.down ? data.fmtBytes(r.bytes.down + (r.bytes.up || 0)) : '-', 'hide-sm' ],
				[ _('Path'), (r) => path(r), 'hide-sm' ],
				[ _('Engine'), (r) => engine(r.engine) || '-', 'hide-sm' ],
				[ _('Started By'), (r) => r.trigger == 'schedule' ? _('Schedule') : _('Manual'), 'hide-sm' ]
			], hist.slice(0, 20), null, _('No speed tests yet. Run one from the dashboard.'))
		];
	}
});
