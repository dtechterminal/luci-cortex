// Host test of the cortex.hw rpcd plugin (root/usr/share/rpcd/ucode/
// cortex-hw.uc): the fxs and gpon methods take the FXS and GPON facts from
// the firmware's files (g2425g-fxs fxs.env, g2425g-gpon gpon.sh), and fall
// back to the facts of firmware from before those files. Fake files under
// $HW_TEST_ROOT (stubs/fs.uc maps the plugin's paths there). ARGV: plugin.
'use strict';

import * as fs from 'realfs';

let plugin = ARGV[0];
let root = getenv('HW_TEST_ROOT');
let passed = 0, failed = 0;

if (length(root ?? '') < 8 || substr(root, 0, 1) != '/')
	die('HW_TEST_ROOT: a fresh directory, please\n');

function eq(a, b, what) {
	if (sprintf('%J', a) == sprintf('%J', b)) passed++;
	else { failed++; warn(`FAIL: ${what}: got ${sprintf('%J', a)}, want ${sprintf('%J', b)}\n`); }
}

function put(path, text) {
	let p = root;

	for (let c in split(substr(path, 1, rindex(path, '/') - 1), '/')) {
		p += '/' + c;
		fs.mkdir(p);
	}
	fs.writefile(root + path, text);
}

function clean() {
	system(`rm -rf '${root}'`);
	fs.mkdir(root);
	put('/etc/init.d/g2425g-fxs', '#!/bin/sh\n');
	put('/etc/config/g2425g-fxs', '');
	put('/etc/rc.d/.keep', '');
}

function call(m) {
	return loadfile(plugin, { raw_mode: true })()['cortex.hw'][m].call();
}

const STATE = 'mode=voice\nresult=passed\ntime=86400\nrom=HW 0x1\nfw=\nlast=bridge up\nother=x\n';

/* firmware with fxs.env: every fact comes from it (made-up values here,
 * so nothing can come from the plugin's own fallback) */
clean();
put('/usr/share/g2425g-fxs/fxs.env', '# comment\nFW_DIR=/lib/firmware/test-voice\nFW_LIST=/usr/share/test/blobs.list\n' +
	'MODULES="mod-a mod_b mod-c"\nSTATE_FILE=/var/run/test.state\nSTATE_KEYS="mode result time last"\nLINE_DEV=/dev/test-fxs\n');
put('/usr/share/test/blobs.list', 'blob-one.bin\nblob-two.bin\n');
put('/lib/firmware/test-voice/blob-one.bin', 'x');
put('/lib/firmware/test-voice/blob-two.bin', '');
put('/proc/modules', 'mod_a 1 0 - Live 0x0\nmod_c 1 0 - Live 0x0\n');
put('/var/run/test.state', STATE);
put('/dev/test-fxs0', '');
put('/dev/test-fxs1', '');
put('/dev/en75xx-fxs0', '');
put('/usr/sbin/asterisk', '');
/* device-tree strings end in NUL; a node without a status is on */
put('/proc/device-tree/pcm@1fbd0000/status', 'okay\x00');
put('/proc/device-tree/spi@1fbd1000/status', 'disabled\x00');
put('/proc/device-tree/dxs-fxs/name', 'dxs-fxs\x00');
let f = call('fxs');
eq([ f.installed, f.enabled, f.mode ], [ true, true, 'voice' ], 'installed, enabled, mode');
eq(f.firmware, [ 'blob-one.bin', 'blob-two.bin' ], 'firmware in FW_DIR');
eq(f.firmware_missing, [ 'blob-two.bin' ], 'firmware_missing from FW_LIST (an empty file is missing)');
eq(f.modules, { 'mod-a': true, mod_b: false, 'mod-c': true }, 'modules from MODULES, in order');
eq(f.last, { mode: 'voice', result: 'passed', time: 86400, line: 'bridge up' }, 'last: STATE_KEYS only');
eq(f.devices, [ 'test-fxs0', 'test-fxs1' ], 'devices: LINE_DEV<n>');
eq(f.dt, { pcm: 'okay', csi: 'disabled', dxs: 'okay' }, 'dt: status without its NUL');
eq([ f.asterisk, f.asterisk_running ], [ true, null ], 'asterisk installed (no dead asterisk_running)');

/* firmware from before fxs.env: the plugin's one fallback table */
clean();
put('/usr/share/g2425g-fxs/firmware.list', 'DXS_FW.bin\nDXS_BBD_IBB12.bin\n');
put('/lib/firmware/airoha-voice/DXS_FW.bin', 'x');
put('/proc/modules', 'en75xx_lec 1 0 - Live 0x0\ndrv_tapi_dxs 1 0 - Live 0x0\n');
put('/var/run/g2425g-fxs.state', STATE);
put('/dev/en75xx-fxs0', '');
f = call('fxs');
eq(f.firmware_missing, [ 'DXS_BBD_IBB12.bin' ], 'old firmware: firmware_missing');
eq(f.modules, { 'en75xx-lec': true, 'en75xx-pcm': false, 'en75xx-voice': false, 'en75xx-isi-spi': false,
	drv_tapi_dxs: true, 'en75xx-slic-dxs': false }, 'old firmware: modules');
eq(f.last, { mode: 'voice', result: 'passed', time: 86400, rom: 'HW 0x1', fw: null, line: 'bridge up' }, 'old firmware: last');
eq(f.devices, [ 'en75xx-fxs0' ], 'old firmware: devices');
eq(f.asterisk, false, 'no asterisk');

/* no blob list at all: the names the phone port needs are still reported */
clean();
f = call('fxs');
eq(f.dt, { pcm: 'absent', csi: 'absent', dxs: 'absent' }, 'dt: no nodes');
eq([ f.firmware_missing, f.last, f.devices ], [ [ 'DXS_FW.bin', 'DXS_BBD_IBB12.bin' ], null, [] ], 'nothing installed yet');

/* gpon: the fibre netdev from g2425g-gpon's include, else pon0 */
clean();
put('/lib/g2425g/gpon.sh', 'GPON_UX_RX=/sys/x\nGPON_NETDEV=fib7\ntxdis_gpio_ok() {\n\tctrl1=1\n}\n');
put('/sys/class/net/fib7/x', '');
eq(call('gpon').pon, { supported: true }, 'gpon: GPON_NETDEV exists');
put('/lib/g2425g/gpon.sh', 'GPON_NETDEV=fib8\n');
eq(call('gpon').pon, { supported: false }, 'gpon: GPON_NETDEV missing');
clean();
put('/sys/class/net/pon0/x', '');
eq(call('gpon').pon, { supported: true }, 'gpon: old firmware, pon0');
eq(call('gpon').ri, { partition: null, readable: false }, 'gpon: no ri partition');

system(`rm -rf '${root}'`);
print(`cortex.hw: ${passed} passed, ${failed} failed\n`);
exit(failed ? 1 : 0);
