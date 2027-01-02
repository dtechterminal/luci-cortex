// Host-side tests for cortex.common: seed and spread (golden values equal
// to what cortex-speedtest and cortex-update computed before the move),
// HH:MM parsing, the crontab merge and the locked crontab writer.
'use strict';

import * as fs from 'fs';
import * as common from 'cortex.common';
import * as day from 'cortex.day';
import { news } from 'cortex.news';

let pass = 0, fail = 0;

function ok(c, what) {
	if (c) pass++;
	else { fail++; warn(`FAIL ${what}\n`); }
}

function eq(a, b, what) {
	ok(sprintf('%J', a) == sprintf('%J', b), `${what}: got ${sprintf('%J', a)}, want ${sprintf('%J', b)}`);
}

const tmp = getenv('T');

/* news: a service without an event loop still stops when it is told to */
const mine = () => null;
signal('INT', mine);
news('update');
eq([ global.NEWS, signal('TERM') ], [ [ [ 'cortex.changed', { what: 'update' } ] ], 'default' ], 'news: told, and the stop signal is as it was');
ok(signal('INT') !== 'default', 'news: a handler somebody else has is left alone');
signal('INT', 'default');

/* one word of a shell command, whatever it is: the shell itself says so */
for (let s in [ 'plain', "it's", "''", "'; touch /nope; '", '$(id) `id` $HOME \\ "x"', "a\nb", '-n', '' ]) {
	const p = fs.popen(`printf '%s|' ${common.quote(s)} end`), got = p.read('all');
	p.close();
	eq(got, `${s}|end|`, 'quote: the shell gets the text');
}
eq(common.quote(5), "'5'", 'quote: a number');

/* the flash: room for the settings stays */
const vfs = (blocks, free) => ({ frsize: 4096, blocks: blocks, bavail: free });
eq([ common.flash_room('/', 4096, vfs(10000, 129)), common.flash_room('/', 4096, vfs(10000, 128)) ], [ true, false ], 'flash: 512 KB stay free');
eq([ common.flash_room('/', 4096, vfs(100, 26)), common.flash_room('/', 4096, vfs(100, 25)) ], [ true, false ], 'flash: a quarter of a small one');
ok(common.flash_room(tmp, 1), 'flash: a real folder');

/* router_seed over a fixture /sys/class/net */
const nd = `${tmp}/net`;
fs.mkdir(nd);
eq(common.router_seed(nd), null, 'seed: no interfaces');
for (let d in [ 'eth0', 'br-lan', 'lan1' ]) fs.mkdir(`${nd}/${d}`);
fs.writefile(`${nd}/eth0/address`, '00:00:00:00:00:00\n');
fs.writefile(`${nd}/br-lan/address`, '\n');
fs.writefile(`${nd}/lan1/address`, '02:00:5e:00:53:01\n');
eq(common.router_seed(nd), '02:00:5e:00:53:01', 'seed: zero and empty MACs skipped');
fs.writefile(`${nd}/eth0/address`, '00:11:22:33:44:55\n');
eq(common.router_seed(nd), '00:11:22:33:44:55', 'seed: eth0 first');

/* spread: golden values of the old speedtest.uc / update.uc bodies */
eq(common.spread('00:11:22:33:44:55', 15), 11, 'spread 15, seed 1');
eq(common.spread('00:11:22:33:44:55', 60), 11, 'spread 60, seed 1');
eq(common.spread('02:00:5e:00:53:01', 15), 3, 'spread 15, seed 2');
eq(common.spread('02:00:5e:00:53:01', 60), 18, 'spread 60, seed 2');
eq(common.spread('update-02:00:5e:00:53:01', 15), 10, 'spread 15, update salt');
eq(common.spread('', 15), 11, 'spread 15, empty seed');
eq(common.spread(null, 60), 41, 'spread 60, null seed');

/* parse_time */
eq(common.parse_time('3:00'), [ 3, 0 ], 'time: one-digit hour');
eq(common.parse_time('03:00'), [ 3, 0 ], 'time: two-digit hour');
eq(common.parse_time('23:59'), [ 23, 59 ], 'time: last minute');
eq(common.parse_time('24:00'), null, 'time: 24:00 refused');
eq(common.parse_time('12:60'), null, 'time: minute 60 refused');
eq(common.parse_time('3:0'), null, 'time: one-digit minute refused');
eq(common.parse_time(null), null, 'time: null');

/* crontab_merge */
const T = '# cortex-x';
const m1 = common.crontab_merge('1 2 * * * a\n5 3 * * * old # cortex-x\n', `L ${T}`, T);
eq(m1, `1 2 * * * a\nL ${T}\n`, 'merge: replace');
eq(common.crontab_merge(m1, `L ${T}`, T), m1, 'merge: idempotent');
eq(common.crontab_merge('5 3 * * * old # cortex-x\n', null, T), '', 'merge: remove');
eq(common.crontab_merge('1 2 * * * a # cortex-y\n', null, T), '1 2 * * * a # cortex-y\n', 'merge: other tags kept');
eq(common.crontab_merge(null, `L ${T}`, T), `L ${T}\n`, 'merge: empty crontab');

/* crontab_update (crontab - replaced by cat) */
const cf = `${tmp}/crontabs/root`, lk = `${tmp}/lock`, inst = `cat > ${cf}`;
fs.mkdir(`${tmp}/crontabs`);
fs.writefile(cf, '1 2 * * * other\n');
eq(common.crontab_update(`L ${T}`, T, cf, inst, lk), { changed: true, ok: true }, 'crontab: line added');
eq(fs.readfile(cf), `1 2 * * * other\nL ${T}\n`, 'crontab: other lines kept');
ok(!fs.access(lk), 'crontab: lock released');
eq(common.crontab_update(`L ${T}`, T, cf, inst, lk), { changed: false, ok: true }, 'crontab: unchanged, not rewritten');
fs.mkdir(lk);
eq(common.crontab_update(null, T, cf, inst, lk), { changed: true, ok: true }, 'crontab: removed past a held lock');
eq(fs.readfile(cf), '1 2 * * * other\n', 'crontab: line removed');
fs.rmdir(lk);
eq(common.crontab_update(`L ${T}`, T, cf, 'exit 3', lk).ok, false, 'crontab: a failing crontab is reported');

/* network, in_network */
for (let t in [ [ '192.0.2.77/24', '192.0.2.0/24' ], [ '192.0.2.77', '192.0.2.77/32' ], [ '198.51.100.255/25', '198.51.100.128/25' ], [ '192.0.2.1/0', '0.0.0.0/0' ],
		[ '2001:DB8::1/33', '2001:db8::/33' ], [ '2001:db8::1', '2001:db8::1/128' ], [ '192.0.2.0/33', null ], [ '2001:db8::/129', null ], [ '192.0.2/24', null ],
		[ '192.0.2.300', null ], [ '/24', null ], [ 'lan', null ], [ '', null ], [ null, null ], [ 7, null ] ])
	eq(common.network(t[0])?.text, t[1], `network: ${t[0]}`);
for (let t in [ [ '192.0.2.77', '192.0.2.0/24', true ], [ '192.0.3.1', '192.0.2.0/24', false ], [ '192.0.3.1', '192.0.2.0/23', true ], [ '192.0.2.1', '2001:db8::/32', false ],
		[ '2001:db8:1::1', '2001:db8::/32', true ], [ '2001:db9::1', '2001:db8::/32', false ], [ '203.0.113.5', '0.0.0.0/0', true ], [ 'x', '0.0.0.0/0', false ], [ '192.0.2.1', 'x', false ] ])
	eq(common.in_network(iptoarr(t[0]), common.network(t[1])), t[2], `in_network: ${t[0]} ${t[1]}`);

/* cortex.day */
{
	const r = day.create(() => ({ n: 0 }), (s) => s.n), T0 = 1800000000, last = (t) => slice(day.values(r, t), -3);

	eq([ length(day.values(r, T0)), last(T0) ], [ day.SLOTS, [ 0, 0, 0 ] ], 'day: nothing yet');
	day.at(r, T0).n = 5; day.at(r, T0 + 299).n++;
	eq([ last(T0), last(T0 + 300), day.start(T0) ], [ [ 0, 0, 6 ], [ 0, 6, 0 ], T0 - 86100 ], 'day: the running slot');
	day.at(r, T0 + 600).n = 7;
	eq(last(T0 + 600), [ 6, 0, 7 ], 'day: a slot with nothing between');
	const q = day.create(() => ({ n: 0 }), (s) => s.n);
	day.load(q, day.values(r, T0 + 600), T0 + 600);
	day.at(q, T0 + 900).n = 1;
	eq(slice(day.values(q, T0 + 900), -4), [ 6, 0, 0, 1 ], 'day: after a restart, without the slot that ran');
	day.load(q, [ 1 ], T0);
	day.at(r, T0 + 86400 * 3).n = 2;
	eq(filter(day.values(r, T0 + 86400 * 3), (v) => v), [ 2 ], 'day: nothing older');
}

/* constants */
eq(common.CRONTAB_LOCK, '/var/lock/cortex-crontab.lock', 'the shared crontab lock');
ok(length(filter(common.PROBE_TARGETS, (a) => !(a in common.PUBLIC_RESOLVERS))) == 0, 'probe targets are public resolvers');

print(`cortex-common: ${pass} passed, ${fail} failed\n`);
exit(fail ? 1 : 0);
