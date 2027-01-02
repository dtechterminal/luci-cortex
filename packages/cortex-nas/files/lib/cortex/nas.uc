// cortex.nas: USB disks shared on the LAN (SMB, the in-kernel ksmbd server).
//
// Disks are mounted by fstools' block hotplug (fstab anon_mount=1) under
// /mnt/<device>. Every mounted USB partition becomes one share named after
// its label. Access is either a password (one user, "nas" by default) or
// guest (anyone on the LAN); files are always created as root, so every
// filesystem (FAT/exFAT/NTFS have no owners) behaves the same.
//
// Pure functions only (no ubus, files or processes), so they are tested on
// the build host (tests/).
// Licensed under the GNU General Public License v2.0 only.
'use strict';

// The settings' choices and defaults, one copy: rpcd builds its messages
// from them and sends ACCESS and the password length to the web UI in
// cortex.nas status; cortex-nas.config ships DEFAULTS (checked by the tests).
export const ACCESS = [ 'password', 'guest' ];
export const USER_RE = /^[a-z][a-z0-9_-]{0,31}$/;
export const PW_MIN = 8, PW_MAX = 64;
export const DEFAULTS = { enabled: true, access: 'password', username: 'nas', password: '', readonly: false };

/* what is a USB disk: its partitions, and an encrypted one that is open (cortex.crypt) */
export const DEVICE_RE = /^\/dev\/(sd[a-z]+[0-9]*|dm-[0-9]+)$/;

/* /proc/mounts: the USB disks, as [{ device, mount, type, ro }] */
export function parse_mounts(text) {
	const out = [];

	for (let l in split(text ?? '', '\n')) {
		const f = split(l, ' ');

		if (length(f) < 4 || !match(f[0], DEVICE_RE))
			continue;

		/* octal escapes (\040 = space) in mount points */
		const mnt = replace(f[1], /\\([0-7]{3})/g, (m, o) => chr(int(o, 8)));

		push(out, { device: f[0], mount: mnt, type: f[2], ro: !!match(f[3], /(^|,)ro(,|$)/) });
	}
	return out;
}

/* the router's own system or its apps live there: not a disk that somebody plugged in for files */
export const is_system = (m) => index(m.mount, '/mnt/') != 0;

/* `block info`: { "/dev/sda1": { label, uuid, type } } */
export function parse_block_info(text) {
	const out = {};

	for (let l in split(text ?? '', '\n')) {
		const m = match(l, /^(\/dev\/[^:]+):(.*)$/);

		if (!m)
			continue;

		const v = {};

		for (let kv in match(m[2], /([A-Z]+)="([^"]*)"/g) ?? [])
			v[lc(kv[1])] = kv[2];
		out[m[1]] = { label: v.label ?? null, uuid: v.uuid ?? null, type: v.type ?? null };
	}
	return out;
}

/* `df -kP`: { mount: { size, used, avail } } in bytes */
export function parse_df(text) {
	const out = {};

	for (let l in slice(split(text ?? '', '\n'), 1)) {
		const m = match(l, /^\S+\s+([0-9]+)\s+([0-9]+)\s+([0-9]+)\s+\S+\s+(.+)$/);

		if (m)
			out[m[4]] = { size: +m[1] * 1024, used: +m[2] * 1024, avail: +m[3] * 1024 };
	}
	return out;
}

/* a share name from a label or device name: letters, digits, space, _ -
 * (what Windows shows without trouble), at most 32 characters */
export function share_name(label, device) {
	let n = trim(replace(label ?? '', /[^A-Za-z0-9 _-]/g, ''));

	if (n == '')
		n = replace(device ?? 'disk', /^.*\//, '');
	return substr(n, 0, 32);
}

/*
 * The shares for the mounted disks: [{ id, name, path, device }], names
 * made unique (case-insensitively, as SMB compares them) with " 2", " 3".
 */
export function shares(disks, info) {
	const used = {};
	const out = [];

	for (let d in sort([ ...disks ], (a, b) => a.device < b.device ? -1 : a.device > b.device ? 1 : 0)) {
		const base = share_name(info?.[d.device]?.label, d.device);
		let name = base, i = 2;

		while (used[lc(name)])
			name = `${substr(base, 0, 29)} ${i++}`;
		used[lc(name)] = true;
		push(out, { id: replace(replace(d.device, /^.*\//, ''), /[^A-Za-z0-9_]/g, '_'), name, path: d.mount, device: d.device });
	}
	return out;
}

/* settings from uci cortex-nas (section "main"), with defaults */
export function parse_config(main) {
	const m = main ?? {};

	return {
		enabled: m.enabled != null ? m.enabled != '0' : DEFAULTS.enabled,
		access: (m.access in ACCESS) ? m.access : DEFAULTS.access,
		username: match(m.username ?? '', USER_RE) ? m.username : DEFAULTS.username,
		password: m.password ?? DEFAULTS.password,
		readonly: m.readonly == '1'
	};
}

function q(v) {
	return "'" + replace('' + v, "'", "'\\''") + "'";
}

/* what nobody sees or opens over the network (the folder of cortex-store's DIR_DRIVE) */
export const HIDDEN = '/.dttos*/';

/*
 * The runtime uci file for ksmbd (/var/run/config/ksmbd, read by its init
 * script on top of /etc/config/ksmbd): one share section per disk.
 */
export function ksmbd_uci(cfg, list) {
	let s = '# written by cortex-nas: the USB disks shared on the LAN\n';

	for (let sh in list) {
		/* ksmbd's init drops <>[]{};%?=# from values */
		s += `\nconfig share ${q('usb_' + sh.id)}\n`;
		s += `\toption name ${q(sh.name)}\n\toption path ${q(sh.path)}\n`;
		s += `\toption comment ${q('USB disk ' + replace(sh.device, /^.*\//, ''))}\n`;
		s += "\toption browseable 'yes'\n\toption force_root '1'\n";
		s += "\toption create_mask '0666'\n\toption dir_mask '0777'\n";
		/* the router's own data on the disk (cortex.store) is not shared */
		s += `\toption veto_files ${q(HIDDEN)}\n`;
		s += cfg.readonly ? "\toption read_only 'yes'\n" : "\toption read_only 'no'\n\toption writeable 'yes'\n";
		s += cfg.access == 'guest' ? "\toption guest_ok 'yes'\n" : "\toption guest_ok 'no'\n";
	}
	return s;
}

export function valid_password(p) {
	return type(p) == 'string' && length(p) >= PW_MIN && length(p) <= PW_MAX && !match(p, /[[:cntrl:]]/);
}
