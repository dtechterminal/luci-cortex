// What services tell the open pages through cortex-live: topics that a daemon,
// procd or a job says changed, answers that are asked once for every page that
// shows them, and the new lines of the system log.
'use strict';

import { world, pass, event, tell, viewers, stream } from 'world';
import { news } from 'cortex.news';

const W = world();
let failed = 0, passed = 0;

function ok(v, what) {
	if (v)
		passed++;
	else {
		failed++;
		warn(`FAIL ${what}\n`);
	}
}

function eq(a, b, what) {
	const x = sprintf('%J', a), y = sprintf('%J', b);

	ok(x == y, `${what}: ${x}, not ${y}`);
}

global.clock = () => [ int(W.ms / 1000), (W.ms % 1000) * 1000000 ];

const ran = [], LOG = '/tmp/cortex-live.log';
// the log's commands are texts; cortex.lineusage's keeper is a list
global.system = (c) => { if (type(c) == 'string') push(ran, c); return 0; };

include(`${PKG}/root/usr/sbin/cortex-live`);

const live = () => W.objs['cortex.live'];
const took = (type, to) => {
	const r = filter(W.notes, (n) => (type == null || n.type == type) && (to == null || n.to == to));

	W.notes = [];

	return map(r, (n) => n.data);
};
// the questions to services, without those about rights
const asked = () => {
	const r = filter(W.asked, (a) => a[0] != 'session');

	W.asked = [];

	return r;
};
function open_page(feeds) {
	const r = live().methods.page.call({ args: {} });

	stream(r.stream, 1);
	r.watch = (names) => {
		let out = null;
		const now = live().methods.watch.call({ args: { rates: [], page: r.id, feeds: names, ubus_rpc_session: 's' }, defer: () => true, reply: (d) => { out = d; return true; } });

		pass(30);

		return out ?? now;
	};
	r.feeds = r.watch(feeds).feeds;

	return r;
}

/* ---- topics ---- */
pass(60000);
eq([ asked(), took() ], [ [], [] ], 'no page: no service is asked, nothing is told');

viewers(1);
pass(100);
took();
tell('service', 'instance.start', { service: 'sqm', instance: 'x' });
pass(100);
eq(map(took('changed'), (d) => [ d.ver.services, d.ver.config ]), [ [ 1, 0 ] ], 'procd started something');
tell('service', 'config.change', { config: 'network' });
pass(100);
eq(map(took('changed'), (d) => [ d.ver.services, d.ver.config ]), [ [ 1, 1 ] ], 'settings took effect');
tell('service', 'something.else', {});
pass(100);
eq(took('changed'), [], 'other words of procd are no news');

// cortex.news loads the bus when it has something to say
let deaf = 1;
const load = require;
global.require = (m) => m == 'ubus' ? { connect: () => ({ event: (name, data) => deaf-- > 0 ? null : event(name, data) ?? true }) } : load(m);
news('update');
pass(100);
eq(map(took('changed'), (d) => d.ver.update), [ 1 ], 'a daemon tells with cortex.news, also after ubusd was restarted');
pass(20000);
took();

// steps somebody waits for come every second, a topic that only keeps changing does not
for (let what in [ 'update', 'latency' ]) {
	for (let i = 0; i < 100; i++) {
		event('cortex.changed', { what });
		pass(100);
	}
	pass(20000);
	const n = length(took('changed'));

	ok(what == 'update' ? n >= 9 && n <= 12 : n <= 5, `ten seconds of ${what}: ${n} messages`);
}
viewers(0);
pass(30000);

/* ---- answers of a service ---- */
const GPON = { state: 5, rx_power_dbm: -20.1 }, Q = [ 'cortex.gpon', 'status', {} ];
W.answers['cortex.gpon status'] = GPON;
took();
asked();

const a = open_page([ 'gpon' ]);
eq(a.feeds, [ 'gpon' ], 'a page that shows the fibre');
eq(W.asked[0][2].object, 'cortex.gpon', 'the right to the same question is asked for');
pass(1000);
eq(took('gpon', a.stream), [ { all: true, of: [ 'cortex.gpon.status', {} ], r: GPON } ], 'its answer comes at once');
eq(asked(), [ Q ], 'asked once');
pass(30000);
let n = length(asked());
ok(n >= 8 && n <= 11, `then every 3 s: ${n} in 30 s`);
eq(took('gpon'), [], 'the same answer is not sent again');

const b = open_page([ 'gpon' ]);
pass(200);
eq([ length(took('gpon', b.stream)), length(asked()) <= 1 ], [ 1, true ], 'a second page gets what is known');
GPON.rx_power_dbm = -25.5;
asked();
pass(3100);
eq([ map(W.notes, (x) => x.data.r?.rx_power_dbm), length(asked()) ], [ [ -25.5, -25.5 ], 1 ], 'a change goes to both, asked once');
took();

b.watch([]);
GPON.rx_power_dbm = -20;
pass(4000);
eq(map(W.notes, (x) => x.to), [ a.stream ], 'a page that left it hears no more');
took();

GPON.long = join('', map(split(sprintf('%4000s', ''), ''), () => '0123456789'));
pass(4000);
eq(took('gpon'), [ { of: [ 'cortex.gpon.status', {} ] } ], 'a long answer: the page is told to ask itself');
delete GPON.long;
pass(4000);
took();

W.answers['cortex.gpon status'] = null;
pass(4000);
eq(took('gpon'), [ { of: [ 'cortex.gpon.status', {} ] } ], 'the service is gone: told once');
asked();
pass(30000);
eq(took('gpon'), [], 'and not again');
ok(length(asked()) <= 11, 'nor is it asked faster');
W.answers['cortex.gpon status'] = GPON;
pass(4000);
eq(length(took('gpon')), 1, 'it is back');

// a service that needs 2 s for its answer is asked every 40 s
W.slow_bus = 2000;
asked();
pass(200000);
n = length(asked());
ok(n >= 4 && n <= 6, `a slow service is left alone: ${n} questions in 200 s`);
W.slow_bus = null;
pass(45000);

stream(a.stream, 0);
pass(50);
asked();
pass(60000);
eq(asked(), [], 'the last page closes: no more questions');

W.denied['cortex.awg'] = true;
const c = open_page([ 'awg', 'phone' ]);
eq(c.feeds, [ 'phone' ], 'without the right to it there is no feed');
W.answers['cortex.hw fxs'] = { hook: 'on' };
pass(6000);
ok(!length(filter(asked(), (q) => q[0] == 'cortex.awg')), 'and its service is not asked');
stream(c.stream, 0);
pass(10000);
took();

/* ---- the log ---- */
eq(filter(ran, (x) => index(x, 'logread') >= 0), [], 'nobody follows the log without a page');
const d = open_page([ 'log' ]);
pass(600);
eq(took('log'), [ { all: true } ], 'the page knows that the lines will come');
eq(map(ran, (x) => index(x, `/sbin/logread -f -F ${LOG} `) == 0), [ true ], 'a page shows it: one logread');
W.files[`${LOG}.pid`] = '123\n';
W.files['/proc/123/cmdline'] = `/sbin/logread\x00-f\x00-F\x00${LOG}\x00`;
pass(2000);
eq(took('log'), [], 'no lines, no message');
W.files[LOG] = 'line 1\n';
pass(600);
eq(map(took('log'), (x) => x.text), [ 'line 1\n' ], 'a new line');
W.files[LOG] += 'line 2\n';
pass(600);
eq(map(took('log'), (x) => x.text), [ 'line 2\n' ], 'only what is new');
W.files[`${LOG}.old`] = W.files[LOG] + 'line 3\n';
W.files[LOG] = 'line 4\n';
pass(600);
eq(map(took('log'), (x) => x.text), [ 'line 3\nline 4\n' ], 'logread began a new file: nothing is lost');
W.files[LOG] += sprintf('%40000s\n', 'x');
pass(600);
eq(took('log'), [ { more: true } ], 'a flood: the page reads the log itself');
stream(d.stream, 0);
pass(1000);
eq(ran[length(ran) - 1], 'kill 123', 'the page closes: logread ends');
ok(!(LOG in W.files) && !(`${LOG}.old` in W.files), 'and its file is gone');
W.files[`${LOG}.pid`] = '124\n';
W.files['/proc/124/cmdline'] = '/sbin/something';
n = length(ran);
const e = open_page([ 'log' ]);
pass(600);
ok(!length(filter(slice(ran, n), (x) => index(x, 'kill') == 0)), 'a number that belongs to another program now is left alone');
stream(e.stream, 0);
pass(1000);

W.files[`${LOG}.pid`] = '125\n';
const g = open_page([ 'log' ]);
pass(600);
W.files[`${LOG}.pid`] = '125\n';
W.files['/proc/125/cmdline'] = W.files['/proc/123/cmdline'];
W.signals.TERM();
eq(ran[length(ran) - 1], 'kill 125', 'cortex-live is stopped while a page shows the log: logread ends, too');

printf('services: %d passed, %d failed\n', passed, failed);
exit(failed ? 1 : 0);
