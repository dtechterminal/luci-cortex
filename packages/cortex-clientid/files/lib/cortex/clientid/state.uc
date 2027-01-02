// cortex-clientid's files and switches, one place for the collector
// daemon (cortex-clientid.uc) and the rpcd plugin (rpcd-cortex-clientid.uc).
// cortex-clientid.keep lists PERSIST for sysupgrade (checked by the tests).
'use strict';

// the collector's output in RAM: clients, live rates, the device list index
export const RUNDIR = '/tmp/cortex-clientid';
export const CLIENTS = RUNDIR + '/clients.json';
export const RATES = RUNDIR + '/rates.json';

// what survives a reboot (and a sysupgrade, see the keep file)
export const PERSIST_DIR = '/etc/cortex-clientid';
export const PERSIST = PERSIST_DIR + '/cache.json';

// What was learned about the devices goes to the flash once a day, and before
// a restart or an upgrade (cortex-clientid.saver). What a person typed in is not
// in this file: rpcd writes that to uci "cortex" at once. In seconds.
export const PERSIST_EVERY = 86400;
export const PERSIST_START = 600;     // not before the first round of questions
export const PERSIST_RETRY = 3600;    // after a write that failed

// is it time? saved: when the file was written (null: never), up: how long
// the daemon runs, failed: how long ago a write failed (null: it did not).
// By the clock, not by the uptime: a router that is switched off every night
// saves its devices, too
export function persist_due(now, saved, every, up, failed) {
	return up >= PERSIST_START && (failed == null || failed >= PERSIST_RETRY) &&
		(saved == null || saved > now || now - saved >= every);
}

// "Device icons from ui.com" (uci cortex.ui.device_icons): on unless
// turned off, so a missing option means on
export function icons_on(v) {
	return v == null || v == '1' || v == 'true' || v == 'on';
};
