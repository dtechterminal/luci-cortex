// cortex-clientid's files and switches, one place for the collector
// daemon (cortex-clientid.uc) and the rpcd plugin (rpcd-cortex-clientid.uc).
// cortex-clientid.keep lists PERSIST for sysupgrade (checked by the tests).
'use strict';

// the collector's output in RAM: clients, live rates, the device picker index
export const RUNDIR = '/tmp/cortex-clientid';
export const CLIENTS = RUNDIR + '/clients.json';
export const RATES = RUNDIR + '/rates.json';

// what survives a reboot (and a sysupgrade, see the keep file)
export const PERSIST_DIR = '/etc/cortex-clientid';
export const PERSIST = PERSIST_DIR + '/cache.json';

// "Device icons from ui.com" (uci cortex.ui.device_icons): on unless
// turned off, so a missing option means on
export function icons_on(v) {
	return v == null || v == '1' || v == 'true' || v == 'on';
};
