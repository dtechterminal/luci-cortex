// Host test of the shared helpers in cortex/data.js (and the ones set.js
// re-exports): the module is loaded the way LuCI loads it, with stubs.
// node test.js path/to/data.js
'use strict';
const fs = require('fs');
const src = fs.readFileSync(process.argv[2], 'utf8');
const L = { toArray: (v) => v == null ? [] : Array.isArray(v) ? v : String(v).split(/\s+/).filter(Boolean), env: {}, resource: (x) => x };
const mod = new Function('L', 'baseclass', 'rpc', 'poll', 'uci', '_', 'E', 'document', src)(
	L, { extend: (o) => o }, { declare: () => () => Promise.resolve(null) }, {}, { get: () => null }, (s) => s, () => ({}), {});
const eq = (a, b, w) => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x != y) { console.log('FAIL', w, x, '!=', y); process.exitCode = 1; } };
eq(mod.ip2n('192.0.2.1'), 3221225985, 'ip2n'); eq(mod.ip2n('256.1.1.1'), null, 'ip2n bad'); eq(mod.ip4num('10.0.0.1'), 167772161, 'alias');
eq(mod.n2ip(3221225985), '192.0.2.1', 'n2ip'); eq(mod.maskOf(24), 0xffffff00, 'mask'); eq(mod.maskOf(0), 0, 'mask0'); eq(mod.maskOf(32), 0xffffffff, 'mask32');
eq(mod.netOf('192.0.2.77', 24), mod.ip2n('192.0.2.0'), 'netOf'); eq(mod.inCidr('100.100.1.1', mod.TAILNET4), true, 'tailnet4'); eq(mod.inCidr('100.128.0.1', '100.64.0.0/10'), false, 'cgnat out');
eq(mod.isPrivate4('198.51.100.1'), false, 'public'); eq(mod.isPrivate4('172.31.1.1'), true, 'rfc1918'); eq(mod.isCGNAT('100.64.0.1'), true, 'cgnat');
eq(mod.isTailnet('fd7a:115c:a1e0::1'), true, 'tailnet6'); eq(mod.isTailnet('2001:db8::1'), false, 'not tailnet6');
eq(mod.isLinkLocal('fe80::1'), true, 'll'); eq(mod.isULA('fd00::1'), true, 'ula'); eq(mod.isULA('2001:db8::1'), false, 'not ula');
eq(mod.freqBand(2412), '2g', 'f2'); eq(mod.freqBand(5180), '5g', 'f5'); eq(mod.freqBand(5925), '5g', 'f5 top'); eq(mod.freqBand(5955), '6g', 'f6'); eq(mod.freqBand(0), null, 'f0');
eq(mod.bandOf({ '.name': 'radio1', hwmode: '11a' }), '5g', 'hwmode'); eq(mod.bandOf({ '.name': 'r', band: '2g' }), '2g', 'band');
eq(mod.block5(44, 80), [ 36, 48 ], 'b80'); eq(mod.block5(108, 160), [ 100, 128 ], 'b160'); eq(mod.block5(36, 20), [ 36, 36 ], 'b20'); eq(mod.block5(144, 160), null, 'none');
eq(mod.signalLevel(-55), { word: 'Excellent', tone: 'ok' }, 's1'); eq(mod.signalLevel(-75), { word: 'Fair', tone: 'warn' }, 's3'); eq(mod.signalLevel(-90), { word: 'Poor', tone: 'bad' }, 's4'); eq(mod.signalLevel(null), null, 'snull');
eq(mod.fibreState({ onu: { state: 'O5' }, halted: true }), 'halted', 'fs halt'); eq(mod.fibreState({ onu: { state: 'O5' } }), 'registered', 'fs reg');
eq(mod.fibreState({ sync: 'locked' }), 'signal', 'fs sig'); eq(mod.fibreState({ los: true }), 'no-light', 'fs los'); eq(mod.fibreState({ service: { phase: 'no-rxinit' }, onu: { state: 'O5' } }), 'no-rxinit', 'fs rx');
eq(mod.fibreState({}), 'starting', 'fs start'); eq(mod.fibreState(null), null, 'fs null'); eq(mod.fibreInstalled({ fibre_service: true }), true, 'fi');
eq(mod.ponDev({ netdev: 'pon1' }), 'pon1', 'pondev'); eq(mod.ponDev(null), 'pon0', 'pondev0'); eq(mod.isPon('pon0.100'), true, 'ispon');
eq(mod.isMainTable('254'), true, 'mt'); eq(mod.isMainTable(''), true, 'mt2'); eq(mod.isMainTable('100'), false, 'mt3');
eq(mod.HHMM.test('3:00'), true, 'hh1'); eq(mod.HHMM.test('24:00'), false, 'hh2'); eq(mod.vHHMM(' 03:00 '), null, 'vhh');
eq(mod.fmtCallDur(65), '1:05', 'cd'); eq(mod.fmtCallDur(3725), '1:02:05', 'cd2'); eq(mod.fmtCallDur(-3), '0:00', 'cd3');
eq(mod.phoneLabel('line0'), 'Phone port', 'p0'); eq(mod.phoneLabel('webphone'), 'Web Phone', 'pw'); eq(mod.phoneLabel('x'), 'x', 'px');
eq(mod.callIcon({ direction: 'in', answered: false }), 'phone-missed', 'ci');
eq(mod.fmtDuration(3725, { long: true }), '1h 2m 5s', 'long'); eq(mod.fmtDuration(93784, { long: true }), '1d 2h 3m 4s', 'long2'); eq(mod.fmtDuration(3725), '1h 2m', 'short');
eq(mod.linkSpeed(1000), 'GbE', 'ls'); eq(mod.splitList([ 'a b', 'c,d' ]), [ 'a', 'b', 'c', 'd' ], 'split'); eq(mod.fmtMs(4.25), '4.3 ms', 'ms');
eq(mod.ispLogo('24560'), 'https://static.ui.com/asn/24560_101x101.png', 'logo'); eq(mod.ispLogo(null), null, 'logo0');
eq(mod.rrdPath('h', 'eth0'), '/tmp/rrd/h/interface-eth0/if_octets.rrd', 'rrd'); eq(mod.repoUrl('#x'), 'https://github.com/dtechterminal/g2425g-openwrt#x', 'repo');
eq(mod.fmtDateTime(0, { tz: 0, format: { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } }), '00:00', 'dt');
eq(mod.classes.length, 14, 'classes'); eq(mod.kindName('router'), 'Router', 'kind');
eq(mod.fmtKbit(50000), '50.0 Mbps', 'kbit'); eq(mod.fmtMbit(null), '-', 'mbit0');
console.log(process.exitCode ? 'FAIL cortex/data.js helpers' : 'ok   cortex/data.js helpers');
