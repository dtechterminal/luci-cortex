// Host-side tests for Channel AI: channel arithmetic, the allowed set,
// the scorer and planner, and the engine end to end on a fake router
// (tests/fixtures). Run with tests/run.sh. SSIDs in the fixtures are
// made up.
'use strict';

import * as fs from 'fs';
import * as ai from 'cortex.chanai';
import * as engine from 'cortex.chanai.engine';

const FX = global.FIXTURES;
let failed = 0, passed = 0, group = '';

function eq(got, want, what) {
	const g = sprintf('%J', got), w = sprintf('%J', want);

	if (g == w)
		passed++;
	else {
		failed++;
		warn(sprintf('FAIL [%s] %s\n   got:  %s\n   want: %s\n', group, what, g, w));
	}
}

function ok(cond, what) {
	eq(!!cond, true, what);
}

function section(n) {
	group = n;
}

function fixture(name) {
	return json(fs.readfile(`${FX}/${name}`));
}

function phy_of(name) {
	const f = fixture(name);

	return {
		band: f.band, freqs: f.freqs, radar_widths: ai.radar_widths(f.interface_combinations),
		dfs_region: f.dfs_region, country: f.country
	};
}

function absf(x) {
	return x < 0 ? -x : x;
}

function usable(c) {
	return map(filter(c.channels, (x) => x.usable), (x) => x.channel);
}

function ctx(phy, width, extra) {
	return { band: phy.band, width: width, freqs: phy.freqs, radar_widths: phy.radar_widths,
		dfs_region: phy.dfs_region, country: phy.country, plan: [], dfs: false, ...(extra ?? {}) };
}

const MT = phy_of('phy-mt7663-in.json');
const DFSC = phy_of('phy-dfs-capable.json');
const P2G = phy_of('phy-2g.json');
const P177 = phy_of('phy-149-177.json');
const ENV = fixture('env-5g.json');

/* ------------------------------------------------------------------ */
section('channels');

eq(ai.freq2chan(5180), 36, '5180 is 36');
eq(ai.freq2chan(2412), 1, '2412 is 1');
eq(ai.freq2chan(2484), 14, '2484 is 14');
eq(ai.chan2freq(149, '5g'), 5745, '149 is 5745');
eq(ai.block_for('5g', 44, 80).chans, [ 36, 40, 44, 48 ], '44@80 spans 36-48');
eq(ai.block_for('5g', 44, 80).center_freq1, 5210, '36-48 centre 5210 (42)');
eq(ai.block_for('5g', 44, 80).sec, 1, '44 is the lower half of 44/48');
eq(ai.block_for('5g', 48, 80).sec, -1, '48 is the upper half of 44/48');
eq(ai.block_for('5g', 157, 80).center_freq1, 5775, '149-161 centre 5775 (155)');
eq(ai.block_for('5g', 40, 40).chans, [ 36, 40 ], '40@40 pairs with 36');
eq(ai.block_for('5g', 40, 40).sec, -1, '40@40 has its secondary below');
eq(ai.block_for('5g', 157, 160).center_freq1, 5815, '149-177 at 160 is centre 163 arithmetically');
eq(ai.block_for('2g', 1, 40).chans, [ 1, 5 ], '2.4 GHz 1 HT40+');
eq(ai.block_for('2g', 11, 40).chans, [ 7, 11 ], '2.4 GHz 11 HT40-');
eq(ai.block_for('2g', 6, 40, -1).chans, [ 2, 6 ], 'sec hint keeps HT40- on 6');
eq(ai.block_for('5g', 165, 80).chans, [ 165, 169, 173, 177 ], '165@80 is the 165-177 block (the phy decides if it exists)');
eq(ai.htmode_width('VHT80'), 80, 'VHT80');
eq(ai.htmode_width('HE20'), 20, 'HE20');
eq(ai.htmode_width('auto'), null, 'auto');
eq(ai.nl_width(3), 80, 'nl80211 width 3 = 80');

eq(ai.parse_chanlist([ '36 40', '44-52', '149' ]), [ 36, 40, 44, 45, 46, 47, 48, 49, 50, 51, 52, 149 ], 'chanlist items, ranges are numeric');
eq(ai.plan_from_uci({ chanlist: [ '36' ], channels: [ '149 153' ] }), [ 149, 153 ], '"channels" (alias) wins over chanlist, as validate.uc does');
eq(ai.plan_from_uci({ channel_list: '1 6 11' }), [ 1, 6, 11 ], 'channel_list alias as a string');
eq(ai.plan_from_uci({}), [], 'no plan = all');

/* ------------------------------------------------------------------ */
section('phy / regdb gating');

eq(MT.radar_widths, [], 'MT7663 if_comb has no radar widths');
eq(DFSC.radar_widths, [ 20, 40, 80 ], 'capable phy: 20/40/80');
eq(ai.dfs_state(MT, 80, true).reason, 'no_radar_detection', 'MT7663: no DFS, even opted in');
eq(ai.dfs_state(DFSC, 160, true).reason, 'width_not_covered', '160 not covered');
eq(ai.dfs_state({ ...DFSC, dfs_region: 0 }, 80, true).reason, 'dfs_region_unset', 'DFS-UNSET blocks DFS');
eq(ai.dfs_state(DFSC, 80, false).reason, 'off', 'capable but not opted in');
eq(ai.dfs_state(DFSC, 80, true).available, true, 'capable, region set, opted in');
eq(ai.width160_state(MT).available, false, 'no 160 on MT7663');
eq(ai.width160_state(MT).reasons, [ 'no_radar_detection', 'not_verified' ], 'MT7663: both reasons, radar and no 160 MHz test');
eq(ai.width160_state(DFSC).reason, 'no_radar_detection', 'capable phy without 160 radar width: no 160');
const R160 = { ...DFSC, radar_widths: [ 20, 40, 80, 160 ] };

eq(ai.width160_state(R160).reasons, [ 'not_verified' ], '160 also needs a passed test of this chip');
eq(ai.width160_state({ ...R160, tested: [ 80 ] }).reasons, [ 'not_verified' ], 'a test of another width is none');
eq([ ai.width160_state({ ...R160, tested: [ 160 ] }).available, ai.width160_state({ ...R160, tested: [ 160 ] }).trial ], [ true, null ], 'tested: available');
eq(ai.width160_state({ ...R160, tested: [ 160 ], trial: true }).trial, true, 'for the test only: marked');
eq(ai.width160_state({ ...R160, tested: [ 160 ], dfs_region: 0 }).reasons, [ 'dfs_region_unset' ], 'no radar rules for the country: the kernel would not listen');
eq(ai.width160_state({ ...MT, tested: [ 160 ] }).reasons, [ 'no_radar_detection' ], 'MT7663: a test would not help, it cannot detect radar');
eq([ ai.dfs_at({ ...R160, tested: [ 160 ] }, 160), ai.dfs_at({ ...R160, tested: [ 160 ] }, 80), ai.dfs_at(R160, 160) ], [ true, false, false ], 'radar channels only at 160 MHz, and only when that is available');
eq(map([ [ '14c3:7906 160', '14c3:7906' ], [ '# x\n 14C3:7906\t80 160 # y', '14c3:7906' ], [ '14c3:7906 160', '14c3:7663' ], [ null, '14c3:7906' ], [ '14c3:7906 160', null ], [ 'x 160', 'x' ] ],
	(x) => ai.tested_widths(x[0], x[1])), [ [ 160 ], [ 80, 160 ], [], [], [], [] ], 'the list of tested chips');
eq(ai.radar_chans(MT, ai.block_for('5g', 36, 160)), [ 52, 56, 60, 64 ], 'the channels with radar detection of 36-64');
eq(ai.width160_state({ ...MT, freqs: map(MT.freqs, (f) => ({ ...f, no_160mhz: true })) }).reasons, [ 'regdb', 'not_verified' ], 'no regdb block: regdb first');
eq(ai.width160_state(P2G).reasons, [ 'band' ], '2.4 GHz: band');

/* never DFS without radar widths, at any width, opt-in or not */
for (let w in [ 20, 40, 80 ]) {
	for (let optin in [ false, true ]) {
		const c = ai.candidates(ctx(MT, w, { dfs: optin }));

		ok(!length(filter(c.channels, (x) => x.usable && (x.dfs || x.block_dfs))), `MT7663 @${w} dfs=${optin}: no DFS channel usable`);

		for (let b in c.blocks)
			for (let ch in b.chans)
				ok(!(ch >= 52 && ch <= 144), `MT7663 @${w}: block ${b.primary} stays off DFS (${ch})`);
	}
}

eq(usable(ai.candidates(ctx(MT, 80))), [ 36, 40, 44, 48, 149, 153, 157, 161 ], 'MT7663 IN @80: 36-48 and 149-161');
eq(usable(ai.candidates(ctx(MT, 20))), [ 36, 40, 44, 48, 149, 153, 157, 161, 165 ], 'MT7663 IN @20: plus 165');
eq(usable(ai.candidates(ctx(MT, 40))), [ 36, 40, 44, 48, 149, 153, 157, 161 ], 'MT7663 IN @40: 165 has no pair');
eq(usable(ai.candidates(ctx(MT, 160))), [], 'MT7663 IN @160: nothing (regdb no_160mhz, DFS)');

const reasons = {};

for (let x in ai.candidates(ctx(MT, 80)).channels)
	reasons[x.channel] = x.reason;

eq([ reasons[52], reasons[100], reasons[165] ], [ 'dfs', 'dfs', 'width' ], 'reasons: DFS and width');

/* DFS only with radar widths + region + opt-in */
eq(length(filter(ai.candidates(ctx(DFSC, 80, { dfs: false })).channels, (x) => x.usable && x.dfs)), 0, 'capable, not opted in: no DFS');
ok(52 in usable(ai.candidates(ctx(DFSC, 80, { dfs: true }))), 'capable, opted in: DFS 52 usable');
ok(!(52 in usable(ai.candidates(ctx({ ...DFSC, dfs_region: 0 }, 80, { dfs: true })))), 'DFS-UNSET: 52 not usable');

/* IN band edge: never 160 at 163, even when the phy claims 149-177 */
const e160 = ai.candidates(ctx(P177, 160));

eq(usable(e160), [], 'IN: no 160 MHz block at 163');
eq(e160.channels[0].reason, 'country_edge', 'reason country_edge');
eq(usable(ai.candidates(ctx({ ...P177, country: 'US' }, 160))), [ 149, 153, 157, 161, 165, 169, 173, 177 ], 'the edge rule is the IN one, not a hard-coded board');

/* the user's channel plan */
eq(usable(ai.candidates(ctx(MT, 80, { plan: [ 36, 40, 44, 48 ] }))), [ 36, 40, 44, 48 ], 'plan 36-48 only');
eq(usable(ai.candidates(ctx(MT, 80, { plan: [ 36, 40, 44, 149, 153, 157, 161 ] }))), [ 149, 153, 157, 161 ], 'omitting 48 drops the whole 36-48 block at 80');
eq(usable(ai.candidates(ctx(MT, 20, { plan: [ 44, 165 ] }))), [ 44, 165 ], 'plan at 20 MHz');

/* 2.4 GHz: 1/6/11 unless the user widens it; leaving channels out only
 * narrows the choice */
eq(usable(ai.candidates(ctx(P2G, 20))), [ 1, 6, 11 ], '2.4 GHz default 1/6/11');
eq(usable(ai.candidates(ctx(P2G, 20, { plan: [ 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11 ] }))), [ 1, 6, 11 ], '2.4 GHz: 12 and 13 left out still means 1/6/11, never 3 or 9');
eq(usable(ai.candidates(ctx(P2G, 20, { plan: [ 1, 2, 3, 4 ] }))), [ 1 ], '2.4 GHz plan with 1: intersected with 1/6/11');
eq(ai.candidates(ctx(P2G, 20, { plan: [ 1, 2, 3 ] })).channels[1].reason, 'band_default', 'reason band_default for 2 in a plan');
eq(usable(ai.candidates(ctx(P2G, 20, { plan: [ 2, 3, 4 ] }))), [ 2, 3, 4 ], '2.4 GHz plan without any of 1/6/11: the plan is the choice');
eq(usable(ai.candidates(ctx(P2G, 20, { plan: [ 1, 2, 3, 4 ], overlap_2g: true }))), [ 1, 2, 3, 4 ], '2.4 GHz overlapping channels allowed: the whole plan');
eq(ai.candidates(ctx(P2G, 20, { plan: [ 1, 2 ] })).band_default, true, 'band_default reported');
eq(ai.candidates(ctx(MT, 80)).band_default, false, 'no band_default on 5 GHz');

/* radar ban */
eq(usable(ai.candidates(ctx(MT, 20, { banned: { '149': 2000 }, now: 1000 }))), [ 36, 40, 44, 48, 153, 157, 161, 165 ], 'radar-banned channel left out');

/* ------------------------------------------------------------------ */
section('survey / scan');

eq(ai.survey_point({ time: 1000, busy: 600, tx: 50, bss_rx: 50, noise: -90 }, null).ext, 0.5, 'ext = busy - tx - bss_rx');
eq(ai.survey_point({ time: 2000, busy: 700 }, { time: 1000, busy: 600 }).ext, 0.1, 'delta between readings');
eq(ai.survey_point({ time: 1000, busy: 600 }, { time: 1000, busy: 500 }), null, 'no time passed');
eq(ai.survey_delta([ { freq: 5180, time: 9000, busy: 900 } ], [ { freq: 5180, time: 100, busy: 30 } ])['5180'].ext, 0.3, 'counter reset: take the reading after the scan');
eq(ai.rssi_weight(-40), 1, '-40 dBm weight 1');
eq(ai.rssi_weight(-70), 0.5, '-70 dBm weight 0.5');
eq(ai.rssi_weight(-95), 0, '-95 dBm weight 0');

const b36 = ai.block_for('5g', 36, 80);

eq(ai.overlap({ freq: 5180, width: 20, center1: 5180 }, b36), 1, 'co-channel');
eq(ai.overlap({ freq: 5260, width: 160, center1: 5250 }, b36), 0.5, 'a 160 neighbour on 52 overlaps 36-48');
eq(ai.overlap({ freq: 5745, width: 80, center1: 5775 }, b36), 0, 'no overlap');

const vht = { bss: { frequency: 5745, signal_mbm: -6100, information_elements: [
	{ type: 0, data: 'Neighbour-X' }, { type: 61, data: chr(149, 5, 0, 0, 0) }, { type: 192, data: chr(1, 155, 0) } ] } };

eq(ai.parse_bss(vht), { freq: 5745, channel: 149, width: 80, center1: 5775, signal: -61.0, ssid: 'Neighbour-X' }, 'VHT80 neighbour');

const v160 = { bss: { frequency: 5180, signal_mbm: -7000, information_elements: [
	{ type: 61, data: chr(36, 5) }, { type: 192, data: chr(1, 42, 50) } ] } };

eq([ ai.parse_bss(v160).width, ai.parse_bss(v160).center1 ], [ 160, 5250 ], 'VHT160 neighbour (ccfs1 = 50)');
eq(ai.parse_bss({ bss: { frequency: 2437, signal_mbm: -5000, information_elements: [ { type: 61, data: chr(6, 7) } ] } }).width, 40, 'HT40- on 2.4 GHz');

eq(ai.parse_calls('0 active channels\n0 active calls\n3 calls processed\n').active, false, 'idle line');
eq(ai.parse_calls('1 active channel\n1 active call\n').active, true, 'a call');
eq(ai.parse_calls('0 active channels\n1 active call\n').active, true, 'a call counted by calls');
eq(ai.parse_calls(null).active, false, 'no asterisk');
eq(ai.parse_calls('Unable to connect to remote asterisk (does /var/run/asterisk/asterisk.ctl exist?)').active, false, 'asterisk not running');
eq(ai.parse_calls('garbage').active, true, 'unreadable counts as busy');

/* ------------------------------------------------------------------ */
section('scorer / planner');

function survey_map() {
	const sv = {};

	for (let f, b in ENV.busy)
		sv[f] = { ext: b, noise: ENV.noise[f] };

	return sv;
}

function plan_for(phy, width, cur, extra) {
	const c = ai.candidates(ctx(phy, width, extra?.ctx));

	return ai.plan({
		blocks: c.blocks, current: ai.block_for('5g', cur, width),
		survey: extra?.survey ?? survey_map(), neighbours: extra?.neighbours ?? ENV.neighbours,
		min_gain: extra?.min_gain ?? 0.2, stay_bonus: extra?.stay_bonus ?? 0.15
	});
}

let pl = plan_for(MT, 80, 36);

ok(pl.proposed, 'busy 36-48: a move is proposed');
ok(pl.proposed.primary >= 149 && pl.proposed.primary <= 161, `to 149-161 (got ${pl.proposed?.primary})`);
eq(pl.proposed.width, 80, 'width unchanged (80)');
ok(match(pl.reason, /^Ch 1(49|53|57|61) has [0-9]+ fewer overlapping networks?, [0-9]+% less outside airtime and [0-9]+ dB less noise\.$/), `reason line: ${pl.reason}`);
ok(!length(filter(pl.ranked, (r) => r.channel >= 52 && r.channel <= 144)), 'no DFS channel ranked');
ok(!length(filter(pl.ranked, (r) => r.width != 80)), 'every ranked block is 80 MHz');

/* never a width change, whatever the width */
for (let w in [ 20, 40, 80 ]) {
	const p = plan_for(MT, w, 36);

	ok(p.proposed && p.proposed.width == w, `@${w}: proposal keeps ${w}`);
	eq(ai.csa_args('phy1', p.proposed).oper_chwidth, w == 80 ? 1 : 0, `@${w}: CSA oper_chwidth`);
	eq(ai.csa_args('phy1', p.proposed).sec_channel, w == 20 ? 0 : p.proposed.sec, `@${w}: CSA sec_channel`);
}

/* blocks of another width given to plan() are dropped */
const mixed = ai.plan({ blocks: [ ai.block_for('5g', 149, 20), ai.block_for('5g', 149, 80) ], current: ai.block_for('5g', 36, 80),
	survey: survey_map(), neighbours: ENV.neighbours });

eq(mixed.proposed.width, 80, 'a 20 MHz block never replaces an 80 MHz radio');

/* hysteresis: a small gain stays put */
const flat = {};

for (let f, b in ENV.busy) flat[f] = { ext: 0.3, noise: -92 };

flat['5745'] = { ext: 0.26, noise: -92 };	/* 149 slightly better */

pl = plan_for(MT, 20, 36, { survey: flat, neighbours: [] });

eq(pl.proposed, null, 'small gain: no move (stay bonus + 20% margin)');

pl = plan_for(MT, 20, 36, { survey: flat, neighbours: [], min_gain: 0.05, stay_bonus: 0 });

eq(pl.proposed?.primary, 149, 'same data, no hysteresis: would move');

/* the current channel left out of the plan: forced proposal */
pl = plan_for(MT, 80, 36, { ctx: { plan: [ 149, 153, 157, 161 ] }, survey: flat, neighbours: [] });

ok(pl.forced && pl.proposed?.primary >= 149, 'current channel not in the plan: forced move into the plan');

/* the planner never proposes a DFS block, even when DFS is empty */
const dfs_quiet = survey_map();

for (let c = 52; c <= 144; c += 4) dfs_quiet['' + ai.chan2freq(c, '5g')] = { ext: 0, noise: -100 };

pl = plan_for(MT, 80, 36, { survey: dfs_quiet });
ok(!(pl.proposed.primary >= 52 && pl.proposed.primary <= 144), 'quiet DFS channels are still never proposed without radar widths');

pl = plan_for(DFSC, 80, 36, { survey: dfs_quiet, ctx: { dfs: true } });
ok(pl.proposed.primary >= 52 && pl.proposed.primary <= 144, 'with radar widths and opt-in they can be');

/* confirmation from samples */
const inp = { blocks: ai.candidates(ctx(MT, 80)).blocks, current: ai.block_for('5g', 36, 80), survey: survey_map(), neighbours: ENV.neighbours };
const p0 = ai.plan(inp);

eq(ai.confirm_samples(inp, p0, [ { freq: 5180, ext: 0.5 }, { freq: 5180, ext: 0.55 }, { freq: 5180, ext: 0.6 } ]), 3, '3 busy samples confirm');
const sv3 = {};

for (let f, b in ENV.busy) sv3[f] = { ext: f == '5180' ? 0.6 : (+f < 5300 ? 0.05 : 0.06), noise: -95 };

const inp2 = { ...inp, survey: sv3, neighbours: [] };
const p1 = ai.plan(inp2);

ok(p1.proposed, 'airtime alone proposes a move');
eq(ai.confirm_samples(inp2, p1, [ { freq: 5180, ext: 0.5 }, { freq: 5180, ext: 0.02 }, { freq: 5180, ext: 0.6 } ]), 1, 'a quiet sample breaks the run');

/* policy */
eq(ai.auto_allowed([ { radio: 'radio1', type: 'move', result: 'ok', t: 1000 } ], 'radio1', 1000 + 86399).allowed, false, 'second automatic move within 24 h refused');
eq(ai.auto_allowed([ { radio: 'radio1', type: 'move', result: 'ok', t: 1000 } ], 'radio1', 1000 + 86400).allowed, true, 'after 24 h allowed');
eq(ai.auto_allowed([ { radio: 'radio1', type: 'move', result: 'failed', t: 1000 } ], 'radio1', 2000).allowed, true, 'a failed switch is not a move');

const steady = {};
const a1 = ai.station_activity({ a: { rx: 0, tx: 0 } }, { a: { rx: 2000000, tx: 10 } }, 60, ai.DEFAULTS, steady);

eq([ a1.stations, a1.busy_sta ], [ 1, 1 ], '2 MB in a minute: busy');

ai.station_activity({ a: { rx: 0, tx: 0 } }, { a: { rx: 200000, tx: 200000 } }, 60, ai.DEFAULTS, steady);
const a2 = ai.station_activity({ a: { rx: 200000, tx: 200000 } }, { a: { rx: 400000, tx: 400000 } }, 60, ai.DEFAULTS, steady);

eq(a2.call_sta, 1, 'steady both-way traffic for 2 minutes: possible call');
eq(ai.clients_busy({ stations: 20, busy_sta: 0, call_sta: 0 }, ai.DEFAULTS, true).reason, 'many_clients', 'nightly: too many clients');
eq(ai.clients_busy({ stations: 20, busy_sta: 0, call_sta: 0 }, ai.DEFAULTS, false).busy, false, 'manual: client count alone does not block');

const w = ai.window_slot({ window_start: '03:00', window_end: '05:00' }, 'seed-a');

ok(w.slot >= 180 && w.slot < 270, `slot inside 03:00-04:30 (${w.slot})`);
eq(ai.window_pos({ start: 1380, end: 60, len: 120 }, 30), 90, 'window across midnight (23:00-01:00, at 00:30)');
eq(ai.window_pos({ start: 1380, end: 60, len: 120 }, 90), null, 'outside after 01:00');
eq(ai.check_settings({ window_start: '3am' }).error, 'window_start', 'bad time rejected');
eq(ai.check_settings({}).enabled, true, 'default on');

/* the ranges: each bound is allowed, a step past it is refused */
for (let k, l in ai.LIMITS) {
	eq([ ai.check_settings({ [k]: l[0] }).error, ai.check_settings({ [k]: l[1] }).error ], [ null, null ], `${k}: ${l[0]} and ${l[1]} allowed`);
	eq([ ai.check_settings({ [k]: l[0] - 0.001 }).error, ai.check_settings({ [k]: l[1] + 0.001 }).error ], [ k, k ], `${k}: outside refused`);
	ok(ai.DEFAULTS[k] >= l[0] && ai.DEFAULTS[k] <= l[1], `${k}: the default is in range`);
}

/* the shipped config states the defaults, active or commented (#option) */
const PKGDIR = `${FX}/../..`;
let nconf = 0;

for (let l in split(fs.readfile(`${PKGDIR}/files/cortex-chanai.config`), '\n')) {
	const m = match(l, /^[ \t]*#?option ([a-z_0-9]+) '([^']*)'$/);

	if (!m) continue;
	nconf++;
	eq(ai.check_settings({ [m[1]]: m[2] })[m[1]], ai.check_settings({})[m[1]], `config: ${m[1]} '${m[2]}' is the default`);
}

ok(nconf >= 10, `config: ${nconf} options checked`);
eq(trim(fs.readfile(`${PKGDIR}/files/cortex-chanai.keep`)), ai.PERSIST, 'keep.d names the persisted history');

/* the facts status sends the UI */
eq([ ai.band_edge('IN'), ai.band_edge('DE'), ai.band_edge(null) ], [ 5875, null, null ], 'band edge by country');
eq(ai.BLOCKS_5G['160'], [ 36, 100, 149 ], 'the 160 MHz block starts');
eq(map([ 2412, 2999, 3000, 5180, 5925, 5930, 5955 ], ai.band_of), [ '2g', '2g', '5g', '5g', '5g', '6g', '6g' ], 'band cut-offs (data.js freqBand)');

/* ------------------------------------------------------------------ */
section('power');

/* the same radio with a country's limits, as nl80211 gives them (wireless-regdb) */
function country(low, high) {
	return { ...MT, freqs: map(MT.freqs, (f) => ({ ...f, max_power: f.freq < 5250 ? low : f.freq > 5700 ? high : 20 })) };
}

const DE = country(23, 14), IN = country(27, 27);

/* ext: how busy 36-48 and 149-161 are with others */
function power_plan(phy, cur, low, high, set) {
	const c = ai.candidates(ctx(phy, 80)), block = ai.block_for('5g', cur, 80), sv = {};

	for (let f in phy.freqs) sv['' + f.freq] = { ext: f.freq < 5500 ? low : high, noise: -92 };

	const input = { blocks: c.blocks, current: block, survey: sv, neighbours: [], power: ai.power_map([ block, ...c.blocks ], phy.freqs, set) };

	return { ...ai.plan(input), input };
}

const to = (p) => p.proposed ? (p.proposed.primary < 100 ? 'low' : 'high') : null;

let q = power_plan(DE, 36, 0.4, 0.1);

eq([ to(q), q.pub_current.power, q.pub_best.power ], [ null, 23, 23 ], 'DE: a quieter 149 with 9 dB less is no reason to leave 36');
eq(q.held, 'Ch 149 is quieter, but this router may send only 14 dBm there, 9 dB less than on ch 36, so it would not reach as far.', 'DE: and it says so');
q = power_plan(DE, 36, 0.9, 0.02);
eq([ to(q), q.held ], [ 'high', null ], 'DE: 36 nearly full and 149 empty is one');
ok(match(q.reason, /88% less outside airtime\. It is that much better although this router may send only 14 dBm there, 9 dB less than on ch 36\.$/), `DE: the reason names the price: ${q.reason}`);
eq(ai.confirm_samples(q.input, q, [ { freq: 5180, ext: 0.9 }, { freq: 5180, ext: 0.4 }, { freq: 5180, ext: 0.9 } ]), 1, 'DE: a sample with less gain does not confirm');
q = power_plan(DE, 149, 0.1, 0.1);
eq([ to(q), q.reason ], [ 'low', 'Ch 36 has 9 dB more power allowed.' ], 'DE: as busy, it goes where it may send more');
eq(to(power_plan(DE, 149, 0.9, 0.02)), null, 'DE: but not to a full channel');
q = power_plan(DE, 36, 0.4, 0.1, 10);
eq([ to(q), q.pub_proposed?.power ], [ 'high', 10 ], 'DE: with 10 dBm typed for the radio the limits make no difference');

for (let cur in [ 36, 149 ]) {
	q = power_plan(IN, cur, cur == 36 ? 0.4 : 0.1, cur == 36 ? 0.1 : 0.4);
	ok(to(q) == (cur == 36 ? 'high' : 'low') && !match(q.reason, /dBm|power/), `IN: from ${cur} to the quieter channel, as before: ${q.reason}`);
	eq([ to(power_plan(IN, cur, 0.1, 0.1)), power_plan(IN, cur, 0.1, 0.1).held ], [ null, null ], `IN: as busy, it stays on ${cur}`);
}
q = power_plan(MT, 36, 0.4, 0.1);
eq([ to(q), q.pub_current.power ], [ 'high', null ], 'a driver that names no power: as before');

/* ------------------------------------------------------------------ */
section('engine');

const T0 = 1764730200;	/* 2025-12-03 02:50 UTC (the fake router runs on UTC) */
const SEED = 'test-seed';

function fake(o) {
	const F = {
		t: T0, phy: o?.phy ?? MT, up: o?.up ?? true, calls: false,
		cur: { freq: 5180, width: 80, center_freq1: 5210, status: 'ENABLED' },
		radio: { name: 'radio1', band: '5g', ifnames: [ 'phy1-ap0' ], phy: 'phy1', uci_channel: o?.uci_channel ?? '36', htmode: 'VHT80', plan: o?.plan ?? [] },
		settings: { window_start: '03:00', window_end: '05:00', ...(o?.settings ?? {}) },
		radios_cfg: o?.radios_cfg ?? {},
		counters: {}, sta: {}, rate: {}, busy: { ...ENV.busy }, neighbours: ENV.neighbours,
		csa_log: [], csa_mode: 'ok', after_csa: null, scans: 0, surveys: 0,
		logs: [], persist_log: [], remember_log: [], req: [], ev: [], status: null, history_writes: 0
	};

	for (let i = 0; i < 5; i++) {
		F.sta[`s${i}`] = { rx: 0, tx: 0 };
		F.rate[`s${i}`] = 1000;	/* bytes/s, idle-ish */
	}

	function ctr(f) {
		F.counters[f] ??= { freq: +f, time: 0, busy: 0, tx: 0, bss_rx: 0, noise: ENV.noise['' + f] ?? -92 };

		return F.counters[f];
	}

	F.advance = function(dt) {
		F.t += dt;

		const c = ctr(F.cur.freq);
		const b = F.busy['' + F.cur.freq] ?? 0.1;

		c.time += dt * 1000;
		c.tx += dt * 1000 * 0.05;
		c.bss_rx += dt * 1000 * 0.05;
		c.busy += dt * 1000 * (b + 0.1);

		for (let k, r in F.rate)
			if (F.sta[k]) { F.sta[k].rx += r * dt; F.sta[k].tx += r * dt; }
	};

	F.env = {
		now: () => F.t,
		localtime: (t) => gmtime(t),
		seed: () => SEED,
		log: (m) => { push(F.logs, m); },
		config: () => ({ settings: F.settings, radios: F.radios_cfg }),
		radios: () => [ { ...F.radio, up: F.up, cac: F.cac } ],
		phy: (r) => F.phy,
		iface_state: (r) => F.up ? { status: F.cur.status, freq: F.cur.freq, width: F.cur.width, center_freq1: F.cur.center_freq1, beacon_int: 100, stations: { ...F.sta } } : null,
		survey: (r) => { F.surveys++; return map(values(F.counters), (c) => ({ ...c })); },
		scan: function(r, freqs) {
			F.scans++;
			F.scan_freqs = freqs;

			for (let f in freqs) {
				if (f == F.cur.freq) continue;

				const c = ctr(f);

				c.time += 60;
				c.busy += 60 * (F.busy['' + f] ?? 0.1);
			}

			return { ok: true, bss: F.neighbours };
		},
		calls: () => ({ active: F.calls, known: true }),
		csa: function(r, args) {
			push(F.csa_log, { t: F.t, ...args });

			if (F.csa_mode == 'refuse') return { ok: false, error: 'Not supported' };

			if (F.csa_mode != 'stuck') {
				F.cur.freq = args.frequency;
				F.cur.center_freq1 = args.center_freq1;
			}

			F.after_csa?.(args);

			return { ok: true };
		},
		remember: (r, ch) => { push(F.remember_log, { t: F.t, ch: ch }); return { ok: true }; },
		persist_history: () => { push(F.persist_log, { t: F.t }); return true; },
		events: () => { const e = F.ev; F.ev = []; return e; },
		requests: () => { const q = F.req; F.req = []; return q; },
		write_status: (s) => { F.status = s; },
		write_history: (h) => { F.history_writes++; },
		write_state: (s) => null
	};

	F.eng = engine.create(F.env, null);

	F.run_until = function(t) {
		while (F.t < t) {
			const dt = F.eng.tick();

			F.advance(min(dt, max(1, t - F.t)));
		}
	};

	F.hist = () => F.eng.state.history;
	F.rs = () => F.status.radios[0];

	return F;
}

function hist_of(F, type_, result) {
	return filter(F.hist(), (e) => e.type == type_ && (result == null || e.result == result));
}

const MIDNIGHT = T0 - (2 * 3600 + 50 * 60);
const slot = MIDNIGHT + ai.window_slot({ window_start: '03:00', window_end: '05:00' }, SEED).slot * 60;

/* a disabled radio: nothing at all */
let F = fake({ up: false });

F.run_until(T0 + 3 * 3600);
eq([ F.surveys, F.scans, length(F.csa_log) ], [ 0, 0, 0 ], 'radio down: no survey, scan or switch');
eq(F.rs().state, 'disabled', 'state disabled');

/* passive sampling before the window: survey only, never a scan */
F = fake();
F.run_until(T0 + 5 * 60);
ok(F.surveys >= 5 && F.scans == 0, `passive: ${F.surveys} surveys, no scan`);
ok(F.rs().ext_busy > 0.4, `current channel external busy ${F.rs().ext_busy}`);
eq(F.rs().dfs.reason, 'no_radar_detection', 'status: DFS not available, reason');
eq(F.rs().width160.available, false, 'status: no 160');
ok(!length(filter(F.rs().channels, (c) => c.usable && c.dfs)), 'status: no usable DFS chip');
eq([ F.rs().busy, F.rs().band_edge ], [ false, 5875 ], 'status: not busy; the IN band edge');
eq([ F.status.default_2g, F.status.blocks_5g ], [ ai.DEFAULT_2G, ai.BLOCKS_5G ], 'status: the 2.4 GHz channels and the 5 GHz blocks');

/* the nightly run: scan, plan, CSA, post-checks, ok */
F = fake({ settings: { remember_channel: '1' } });
F.run_until(slot + 3600);
eq(F.scans, 1, 'one scan in the window');
eq(length(F.csa_log), 1, 'one channel switch');

const csa = F.csa_log[0];

eq([ csa.phy, csa.csa_count, csa.oper_chwidth, csa.center_freq2 ], [ 'phy1', 10, 1, 0 ], 'switch_channel args: phy, csa_count 10, 80 MHz, no seg1');
ok(csa.frequency >= 5745 && csa.frequency <= 5805 && csa.center_freq1 == 5775, `to 149-161, centre 155 (${csa.frequency}/${csa.center_freq1})`);
ok(csa.t >= slot && csa.t < slot + 600, 'at the router\'s slot');
eq(length(hist_of(F, 'move', 'ok')), 1, 'history: move ok');
eq(hist_of(F, 'move', 'ok')[0].trigger, 'nightly', 'trigger nightly');
eq(hist_of(F, 'move', 'ok')[0].to.width, 80, 'history: width unchanged');
eq(length(F.remember_log), 1, 'remember channel written once');
eq(F.remember_log[0].ch, ai.freq2chan(csa.frequency), 'remembered the new channel');
ok(length(F.persist_log) >= 1, 'history persisted');

let flash = sort([ ...map(F.persist_log, (x) => x.t), ...map(F.remember_log, (x) => x.t) ], (a, b) => a - b);

for (let i = 1; i < length(flash); i++)
	ok(flash[i] - flash[i - 1] >= 600, `flash writes ${flash[i] - flash[i - 1]} s apart`);

/* the next night: the gain holds again, but the next automatic move waits 24 h */
F.busy['5745'] = 0.7; F.busy['5765'] = 0.7; F.busy['5785'] = 0.7; F.busy['5805'] = 0.7;
F.busy['5180'] = 0.02; F.busy['5200'] = 0.02; F.busy['5220'] = 0.02; F.busy['5240'] = 0.02;
F.neighbours = [];

const moved_at = hist_of(F, 'move', 'ok')[0].t;

/* a manual move the same day resets the clock for automatic ones */
F.run_until(slot + 7 * 3600);
push(F.req, { id: 'm1', cmd: 'optimize', radio: 'radio1' });
F.run_until(F.t + 5);

const mp = F.rs().plan;

ok(mp && mp.proposed.channel <= 48, `manual optimize proposes 36-48 (${mp?.proposed?.channel})`);
eq(length(F.csa_log), 1, 'manual run only proposes');
push(F.req, { id: 'm2', cmd: 'apply', radio: 'radio1', plan_id: mp.id });
F.run_until(F.t + 400);
eq(length(F.csa_log), 2, 'manual apply switched');
eq(length(hist_of(F, 'move', 'ok')), 2, 'manual move ok');

const manual_t = F.t;

F.busy['5180'] = 0.7; F.busy['5200'] = 0.7; F.busy['5220'] = 0.7; F.busy['5240'] = 0.7;
F.busy['5745'] = 0.02; F.busy['5765'] = 0.02; F.busy['5785'] = 0.02; F.busy['5805'] = 0.02;
F.run_until(slot + 86400 + 3 * 3600);
eq(length(F.csa_log), 2, 'night 2: no automatic move within 24 h of the last move');
ok(length(filter(F.hist(), (e) => e.result == 'skipped' && e.reason == 'daily_limit')) == 1, 'night 2: skipped, daily_limit');

/* a night later the limit has passed */
F.run_until(slot + 2 * 86400 + 3600);
eq(length(F.csa_log), 3, 'night 3: moves again');
ok(F.csa_log[2].t - manual_t >= 86400, 'at least 24 h after the last move');

/* an active call: nightly run waits, nothing is scanned or switched */
F = fake();
F.calls = true;
F.run_until(slot + 30 * 60);
eq([ F.scans, length(F.csa_log) ], [ 0, 0 ], 'call active: no scan, no switch');
eq(F.rs().state, 'deferred', 'state deferred');
eq(F.rs().reason, 'call_active', 'reason call_active');
F.calls = false;
F.run_until(slot + 60 * 60);
eq(F.scans, 1, 'call over: the retry scans');
eq(length(F.csa_log), 1, 'and moves');

/* a call that never ends: skipped at the window end */
F = fake();
F.calls = true;
F.run_until(slot + 3 * 3600);
eq(length(filter(F.hist(), (e) => e.result == 'skipped' && e.reason == 'call_active')), 1, 'window over: skipped (call_active)');

/* manual optimize and apply refuse during a call, even forced */
F = fake();
F.run_until(T0 + 5 * 60);
F.calls = true;
eq(F.eng.request({ cmd: 'optimize', radio: 'radio1', force: true }).error, 'call_active', 'optimize refused during a call (force too)');
F.calls = false;
F.eng.request({ cmd: 'optimize', radio: 'radio1' });

const mp2 = F.eng.state.radios.radio1.plan;

ok(mp2, 'manual plan made');
F.calls = true;
eq(F.eng.request({ cmd: 'apply', radio: 'radio1', plan_id: mp2.id, force: true }).error, 'call_active', 'apply refused during a call (force too)');
eq(length(F.csa_log), 0, 'no switch during a call');

/* busy clients: nightly waits; manual can be forced */
F = fake();
F.rate.s0 = 50000;	/* 3 MB a minute */
F.run_until(slot + 30 * 60);
eq([ F.scans, F.rs().reason ], [ 0, 'clients_busy' ], 'busy client: nightly deferred');
eq(F.eng.request({ cmd: 'optimize', radio: 'radio1' }).error, 'clients_busy', 'manual: busy refused');
ok(F.eng.request({ cmd: 'optimize', radio: 'radio1', force: true }).ok, 'manual: forced');

/* a possible call (steady both-way traffic) defers too */
F = fake();
F.rate.s1 = 4000;	/* 240 KB/min each way */
F.run_until(slot + 20 * 60);
eq([ F.scans, F.rs().reason ], [ 0, 'possible_call' ], 'steady traffic: deferred (possible_call)');

/* post-check fails: devices did not follow -> rollback */
F = fake();
F.after_csa = (args) => { if (args.frequency != 5180) { delete F.sta.s0; delete F.sta.s1; delete F.sta.s2; } };
F.run_until(slot + 3600);
eq(length(F.csa_log), 2, 'switched and switched back');
eq(F.csa_log[1].frequency, 5180, 'rollback to 36');
eq(F.csa_log[1].center_freq1, 5210, 'rollback keeps the 36-48 block');
eq(F.csa_log[1].oper_chwidth, 1, 'rollback keeps the width');
eq(F.cur.freq, 5180, 'back on 36');
eq(length(hist_of(F, 'move', 'rolled_back')), 1, 'history: rolled_back');
eq(hist_of(F, 'move', 'rolled_back')[0].reason, '2 of 5 devices stayed', 'rollback reason');
eq(length(filter(F.hist(), (e) => e.trigger == 'rollback' && e.result == 'ok')), 1, 'history: rollback ok');

/* post-check fails late: hostapd not ENABLED at +5 min */
F = fake();
F.after_csa = (args) => { if (args.frequency != 5180) F.drop_at = F.t + 200; };
const orig_adv = F.advance;
F.advance = function(dt) { orig_adv(dt); if (F.drop_at && F.t >= F.drop_at && F.cur.freq != 5180) F.cur.status = 'DISABLED'; };
F.run_until(slot + 3600);
eq(length(F.csa_log), 2, 'late failure: rolled back');
ok(match(hist_of(F, 'move', 'rolled_back')[0]?.reason ?? '', /^hostapd/), 'reason: hostapd state');

/* CSA that never completes: failed, nothing to roll back */
F = fake();
F.csa_mode = 'stuck';
F.run_until(slot + 3600);
eq(length(F.csa_log), 1, 'stuck switch: one CSA, no rollback');
eq(hist_of(F, 'move', 'failed')[0]?.reason, 'the channel switch did not complete', 'history: failed');

/* hostapd refuses the CSA */
F = fake();
F.csa_mode = 'refuse';
F.run_until(slot + 3600);
eq(hist_of(F, 'move', 'failed')[0]?.reason, 'Not supported', 'refused switch logged');

/* nightly_apply off: only a proposal */
F = fake({ settings: { nightly_apply: '0' } });
F.run_until(slot + 3600);
eq([ F.scans, length(F.csa_log) ], [ 1, 0 ], 'nightly_apply 0: scan, no switch');
ok(F.rs().plan?.proposed?.channel >= 149, 'proposal waits for the user');
F.eng.request({ cmd: 'dismiss', radio: 'radio1', plan_id: F.rs().plan.id });
F.run_until(F.t + 61);
eq([ F.rs().plan, F.rs().state ], [ null, 'idle' ], 'dismissed');

/* a nightly proposal waits for the user for 24 h, a manual one 2 h */
F = fake({ settings: { nightly_apply: '0' } });
F.run_until(slot + 600);
ok(F.rs().plan, 'proposal made');
eq(F.rs().plan.expires - F.rs().plan.created, ai.NIGHT_PLAN_TTL, 'nightly proposal lasts 24 h');
eq(F.eng.request({ cmd: 'apply', radio: 'radio1', plan_id: 'radio1-0' }).error, 'no_plan', 'apply with a wrong plan id refused');
F.run_until(slot + 9 * 3600);
ok(F.rs().plan && F.rs().state == 'proposed', 'nightly proposal still there at breakfast');

const late = F.rs().plan.id;

F.cur.freq = 5200;	/* the user moved the radio meanwhile */
F.run_until(F.t + 61);
eq(F.eng.request({ cmd: 'apply', radio: 'radio1', plan_id: late }).error, 'stale_plan', 'a late apply on a moved radio is refused');
F.cur.freq = 5180;
F.run_until(slot + ai.NIGHT_PLAN_TTL + 900);
eq([ F.rs().plan?.id == late ? late : null, length(F.csa_log) ], [ null, 0 ], 'expired after 24 h; nothing switched');

F = fake();
F.run_until(T0 + 5 * 60);
F.eng.request({ cmd: 'optimize', radio: 'radio1', force: true });
F.run_until(F.t + 120);
ok(F.rs().plan, 'manual proposal');
eq(F.rs().plan.expires - F.rs().plan.created, ai.PLAN_TTL, 'manual proposal lasts 2 h');
F.run_until(F.t + ai.PLAN_TTL + 120);
eq([ F.rs().plan, F.rs().state ], [ null, 'idle' ], 'expired manual proposal cleared');

/* radio excluded / Channel AI off / nightly off */
F = fake({ radios_cfg: { radio1: { enabled: '0' } } });
F.run_until(slot + 3600);
eq([ F.surveys, F.scans, F.rs().state ], [ 0, 0, 'excluded' ], 'excluded radio untouched');

/* a radio that also runs a station (a WiFi uplink) follows its channel:
   left out, said so, and a manual run is refused */
F = fake();
F.radio.sta = true;
F.run_until(slot + 3600);
eq([ F.surveys, F.scans, length(F.csa_log), F.rs().state, F.rs().uplink ], [ 0, 0, 0, 'excluded', true ], 'uplink radio untouched');
F.eng.request({ cmd: 'optimize', radio: 'radio1', force: true });
F.run_until(F.t + 120);
eq([ F.scans, F.rs().last_request?.error ], [ 0, 'radio_excluded' ], 'uplink radio: Optimize Now refused');
F = fake();
F.run_until(T0 + 60);
eq(F.rs().uplink, false, 'no uplink: uplink false');

F = fake({ settings: { enabled: '0' } });
F.run_until(slot + 3600);
eq([ F.scans, length(F.csa_log) ], [ 0, 0 ], 'Channel AI off: nothing');

F = fake({ settings: { nightly: '0' } });
F.run_until(slot + 3600);
eq(F.scans, 0, 'nightly off: no scan');

/* the channel plan is honoured end to end */
F = fake({ plan: [ 36, 40, 44, 48 ] });
F.run_until(slot + 3600);
eq(length(F.csa_log), 0, 'plan 36-48 only: no move out of it');

/* history is persisted at most once per run and never twice in 600 s */
F = fake();
F.run_until(T0 + 5 * 60);
for (let i = 0; i < 5; i++) {
	F.eng.request({ cmd: 'optimize', radio: 'radio1', force: true });
	F.run_until(F.t + 61);
}
flash = map(F.persist_log, (x) => x.t);
ok(length(flash) >= 1 && length(flash) <= 2, `5 runs in 5 minutes: ${length(flash)} flash write(s)`);
for (let i = 1; i < length(flash); i++)
	ok(flash[i] - flash[i - 1] >= 600, 'persist spacing');

/* no remember without the setting, or when the channel is auto */
F = fake();
F.run_until(slot + 3600);
eq(length(F.remember_log), 0, 'remember_channel 0: wireless untouched');

/* a radar event bans the channel for 30 minutes */
F = fake();
F.run_until(T0 + 120);
push(F.ev, { type: 'radar', ifname: 'phy1-ap0', freq: 5745, t: F.t });
F.run_until(T0 + 240);
eq(length(hist_of(F, 'radar')), 1, 'radar event in history');
ok(!length(filter(F.rs().channels, (c) => c.channel == 149 && c.usable)), '149 banned after radar');

/* an outside channel change is logged, not fought */
F = fake();
F.run_until(T0 + 120);
F.cur.freq = 5200;
F.run_until(T0 + 240);
eq(hist_of(F, 'external')[0]?.to?.channel, 40, 'external change logged');
eq(length(F.csa_log), 0, 'and not reverted');

/* the 2.4 GHz radio keeps 1/6/11 and its width */
F = fake({ phy: P2G });
F.radio.band = '2g';
F.radio.htmode = 'HT20';
F.cur = { freq: 2412, width: 20, center_freq1: 2412, status: 'ENABLED' };
F.busy = { '2412': 0.7, '2417': 0.6, '2422': 0.6, '2437': 0.05, '2462': 0.3 };
F.neighbours = [ { freq: 2412, width: 20, center1: 2412, signal: -50 } ];
F.run_until(slot + 3600);
eq(length(F.csa_log), 1, '2.4 GHz: one move');
eq([ F.csa_log[0].frequency, F.csa_log[0].oper_chwidth, F.csa_log[0].sec_channel ], [ 2437, 0, 0 ], '2.4 GHz: to 6, still 20 MHz');
ok(!length(filter(F.scan_freqs, (f) => f > 3000)), '2.4 GHz scan stays in band');

/* a call that starts after a move: the switch-back waits for it */
F = fake();
F.after_csa = (args) => {
	if (args.frequency != 5180) {
		F.calls = true;
		delete F.sta.s0; delete F.sta.s1; delete F.sta.s2;
	}
};
F.run_until(slot + 600);
eq(length(F.csa_log), 1, 'moved; the post-check failed during a call: no switch-back yet');
eq([ F.rs().state, F.rs().reason, F.rs().job?.stage ], [ 'rollback', 'call_active', 'rollback_pending' ], 'status: switch-back waits for the call');
eq(F.rs().busy, true, 'status: busy while the switch-back waits');
eq(length(hist_of(F, 'move', 'deferred')), 1, 'history: switch-back deferred (once)');
eq(hist_of(F, 'move', 'deferred')[0].reason, 'call_active', 'deferred because of the call');
eq(length(hist_of(F, 'move', 'rolled_back')), 0, 'not rolled back during the call');
F.run_until(F.t + 1800);
eq(length(F.csa_log), 1, 'half an hour of call: still no channel switch');
F.calls = false;
F.run_until(F.t + 120);
eq(length(F.csa_log), 2, 'call over: switched back');
eq(F.csa_log[1].frequency, 5180, 'back to 36');
eq(length(hist_of(F, 'move', 'rolled_back')), 1, 'history: rolled_back after the call');
eq(hist_of(F, 'move', 'rolled_back')[0].reason, '2 of 5 devices stayed', 'with the original reason');
eq(length(filter(F.hist(), (e) => e.trigger == 'rollback' && e.result == 'ok')), 1, 'rollback ok');

/* busy devices delay a switch-back for at most 30 minutes */
F = fake();
F.after_csa = (args) => {
	if (args.frequency != 5180) {
		delete F.sta.s0; delete F.sta.s1; delete F.sta.s2;
		F.rate.s3 = 50000;	/* 3 MB a minute */
	}
};
F.run_until(slot + 600);
eq([ length(F.csa_log), F.rs().reason ], [ 1, 'clients_busy' ], 'busy device: switch-back waits');
F.run_until(slot + 600 + ai.ROLLBACK_SOFT_MAX + 120);
eq(length(F.csa_log), 2, 'but not longer than 30 minutes');

/* flash: one history write per run, after it ends */
F = fake({ settings: { remember_channel: '1' } });
F.run_until(slot + 3600);

const mv = hist_of(F, 'move', 'ok')[0];

eq(length(F.persist_log), 1, 'nightly run with a move: one history write');
eq(length(F.remember_log), 1, 'and one remembered channel');
ok(mv && F.persist_log[0].t >= mv.t, 'history written after the run ended (post-checks done)');
ok(absf(F.persist_log[0].t - F.remember_log[0].t) >= 600, 'the two writes 600 s apart');

/* radar and outside changes reach flash too */
F = fake();
F.run_until(T0 + 120);
push(F.ev, { type: 'radar', ifname: 'phy1-ap0', freq: 5745, t: F.t });
F.run_until(T0 + 1500);
eq(length(F.persist_log), 1, 'a radar event is persisted');
push(F.ev, { type: 'radar', ifname: 'phy1-ap0', freq: 5745, t: F.t });
F.run_until(F.t + 1500);
eq(length(F.persist_log), 1, 'a second one the same day waits');
F.run_until(F.persist_log[0].t + ai.HISTORY_GAP + 120);
eq(length(F.persist_log), 2, 'and goes out after a day');

/* the sample ring stays small */
F = fake();
F.run_until(T0 + 4 * 3600);
ok(length(F.eng.state.radios.radio1.samples) <= ai.SAMPLE_RING && ai.SAMPLE_RING <= 120, `sample ring ${length(F.eng.state.radios.radio1.samples)}`);
eq(length(F.rs().samples), 60, 'status: the last 60 minutes');

/* a radio that cannot scan while it beacons (no NL80211_FEATURE_AP_SCAN) */
F = fake({ phy: { ...MT, ap_scan: false } });
F.run_until(slot + 3600);
eq([ F.scans, length(F.csa_log), length(F.persist_log) ], [ 0, 0, 0 ], 'no AP_SCAN: no scan, no switch, no flash write');
eq(F.rs().scan, { supported: false, reason: 'no_ap_scan', detail: null }, 'status: scan unsupported');
eq(F.eng.request({ cmd: 'optimize', radio: 'radio1', force: true }).error, 'scan_unsupported', 'Optimize Now: scan_unsupported');
eq(F.scans, 0, 'still no scan');

/* the kernel refuses the scan as unsupported: tried once, then not again */
F = fake();
F.env.scan = function(r, freqs) { F.scans++; return { ok: false, error: 'scan refused: Operation not supported', unsupported: true, bss: [] }; };
F.run_until(slot + 3600);
eq(F.scans, 1, 'refused scan: tried once');
eq(F.rs().scan.reason, 'refused', 'status: refused');
eq(length(hist_of(F, 'scan', 'failed')), 1, 'logged once (RAM)');
F.run_until(slot + 2 * 86400 + 3600);
eq(F.scans, 1, 'not tried again on later nights');
eq(length(F.persist_log), 0, 'and no flash write for it');
eq(F.eng.request({ cmd: 'optimize', radio: 'radio1' }).error, 'scan_unsupported', 'Optimize Now refused without a scan');

/* a radio that is off: no sampling, but its phy limits are reported */
F = fake({ up: false });
F.run_until(T0 + 600);
eq(F.surveys, 0, 'off: no survey');
eq([ F.rs().state, F.rs().width, F.rs().dfs?.reason ], [ 'disabled', 80, 'no_radar_detection' ], 'off: DFS known from the phy');
eq(F.rs().width160?.reasons, [ 'no_radar_detection', 'not_verified' ], 'off: 160 MHz reasons');
eq(map(filter(F.rs().channels ?? [], (c) => c.usable), (c) => c.channel), [ 36, 40, 44, 48, 149, 153, 157, 161 ], 'off: channels at the configured width');

/* power, on the whole way: Germany stays and says why, India moves */
for (let cc, phy in { DE: DE, IN: IN }) {
	F = fake({ phy: phy });
	F.neighbours = [];
	for (let f in phy.freqs) F.busy['' + f.freq] = f.freq < 5500 ? 0.4 : 0.1;
	F.run_until(slot + 3600);
	eq([ F.scans > 0, length(F.csa_log) ], [ true, cc == 'DE' ? 0 : 1 ], `${cc}: ${cc == 'DE' ? 'no move to a much weaker channel' : 'a move'}`);

	const why = F.rs().last_run.reason, said = filter(F.hist(), (e) => e.type == 'scan')[0]?.reason;

	ok(!!match(why, /9 dB less than on ch 36/) == (cc == 'DE'), `${cc}: the page gets the reason: ${why}`);
	if (cc == 'DE') eq(said, why, 'DE: and the history');
}

/* ------------------------------------------------------------------ */
section('160 MHz');

/* the MT7916 with the WiFi rules for India of 2026-12-31: 160 MHz on 36-64 and
 * 100-128, radar detection at every width */
const NEW160 = { ...R160, dfs_region: 2, tested: [ 160 ], ap_scan: true,
	freqs: map(R160.freqs, (f) => ({ ...f, no_ir: false, no_160mhz: f.freq > 5640 })) };
const on160 = (o) => {
	const f = fake({ phy: NEW160, ...(o ?? {}) });

	f.radio.htmode = 'HE160';
	f.cur = { freq: 5180, width: 160, center_freq1: 5250, status: 'ENABLED' };

	return f;
};
const use = (F) => map(filter(F.rs().channels ?? [], (c) => c.usable), (c) => c.channel);

/* at 80 MHz nothing changes: no channel with radar detection */
F = fake({ phy: NEW160 });
F.run_until(T0 + 60);
eq(use(F), [ 36, 40, 44, 48, 149, 153, 157, 161 ], '80 MHz: the channels as before');
eq([ F.rs().dfs.available, F.rs().dfs.reason, F.rs().width160.blocks ], [ false, 'off', [ '36-64', '100-128' ] ], 'and 160 MHz is offered');
F = fake({ phy: { ...NEW160, tested: [] } });
F.run_until(T0 + 60);
eq([ F.rs().width160.available, F.rs().width160.reasons ], [ false, [ 'not_verified' ] ], 'not tested: not offered');

/* at 160 MHz: no scan (it would stop the radar detection) and no move */
F = on160();
F.run_until(slot + 3600);
eq([ F.scans, length(F.csa_log), length(hist_of(F, 'move')) ], [ 0, 0, 0 ], 'on a channel with radar detection: no scan, no switch in the night');
eq(use(F), [ 36, 40, 44, 48, 52, 56, 60, 64, 100, 104, 108, 112, 116, 120, 124, 128 ], 'the channels 160 MHz may use');
eq([ F.rs().dfs.available, F.rs().scan.reason ], [ true, 'radar_channel' ], 'status says why it does not scan');
eq(F.eng.request({ cmd: 'optimize', radio: 'radio1', force: true }).error, 'radar_channel', 'Optimize Now: the same reason');

/* the minute before WiFi starts */
F = on160();
F.cac = { channel: 36, freq: 5180, seconds: 60, left: 50 };
let wait = F.eng.tick();
eq([ F.rs().state, F.rs().up, F.rs().channel, F.rs().width, F.rs().cac ], [ 'cac', true, 36, 160, { channel: 36, seconds: 60, left: 50, until: F.t + 50 } ], 'listening: how long it still takes');
ok(wait <= 15, `and looked at again soon (${wait} s)`);
eq([ F.surveys, F.scans ], [ 0, 0 ], 'no survey, no scan meanwhile');
eq(F.eng.request({ cmd: 'optimize', radio: 'radio1', force: true }).error, 'radar_wait', 'Optimize Now has to wait');
F.t += 20; F.cac.left = 30; F.eng.tick();
eq(length(filter(F.logs, (l) => match(l, /60 seconds of listening/))), 1, 'one line in the log');
F.t += 31; F.cac = null; F.eng.tick();
eq([ F.rs().state, F.rs().cac, F.rs().channel ], [ 'idle', null, 36 ], 'WiFi has started');

/* radar: hostapd closes the channels, goes elsewhere and listens there first */
F = on160();
F.run_until(T0 + 60);
push(F.ev, { type: 'radar', ifname: 'phy1-ap0', freq: 5180, width: 160, t: F.t });
F.cur.status = 'DFS';
const tr = F.t;
wait = F.eng.tick();
eq(F.rs().radar, { t: tr, channels: '52-64', from: { channel: 36, width: 160 }, to: null, until: tr + 1800 }, 'radar: on which channels, and for how long they are closed');
ok(wait <= 3, 'looked at again at once');
eq(use(F), [ 100, 104, 108, 112, 116, 120, 124, 128 ], 'the whole block is closed');
ok(!F.eng.state.radios.radio1.banned['36'] && F.eng.state.radios.radio1.banned['52'], '36 to 48 have no radar detection: at 80 MHz they stay open');
F.cac = { channel: 100, freq: 5500, seconds: 60, left: 60 };
F.advance(3); F.eng.tick();
eq([ F.rs().state, F.rs().channel, F.rs().radar.to ], [ 'cac', 100, null ], 'and listens on the next one');
F.cac = null; F.cur = { freq: 5500, width: 160, center_freq1: 5570, status: 'ENABLED' };
F.advance(61); F.eng.tick();
eq([ F.rs().state, F.rs().channel, F.rs().radar.to ], [ 'idle', 100, { channel: 100, width: 160 } ], 'WiFi is on again there');
eq(map(hist_of(F, 'radar'), (e) => [ e.result, e.from?.channel, e.to.channel ]), [ [ 'detected', null, 36 ], [ 'ok', 36, 100 ] ], 'history: heard, and moved, each once');
eq(length(hist_of(F, 'external')), 0, 'not taken for a change somebody made');
eq(filter(F.logs, (l) => match(l, /radar/)), [
	'radio1: radar heard on channel 52-64, WiFi was on channel 36 at 160 MHz and has to leave; closed for 30 minutes',
	'radio1: WiFi starts on channel 100 after 60 seconds of listening for radar',
	'radio1: after the radar WiFi is on channel 100 at 160 MHz' ], 'the log says it in three lines');

/* again, and no 160 MHz is left: narrower, on the same channel number */
push(F.ev, { type: 'radar', ifname: 'phy1-ap0', freq: 5500, width: 160, t: F.t });
F.cur = { freq: 5180, width: 80, center_freq1: 5210, status: 'ENABLED' };
F.eng.tick();
eq(F.rs().radar.to, { channel: 36, width: 80 }, 'the second radar: 80 MHz on a channel without radar detection');
F.run_until(F.t + 600);
eq(length(hist_of(F, 'radar', 'ok')), 2, 'and that is all');

/* also with Channel AI off */
F = on160({ settings: { enabled: '0' } });
F.run_until(T0 + 60);
push(F.ev, { type: 'radar', ifname: 'phy1-ap0', freq: 5180, width: 160, t: F.t });
F.cur = { freq: 5180, width: 80, center_freq1: 5210, status: 'ENABLED' };
F.run_until(F.t + 120);
eq(F.rs().radar.to, { channel: 36, width: 80 }, 'Channel AI off: a radar is still seen, also when only the width changed');
eq([ F.surveys, F.scans ], [ 0, 0 ], 'and nothing else is done');

/* a radio that never comes back is not asked for ever */
F = on160();
F.run_until(T0 + 60);
push(F.ev, { type: 'radar', ifname: 'phy1-ap0', freq: 5180, width: 160, t: F.t });
F.cur.status = 'DFS';
F.run_until(F.t + 700);
ok(!F.eng.state.radios.radio1.radar.waiting, 'after ten minutes it stops looking every few seconds');

printf('%d passed, %d failed\n', passed, failed);
exit(failed ? 1 : 0);
