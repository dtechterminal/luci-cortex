#!/usr/bin/ucode -S
// cortex-nas: shares the mounted USB disks on the LAN with ksmbd.
//
//   cortex-nas sync            write ksmbd's shares for the mounted disks,
//                              (re)start or stop ksmbd as needed
//   cortex-nas status          the disks and settings as JSON
//   cortex-nas eject DEVICE    unmount a USB partition (/dev/sdXN), then sync
//
// Called by the block hotplug (after fstools mounted or unmounted a disk),
// at boot (init) and by the rpcd object cortex.nas. ksmbd runs only while
// sharing is on and at least one disk is mounted.
// Licensed under the GNU General Public License v2.0 only.
'use strict';

import * as fs from 'fs';
import { cursor } from 'uci';
import * as nas from 'cortex.nas';
import { news } from 'cortex.news';

const RUNCONF = '/var/run/config/ksmbd';
const LOCK = '/var/lock/cortex-nas.lock';

function q(s) {
	return "'" + replace('' + s, "'", "'\\''") + "'";
}

function run(cmd) {
	const p = fs.popen(cmd + ' 2>&1', 'r');

	if (!p)
		return { code: -1, out: '' };

	const out = p.read('all') ?? '';

	return { code: p.close(), out };
}

function log(msg) {
	run('logger -t cortex-nas ' + q(msg));
}

function settings() {
	const c = cursor();

	c.load('cortex-nas');
	return nas.parse_config(c.get_all('cortex-nas', 'main'));
}

function disks() {
	const mounts = nas.parse_mounts(fs.readfile('/proc/mounts'));
	const info = nas.parse_block_info(run('block info').out);
	const df = length(mounts) ? nas.parse_df(run('df -kP ' + join(' ', map(mounts, (m) => q(m.mount)))).out) : {};
	const list = nas.shares(mounts, info);
	const by = {};

	for (let s in list)
		by[s.device] = s;

	return map(mounts, (m) => ({
		device: m.device, mount: m.mount, type: m.type, ro: m.ro,
		label: info[m.device]?.label ?? null, uuid: info[m.device]?.uuid ?? null,
		size: df[m.mount]?.size ?? null, used: df[m.mount]?.used ?? null, avail: df[m.mount]?.avail ?? null,
		share: by[m.device]?.name ?? null
	}));
}

function running() {
	return !!(fs.access('/sys/module/ksmbd') && match(run('pidof ksmbd.mountd').out, /[0-9]/));
}

function sync() {
	const cfg = settings();
	const mounts = nas.parse_mounts(fs.readfile('/proc/mounts'));
	const list = nas.shares(mounts, nas.parse_block_info(run('block info').out));
	const want = (cfg.enabled && length(list)) ? nas.ksmbd_uci(cfg, list) : '';
	const have = fs.readfile(RUNCONF) ?? '';

	fs.mkdir('/var/run/config');

	if (want == '') {
		if (have != '')
			fs.writefile(RUNCONF, '');
		if (fs.access('/sys/module/ksmbd')) {
			run('/etc/init.d/ksmbd stop');
			log(cfg.enabled ? 'no USB disk mounted: file sharing stopped' : 'file sharing is off');
		}
		return;
	}

	/* the one account (password access); guests need none */
	if (cfg.access == 'password' && nas.valid_password(cfg.password))
		run(`ksmbd.adduser -p ${q(cfg.password)} ${q(cfg.username)} >/dev/null`);

	if (want != have || !running()) {
		fs.writefile(RUNCONF, want);
		run('/etc/init.d/ksmbd restart');
		log(`sharing ${join(', ', map(list, (s) => `${s.name} (${s.device})`))} (${cfg.access}${cfg.readonly ? ', read-only' : ''})`);
	}
}

function eject(dev) {
	if (!match(dev ?? '', /^\/dev\/sd[a-z]+[0-9]*$/))
		return { ok: false, error: 'not a USB disk partition' };

	const m = filter(nas.parse_mounts(fs.readfile('/proc/mounts')), (x) => x.device == dev)[0];

	if (!m)
		return { ok: false, error: 'not mounted' };

	/* the history of Insights > Flows is on it: what waits is written, then it lets go */
	const c = cursor(), uuid = nas.parse_block_info(run('block info').out)[dev]?.uuid;

	c.load('cortex');
	if (uuid && c.get('cortex', 'flows', 'history_drive') == uuid)
		run(`ubus -t 25 call cortex-flow-history release`);

	/* stop sharing it first, so ksmbd holds no file open on it */
	const keep = filter(nas.parse_mounts(fs.readfile('/proc/mounts')), (x) => x.device != dev);
	const cfg = settings();

	if (length(keep) && cfg.enabled) {
		fs.writefile(RUNCONF, nas.ksmbd_uci(cfg, nas.shares(keep, nas.parse_block_info(run('block info').out))));
		run('/etc/init.d/ksmbd restart');
	}
	else
		run('/etc/init.d/ksmbd stop');

	run('sync');

	const r = run(`umount ${q(m.mount)}`);

	if (r.code != 0) {
		sync();
		return { ok: false, error: trim(r.out) || 'the disk is busy' };
	}
	fs.rmdir(m.mount);
	log(`${dev} ejected`);
	sync();
	return { ok: true };
}

/* one at a time: hotplug events for several partitions arrive together */
function locked(fn) {
	const f = fs.open(LOCK, 'w');

	let r, e;

	f?.lock('x');
	try {
		r = fn();
	}
	catch (x) {
		e = x;
	}
	f?.lock('u');
	f?.close();
	if (e)
		die(e);
	return r;
}

const cmd = ARGV[0];

if (cmd == 'sync') {
	locked(sync);
	news('disks');
}
else if (cmd == 'status')
	print(sprintf('%.J\n', { settings: settings(), running: running(), disks: disks() }));
else if (cmd == 'eject') {
	const r = locked(() => eject(ARGV[1]));

	news('disks');
	print(sprintf('%J\n', r));
	exit(r.ok ? 0 : 1);
}
else {
	warn('usage: cortex-nas sync|status|eject DEVICE\n');
	exit(2);
}
