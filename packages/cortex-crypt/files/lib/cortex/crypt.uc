// cortex.crypt: encrypted USB drives (LUKS2) of Settings > Storage. All its facts
// are here: paths, names, limits, what a drive is. The service
// (/usr/sbin/cortex-crypt), the rpcd object (cortex.crypt) and the tests import it.
//
// A password goes from the page to cryptdrive through pipes: it is never an
// argument, in a file, in a log or in an event. When the router opens a drive by
// itself, it has a random key of its own for that drive, in KEYS: root only, in no
// backup, gone with a factory reset. Names of drives are other people's text.
//
// Licensed to the public under the Apache License 2.0.

'use strict';

import { access, chmod, lsdir, mkdir, open, popen, readfile, readlink, realpath, rename, unlink } from 'fs';
import { cursor } from 'uci';
import { quote } from 'cortex.common';
import * as nas from 'cortex.nas';

const ROOT = getenv('CRYPT_ROOT') ?? '';	// tests

export const PROGRAM = '/usr/sbin/cortex-crypt';
export const TOOL = getenv('CRYPT_TOOL') ?? '/usr/libexec/cryptdrive';
const NAS = getenv('CRYPT_NAS') ?? '/usr/sbin/cortex-nas';
export const KEYS = ROOT + '/etc/cortex-crypt';
export const RUN = ROOT + '/var/run/cortex-crypt';
export const CONFIG = 'cortex-crypt';
const SYS = ROOT + '/sys/class/block', DEV = ROOT + '/dev', MAPPER = 'usb-';
export const MODULES = [ 'dm-crypt', 'xts' ];

// 32 MB for Argon2 (cryptdrive.c) is less than a PC takes: the password makes up for it
export const PW_MIN = 12, PW_MAX = 128;
// what ext4 has room for, and what Windows shows as the name of a share
export const NAME_MAX = 16, NAME_RE = '^[A-Za-z0-9][A-Za-z0-9 _-]*$';
// the smallest drive that is worth it (bytes)
export const SIZE_MIN = 64 * 1024 * 1024;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DISK = /^sd[a-z]+$/, PART = /^sd[a-z]+[0-9]*$/;

// cryptdrive's exit codes as the words that the page knows
const CODES = { '2': 'wrong', '3': 'memory', '4': 'no_luks', '5': 'busy', '6': 'kernel' };

export const valid_password = (p) => type(p) == 'string' && length(p) >= PW_MIN && length(p) <= PW_MAX && !match(p, /[[:cntrl:]]/);
// a drive from elsewhere has the password that it has
const given = (p) => type(p) == 'string' && length(p) > 0 && length(p) <= 512 && index(p, '\x00') < 0;
export const valid_name = (n) => type(n) == 'string' && length(n) <= NAME_MAX && !!match(n, regexp(NAME_RE));

// --- what is plugged in -------------------------------------------------------

const clean = (s) => trim(replace(s ?? '', /[^ -~]/g, '?'));
const upto0 = (s) => { const i = index(s, '\x00'); return i < 0 ? s : substr(s, 0, i); };

/* { uuid, name, version } of the first bytes of a LUKS drive, or null. The place
   of each is fixed in both versions (LUKS2 On-Disk Format Specification, 2.1) */
export function header(bytes) {
	if (length(bytes) < 208 || substr(bytes, 0, 6) != 'LUKS\xba\xbe')
		return null;

	const version = ord(bytes, 6) * 256 + ord(bytes, 7), uuid = lc(upto0(substr(bytes, 168, 40)));

	return version in [ 1, 2 ] && match(uuid, UUID) ? { uuid, version, name: version == 2 ? clean(upto0(substr(bytes, 24, 48))) : '' } : null;
};

function read_header(dev) {
	const f = open(`${DEV}/${dev}`, 'r'), b = f?.read(208) ?? '';

	f?.close();
	return header(b);
}

const size_of = (dev) => +(readfile(`${SYS}/${dev}/size`) ?? 0) * 512;
// is it the disk, or a partition of it?
const part_of = (x, disk) => index(x, disk) == 0 && !!match(substr(x, length(disk)), /^[0-9]*$/);
const is_usb = (dev) => index(realpath(`${SYS}/${dev}`) ?? '', '/usb') >= 0;

// { uuid: 'dm-N' } of the drives that are open, and the disk under each
function opened() {
	const r = {};

	for (let d in lsdir(SYS) ?? []) {
		const n = match(d, /^dm-[0-9]+$/) ? trim(readfile(`${SYS}/${d}/dm/name`) ?? '') : '';

		if (index(n, MAPPER) == 0 && match(substr(n, length(MAPPER)), UUID))
			r[substr(n, length(MAPPER))] = { dev: d, on: filter(lsdir(`${SYS}/${d}/slaves`) ?? [], (x) => access(`${SYS}/${x}`))[0] ?? null };
	}
	return r;
}

const mounts = () => nas.parse_mounts(readfile(ROOT + '/proc/mounts'));
const key_file = (uuid) => `${KEYS}/${uuid}.key`;
const section = (uuid) => `d${replace(uuid, '-', '')}`;

// the drives of the list: { uuid: name }
function known() {
	const r = {}, c = cursor(getenv('CRYPT_UCI') ?? null);

	c.load(CONFIG);
	c.foreach(CONFIG, 'drive', (s) => { if (match(s.uuid ?? '', UUID)) r[s.uuid] = clean(s.name); });
	return r;
}

function keep(uuid, name) {
	const c = cursor(getenv('CRYPT_UCI') ?? null), s = section(uuid);

	c.load(CONFIG);
	if (name == null)
		c.delete(CONFIG, s);
	else {
		c.set(CONFIG, s, 'drive');
		c.set(CONFIG, s, 'uuid', uuid);
		c.set(CONFIG, s, 'name', name);
	}
	c.commit(CONFIG);
}

/* { drives: the encrypted ones, plugged in or only known; disks: what could be
   erased and encrypted } */
export function look() {
	const list = known(), open = opened(), at = mounts(), drives = {}, disks = [];
	const all = sort(filter(lsdir(SYS) ?? [], (d) => match(d, PART) && is_usb(d)));

	for (let d in all) {
		const h = read_header(d);

		if (h && !drives[h.uuid])
			drives[h.uuid] = { uuid: h.uuid, name: list[h.uuid] || h.name, device: d, size: size_of(d), version: h.version };
	}
	for (let uuid, name in list)
		drives[uuid] ??= { uuid, name, device: null };
	for (let uuid, d in drives) {
		const o = open[uuid];

		d.open = !!o;
		d.volume = o ? `/dev/${o.dev}` : null;
		d.mount = o ? filter(at, (m) => m.device == d.volume)[0]?.mount ?? null : null;
		d.remembered = !!access(key_file(uuid));
		d.listed = uuid in list;
	}

	for (let d in filter(all, (x) => match(x, DISK))) {
		const mine = filter(all, (x) => part_of(x, d));
		const used = filter(at, (m) => replace(m.device, /^\/dev\//, '') in mine);

		if (size_of(d) < SIZE_MIN || length(filter(values(open), (o) => o.on in mine)))
			continue;
		push(disks, { device: d, size: size_of(d), model: clean(trim(readfile(`${SYS}/${d}/device/vendor`) ?? '') + ' ' + trim(readfile(`${SYS}/${d}/device/model`) ?? '')),
			encrypted: length(filter(values(drives), (x) => x.device in mine)) > 0,
			/* the router's own system or its apps live there */
			system: length(filter(used, (m) => index(m.mount, '/mnt/') != 0)) > 0,
			mounts: map(used, (m) => m.device) });
	}
	return { drives: values(drives), disks };
};

// --- doing -----------------------------------------------------------------------

function run(...args) {
	return system(`${join(' ', map(args, quote))} >/dev/null 2>&1`);
}

// cryptdrive with what it reads on standard input: null, or the word for what went wrong
function tool(args, input) {
	const p = popen(`${join(' ', map([ TOOL, ...args ], quote))} >/dev/null 2>&1`, 'w');

	if (input != null)
		p?.write(input);

	const code = p?.close() ?? 1;

	return code ? CODES[`${code}`] ?? 'failed' : null;
}

const log = (text) => run('logger', '-t', 'cortex-crypt', text);
const share = () => run(NAS, 'sync');

function modules() {
	for (let m in MODULES)
		run('modprobe', '-q', m);
}

function folder(d, mode) {
	if (!access(d))
		mkdir(d, mode);
	chmod(d, mode);
}

function open_drive(d, key) {
	if (opened()[d.uuid])
		return null;
	modules();

	const bad = tool([ 'open', `${DEV}/${d.device}`, MAPPER + d.uuid ], key);

	return bad ?? (opened()[d.uuid] ? null : 'failed');
}

function close_drive(uuid) {
	return tool([ 'close', MAPPER + uuid ]);
}

// its files, where the network share and the rest of the router find them
function mount_drive(d) {
	const dev = opened()[d.uuid]?.dev, vol = `/dev/${dev}`, at = `${ROOT}/mnt/${dev}`;

	if (length(filter(mounts(), (m) => m.device == vol)))
		return null;

	const p = popen('block info 2>/dev/null', 'r'), info = nas.parse_block_info(p?.read('all') ?? ''), t = info[vol]?.type;

	p?.close();
	if (!t || !match(t, /^[a-z0-9]+$/))
		return 'filesystem';
	folder(at, 0755);
	return run('mount', '-t', t == 'ntfs' ? 'ntfs3' : t, '-o', 'noatime', vol, at) ? 'filesystem' : null;
}

function use(d, key) {
	let bad = open_drive(d, key);

	if (!bad) {
		bad = mount_drive(d);
		if (bad)
			close_drive(d.uuid);
	}
	if (!bad)
		share();
	return bad;
}

// the router's own key for a drive: a slot of its own, so the password stays as it is
function remember(d, password) {
	const f = open('/dev/urandom', 'r'), key = join('', map(split(f.read(32), ''), (c) => sprintf('%02x', ord(c)))), file = key_file(d.uuid);

	f.close();
	if (access(file))
		return null;
	folder(KEYS, 0700);

	const w = open(`${file}.new`, 'w', 0600), ok = w?.write(key) == length(key) && w.flush() != null;

	w?.close();

	const bad = ok ? tool([ 'add', `${DEV}/${d.device}` ], `${password}\x00${key}`) : 'failed';

	if (bad || !rename(`${file}.new`, file)) {
		unlink(`${file}.new`);
		return bad ?? 'failed';
	}
	return null;
}

// without the drive only the router's half goes: the slot on it opens with nothing any more
function forget_key(d) {
	const file = key_file(d.uuid), key = readfile(file);

	unlink(file);
	return key && d.device ? tool([ 'drop', `${DEV}/${d.device}` ], key) : null;
}

// a drive that a person locked stays locked until it is plugged in again
const locked_mark = (uuid) => `${RUN}/locked-${uuid}`;

function mark(file) {
	const f = open(file, 'w', 0600);

	f?.close();
}

function lock(d) {
	if (!d.open)
		return null;
	if (d.mount && run(NAS, 'eject', d.volume))
		return 'busy';
	mark(locked_mark(d.uuid));
	return close_drive(d.uuid);
}

const DO = {
	encrypt: (a, now) => {
		const d = filter(now.disks, (x) => x.device == a.device)[0];

		/* another drive in the same place is not the one that was meant */
		if (!d || d.size != a.size)
			return 'changed';
		if (d.system)
			return 'system';
		for (let dev in d.mounts)
			if (run(NAS, 'eject', dev))
				return 'busy';
		modules();

		/* what the router kept for a drive that is no more */
		for (let x in now.drives)
			if (x.device && part_of(x.device, d.device)) {
				unlink(key_file(x.uuid));
				keep(x.uuid, null);
			}

		const bad = tool([ 'format', `${DEV}/${d.device}`, a.name ], a.password), h = bad ? null : read_header(d.device);

		if (!h)
			return bad ?? 'failed';

		const n = { ...h, device: d.device };
		let err = open_drive(n, a.password);

		if (!err && run('mke2fs', '-F', '-q', '-t', 'ext4', '-m', '0', '-L', a.name, `${DEV}/${opened()[n.uuid].dev}`)) {
			close_drive(n.uuid);
			err = 'filesystem';
		}
		if (err)
			return err;
		keep(n.uuid, a.name);
		err = mount_drive(n);
		share();
		return err ?? (a.auto ? remember(n, a.password) : null);
	},

	unlock: (a, now, d) => {
		const bad = use(d, a.password);

		if (bad)
			return bad;
		unlink(locked_mark(d.uuid));
		if (!d.listed)
			keep(d.uuid, d.name);
		return a.auto ? remember(d, a.password) : null;
	},

	lock: (a, now, d) => lock(d),
	password: (a, now, d) => tool([ 'passwd', `${DEV}/${d.device}` ], `${a.password}\x00${a.new}`),
	auto: (a, now, d) => a.on ? remember(d, a.password) : forget_key(d),

	forget: (a, now, d) => {
		const bad = lock(d);

		if (bad)
			return bad;
		forget_key(d);
		keep(d.uuid, null);
		return null;
	}
};

/* may this be asked for at all? a word, or null */
export function refused(a) {
	if (!(a.what in DO))
		return 'failed';
	if (a.what == 'encrypt')
		return !match(a.device ?? '', DISK) ? 'changed' : !valid_name(a.name) ? 'name' : !valid_password(a.password) ? 'password' : null;
	if (!match(a.uuid ?? '', UUID))
		return 'changed';
	if (a.what == 'password' && !valid_password(a.new))
		return 'password';
	return (a.what in [ 'unlock', 'password' ] || a.what == 'auto' && a.on) && !given(a.password) ? 'password' : null;
};

const JOB = `${RUN}/job`;

// what goes on or went wrong last: { what, uuid, device, state, error }. No password is in it
export function job() {
	let j = null;

	try { j = json(readfile(JOB) ?? 'null'); } catch (e) {}
	/* the router lost power or the service died in the middle */
	if (j?.state == 'running' && !access(`/proc/${j.pid}`))
		j = { ...j, state: 'failed', error: 'failed' };
	return j;
};

function tell(j) {
	const f = open(`${JOB}.new`, 'w', 0600);

	f?.write(sprintf('%J', j));
	f?.close();
	rename(`${JOB}.new`, JOB);
}

// what was before is over: whoever asks for something new waits for the answer to that
export function begun() { unlink(JOB); };

// one at a time
export function alone(fn) {
	folder(RUN, 0700);

	const f = open(`${RUN}/lock`, 'w', 0600);

	f?.lock('x');

	const r = fn();

	f?.lock('u');
	f?.close();
	return r;
};

/* a: what the page asked for (rpcd). changed: called when there is news */
export function work(a, changed) {
	return alone(() => {
		const pid = +readlink('/proc/self'), j = { what: a.what, uuid: a.uuid, device: a.device, name: a.name, pid, state: 'running' };
		let bad = refused(a);

		tell(j);
		changed();
		if (!bad) {
			const now = look(), d = a.uuid ? filter(now.drives, (x) => x.uuid == a.uuid)[0] : null;

			bad = a.what != 'encrypt' && (!d || !d.device && a.what in [ 'unlock', 'password' ] || !d.device && a.what == 'auto' && a.on) ? 'gone' : DO[a.what](a, now, d);
		}
		tell({ ...j, state: bad ? 'failed' : 'done', error: bad });
		log(`${a.what} ${a.uuid ?? a.device}: ${bad ?? 'done'}`);
		changed();
		return bad;
	});
};

/* After a drive came or went, and at the start: what was pulled out is closed, and
   what the router has a key for is opened */
export function plug(changed) {
	return alone(() => {
		let n = 0;

		for (let uuid, o in opened())
			if (!o.on) {
				for (let m in filter(mounts(), (x) => x.device == `/dev/${o.dev}`))
					run('umount', '-l', m.mount);
				close_drive(uuid);
				log(`${uuid} was pulled out`);
				n++;
			}
		if (n)
			share();

		const now = look();

		for (let d in now.drives)
			if (!d.device)
				unlink(locked_mark(d.uuid));
			else if (d.remembered && !d.open && !access(locked_mark(d.uuid))) {
				const bad = use(d, readfile(key_file(d.uuid)));

				log(`${d.uuid}: ${bad ?? 'opened'}`);
				n++;
			}
		if (n)
			changed();
	});
};

export function status() {
	return { available: !!access(TOOL), pw_min: PW_MIN, pw_max: PW_MAX, name_max: NAME_MAX, name_re: NAME_RE, job: job(), ...look() };
};
