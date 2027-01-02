// cortex.common: helpers shared by the cortex-* packages, one copy each.
//
//   router_seed, spread   per-router schedule offsets (cortex-speedtest,
//                         cortex-update; update salts its seed with 'update-')
//   phy_by_config         the phy of a wifi-device (Channel AI, transmit power)
//   parse_time            HH:MM (one-digit hours allowed) -> [ h, m ]
//   CRONTAB_LOCK,         the one lock directory every writer of root's
//   crontab_merge,        crontab takes, and the locked rewrite
//   crontab_update
//   quote                 a text as one word of a shell command
//   FLASH_FREE, flash_room
//                         room on the flash that is left for the settings
//   PUBLIC_RESOLVERS      well-known public DNS resolvers (IPv4)
//   PROBE_TARGETS         the default reachability probe targets
//
// Needs only the fs module, so it is unit-tested on the build host.
// Licensed under the GNU General Public License v2.0 only.
'use strict';

import * as fs from 'fs';

/* the per-router seed: the first MAC that is set and not all zeros, or null */
export function router_seed(netdir) {
	for (let d in [ 'eth0', 'br-lan', 'lan1' ]) {
		const m = trim(fs.readfile(`${netdir ?? '/sys/class/net'}/${d}/address`) ?? '');

		if (m != '' && m != '00:00:00:00:00:00') return m;
	}

	return null;
}

/* stable 0..n-1 from a per-router seed (MAC), so routers spread out */
export function spread(seed, n) {
	let h = 5381;

	for (let i = 0; i < length(seed ?? ''); i++)
		h = ((h * 33) ^ ord(seed, i)) & 0x7fffffff;

	return h % n;
}

/*
 * The phy of a wifi-device from its config, read-only, the way wifi-scripts'
 * find_phy() matches it (path, then macaddr, then the phy option), but
 * without renaming anything. Works while the radio is off. sysfs: the
 * /sys/class/ieee80211 directory (tests pass a fixture).
 */
export function phy_by_config(cfg, sysfs) {
	sysfs ??= '/sys/class/ieee80211';

	const phys = fs.lsdir(sysfs) ?? [];
	const idx = (p) => +trim(fs.readfile(`${sysfs}/${p}/index`) ?? '0');

	for (let path in (type(cfg?.path) == 'array' ? cfg.path : [ cfg?.path ])) {
		if (!path) continue;

		const parts = split(path, '+');
		let m = filter(phys, (p) => {
			const rp = fs.realpath(`${sysfs}/${p}/device`) ?? '';

			return rp != '' && substr(rp, -length(parts[0])) == parts[0];
		});

		m = sort(m, (a, b) => idx(a) - idx(b));

		if (m[+(parts[1] ?? 0)]) return m[+(parts[1] ?? 0)];
	}

	if (cfg?.macaddr)
		for (let p in phys)
			if (trim(fs.readfile(`${sysfs}/${p}/macaddress`) ?? '') == lc(cfg.macaddr)) return p;

	if (cfg?.phy && cfg.phy in phys)
		return cfg.phy;

	return null;
}

/* 'H:MM' or 'HH:MM', 00:00-23:59 -> [ h, m ], else null */
export function parse_time(t) {
	const m = match(t ?? '', /^([01]?[0-9]|2[0-3]):([0-5][0-9])$/);

	return m ? [ +m[1], +m[2] ] : null;
}

/* every writer of root's crontab takes this lock directory */
export const CRONTAB_LOCK = '/var/lock/cortex-crontab.lock';
export const CRONTAB = '/etc/crontabs/root';

/* crontab text with the line tagged `tag` replaced (or removed when line is null) */
export function crontab_merge(text, line, tag) {
	const keep = filter(split(text ?? '', '\n'), (l) => l != '' && index(l, tag) < 0);

	if (line) push(keep, line);

	return length(keep) ? join('\n', keep) + '\n' : '';
}

/*
 * Put our line (tagged `tag`) into root's crontab, or take it out when
 * line is null. Every writer takes the same lock directory, reads the
 * file again inside it and hands the result to `crontab -` on stdin (no
 * staging file). A holder that died leaves a lock older than 30 s, which
 * is removed and taken over; after 5 s without the lock (50 tries 100 ms
 * apart, also when a stale lock cannot be removed) the write goes ahead
 * anyway. SIGPIPE is ignored while writing, so a crontab that exits
 * without reading makes the write fail (ok false) instead of killing this
 * process with the lock still held. path, install and lockdir are for
 * tests. Returns { changed, ok }.
 */
export function crontab_update(line, tag, path, install, lockdir) {
	path ??= CRONTAB;
	install ??= 'crontab -';
	lockdir ??= CRONTAB_LOCK;

	let locked = false;

	for (let i = 0; i < 50 && !(locked = fs.mkdir(lockdir, 0700)); i++) {
		/* a stale lock that was removed is retried at once */
		if (time() - (fs.stat(lockdir)?.mtime ?? time()) > 30 && fs.rmdir(lockdir))
			continue;

		sleep(100);
	}

	const old = fs.readfile(path) ?? '';
	const text = crontab_merge(old, line, tag);
	let ok = true;

	if (text != old) {
		fs.mkdir(replace(path, /\/[^\/]*$/, ''));

		const p = fs.popen(install, 'w');

		/* after popen, so the crontab command keeps the default action */
		const pipe = signal('PIPE');

		signal('PIPE', 'ignore');
		ok = p != null && p.write(text) != null;
		ok = (p?.close() == 0) && ok;
		signal('PIPE', pipe ?? 'default');
	}

	if (locked) fs.rmdir(lockdir);

	return { changed: text != old, ok: ok };
}

// a name that a device or a person gave, for a page or a log: one line of plain ASCII
export function printable(s) {
	return trim(replace(s ?? '', /[^ -~]/g, '?'));
};

/* any text as one word for the shell: between single quotes, where nothing has
 * a meaning but the quote itself */
export function quote(s) {
	return "'" + replace('' + s, "'", "'\\''") + "'";
};

/* { a: [bytes], bits, text } of "192.0.2.0/24", "192.0.2.1" or "2001:db8::/48";
 * null when it is none. What is behind the mask is 0 in a and text */
export function network(s) {
	const m = match(type(s) == 'string' ? s : '', /^([0-9A-Fa-f:.]+)(\/([0-9]{1,3}))?$/), a = m && iptoarr(m[1]);

	if (!a)
		return null;

	const bits = m[3] != null ? +m[3] : length(a) * 8;

	if (bits > length(a) * 8)
		return null;
	for (let i = 0; i < length(a); i++) {
		const n = bits - 8 * i;

		a[i] &= n >= 8 ? 0xff : n <= 0 ? 0 : 0xff & (0xff << (8 - n));
	}
	return { a, bits, text: `${arrtoip(a)}/${bits}` };
};

/* is the address (bytes, as iptoarr() has them) in the network() n? */
export function in_network(addr, n) {
	if (!addr || !n || length(addr) != length(n.a))
		return false;
	for (let i = 0, left = n.bits; left > 0; i++, left -= 8)
		if ((addr[i] & (left >= 8 ? 0xff : 0xff & (0xff << (8 - left)))) != n.a[i])
			return false;
	return true;
};

/* The flash keeps this much room for the settings (or a quarter of it, when
 * that is less): nothing that only was learned or measured is written into it.
 * cortex.store has the same number for its files (tests/ssot/rules.d/store.sh). */
export const FLASH_FREE = 512 * 1024;

/* may `bytes` more go into the folder `dir`? vfs: what fs.statvfs says, for the tests */
export function flash_room(dir, bytes, vfs) {
	const v = vfs ?? fs.statvfs?.(dir);

	return !v || v.bavail * v.frsize - bytes >= min(FLASH_FREE, v.blocks * v.frsize / 4);
};

/*
 * Well-known public DNS resolvers (Google, Cloudflare, Quad9, OpenDNS).
 * cortex-report keeps these unredacted; the reachability probes default
 * to PROBE_TARGETS, which must stay a subset of this list.
 */
export const PUBLIC_RESOLVERS = [ '8.8.8.8', '8.8.4.4', '1.1.1.1', '1.0.0.1', '9.9.9.9', '149.112.112.112',
	'208.67.222.222', '208.67.220.220' ];
export const PROBE_TARGETS = [ '1.1.1.1', '8.8.8.8' ];

/* The longer ranges of a service's chart: what is kept on the USB drive that
 * the person chose for Flows (cortex.charthistory RANGES). c: a uci cursor */
export function drive_ranges(c) {
	const s = c.get_all('cortex', 'flows') ?? {};

	return s.history == '1' && s.history_drive ? [ '1w', '1m' ] : [];
};
