#!/usr/bin/ucode -S
// cortex-chanai: Channel AI for the Cortex UI.
//
//   cortex-chanai daemon              the sampler and scheduler (procd)
//   cortex-chanai status              print the status the daemon wrote
//   cortex-chanai optimize RADIO [--force 1]
//   cortex-chanai apply RADIO PLAN_ID [--force 1]
//   cortex-chanai dismiss RADIO PLAN_ID
//   cortex-chanai trial RADIO MHZ|off  a width whose test this WiFi chip has not
//                                     passed, for that test, until the next restart
//
// The daemon samples the current channel of every running radio once a
// minute (nl80211 survey and station counters, in-process), listens for
// radar and channel-switch events on nl80211 (no hostapd subscription,
// which would make hostapd notify every probe request), runs the nightly
// optimisation
// in the window and the "Optimize now" requests rpcd drops into
// /var/run/cortex-chanai/req/, and moves channels only by CSA.
// RAM: /var/run/cortex-chanai/{status,history,state}.json.
// Flash: the store "chanai" (KEEPER) and, with "Remember channel",
// wireless.<radio>.channel; together at most once per 10 minutes.
// Test options: --tested FILE, --run DIR, --persist FILE, --keeper COMMAND, --sysfs DIR (/sys/class/ieee80211).
// Licensed under the GNU General Public License v2.0 only.
'use strict';

import * as fs from 'fs';
import * as uloop from 'uloop';
import * as libubus from 'ubus';
import * as ai from 'cortex.chanai';
import * as sys from 'cortex.chanai.sys';
import * as engine from 'cortex.chanai.engine';

const opt = { run: sys.RUN, persist: sys.PERSIST, keeper: sys.KEEPER };
const args = [];

for (let i = 0; i < length(ARGV); i++) {
	const a = ARGV[i];

	if (substr(a, 0, 2) == '--')
		opt[replace(substr(a, 2), '-', '_')] = ARGV[++i];
	else
		push(args, a);
}

function out(v) {
	print(sprintf('%J\n', v));
}

function request(cmd, radio, plan_id) {
	if (!match(radio ?? '', /^[A-Za-z0-9_]+$/))
		return { ok: false, error: 'bad radio name' };

	const id = sprintf('%d-%d', time(), int(clock(true)[1] / 1000) % 1000000);
	const r = { id: id, cmd: cmd, radio: radio, plan_id: plan_id, force: opt.force == '1', t: time() };

	fs.mkdir(opt.run);
	fs.mkdir(`${opt.run}/req`);

	if (!sys.write_atomic(`${opt.run}/req/${id}.json`, sprintf('%J', r)))
		return { ok: false, error: 'cannot queue the request' };

	return { ok: true, queued: true, id: id };
}

function daemon() {
	uloop.init();

	const ubus = libubus.connect();

	if (!ubus) {
		warn('cortex-chanai: no ubus\n');
		exit(1);
	}

	const queue = [];
	const env = sys.create({ ubus: ubus, run: opt.run, persist: opt.persist, keeper: split(opt.keeper, ' '), events: queue, sysfs: opt.sysfs, tested: opt.tested });
	const st = sys.read_json(`${opt.run}/state.json`);
	const eng = engine.create(env, type(st) == 'object' ? st : null);

	/* history: the RAM copy survives a daemon restart, the store a reboot */
	let h = sys.read_json(`${opt.run}/history.json`);

	if (type(h) != 'array') {
		system([ ...split(opt.keeper, ' '), 'load', '--run', opt.run, '--persist', opt.persist ], 30000);
		h = sys.read_json(`${opt.run}/history.json`);
	}

	eng.load_history(h);

	let timer;

	/* radar and channel-switch events from nl80211 (mlme group), in
	 * process; a radar event wakes the tick at once */
	const nll = sys.listen(queue, () => timer?.set(100));

	if (!nll)
		warn('cortex-chanai: no nl80211 event listener; radar events are not seen\n');

	function tick() {
		let wait = 60;

		try {
			wait = eng.tick();
		}
		catch (e) {
			warn(`cortex-chanai: ${e}\n${e.stacktrace?.[0]?.context ?? ''}\n`);
		}

		timer.set(wait * 1000);
	}

	timer = uloop.timer(1000, tick);

	/* rpcd wakes us after queueing a request */
	ubus.listener('cortex.chanai.wake', () => timer.set(100));

	uloop.run();
}

/* only for whoever tests: no page and no rpcd method switches this on */
function trial(radio, width) {
	const ubus = libubus.connect();
	const env = ubus ? sys.create({ ubus: ubus, run: opt.run, sysfs: opt.sysfs, tested: opt.tested }) : null;
	const r = filter(env?.radios() ?? [], (x) => x.name == radio)[0];
	const chip = r ? sys.chip_of(r.phy, opt.sysfs) : null;
	const file = `${opt.run}/${ai.TRIAL}`;

	if (!chip)
		return { ok: false, error: 'this radio was not found, or its chip is not known' };
	if (width != 'off' && width != '160')
		return { ok: false, error: 'the width is 160 or off' };

	if (width == 'off')
		fs.unlink(file);
	else if (!sys.write_atomic(file, `${chip} ${width}\n`))
		return { ok: false, error: `cannot write ${file}` };

	request('recheck', radio);
	ubus.event('cortex.chanai.wake', {});

	return { ok: true, radio: radio, chip: chip, trial: width == 'off' ? null : +width };
}

const cmd = args[0];

if (cmd == 'daemon')
	daemon();
else if (cmd == 'status')
	out(sys.read_json(`${opt.run}/status.json`) ?? { running: false });
else if (cmd == 'optimize')
	out(request('optimize', args[1]));
else if (cmd == 'apply' || cmd == 'dismiss')
	out(request(cmd, args[1], args[2]));
else if (cmd == 'trial')
	out(trial(args[1], args[2]));
else {
	warn('usage: cortex-chanai daemon | status | optimize RADIO [--force 1] | apply RADIO PLAN_ID [--force 1] | dismiss RADIO PLAN_ID | trial RADIO 160|off\n');
	exit(2);
}
