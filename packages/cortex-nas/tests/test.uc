// Host tests for cortex.nas (pure functions).
'use strict';

import { readfile } from 'fs';
import * as nas from 'cortex.nas';

let fails = 0, n = 0;

function eq(name, got, want) {
	n++;
	if (sprintf('%J', got) != sprintf('%J', want)) {
		fails++;
		print(`FAIL ${name}\n  got:  ${sprintf('%J', got)}\n  want: ${sprintf('%J', want)}\n`);
	}
}

const mounts = nas.parse_mounts(
	'/dev/root /rom squashfs ro,relatime 0 0\n' +
	'/dev/ubi0_1 /overlay ubifs rw,noatime 0 0\n' +
	'/dev/sdb1 /mnt/sdb1 exfat rw,relatime,fmask=0022 0 0\n' +
	'/dev/sda1 /mnt/my\\040disk ntfs3 ro,relatime 0 0\n' +
	'/dev/sdc /mnt/sdc vfat rw 0 0\n');

eq('mounts', mounts, [
	{ device: '/dev/sdb1', mount: '/mnt/sdb1', type: 'exfat', ro: false },
	{ device: '/dev/sda1', mount: '/mnt/my disk', type: 'ntfs3', ro: true },
	{ device: '/dev/sdc', mount: '/mnt/sdc', type: 'vfat', ro: false } ]);

const info = nas.parse_block_info(
	'/dev/ubiblock0_0: UUID="x" VERSION="4.0" MOUNT="/rom" TYPE="squashfs"\n' +
	'/dev/sda1: UUID="1234-ABCD" LABEL="Movies" VERSION="1.0" MOUNT="/mnt/my disk" TYPE="ntfs"\n' +
	'/dev/sdb1: UUID="5678" LABEL="movies!" TYPE="exfat"\n');

eq('block info', info['/dev/sda1'], { label: 'Movies', uuid: '1234-ABCD', type: 'ntfs' });

eq('df', nas.parse_df('Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 1000 400 600 40% /mnt/my disk\n'),
	{ '/mnt/my disk': { size: 1024000, used: 409600, avail: 614400 } });

eq('share names unique', map(nas.shares(mounts, info), (s) => [ s.id, s.name, s.path ]),
	[ [ 'sda1', 'Movies', '/mnt/my disk' ], [ 'sdb1', 'movies 2', '/mnt/sdb1' ], [ 'sdc', 'sdc', '/mnt/sdc' ] ]);
eq('share name strips', nas.share_name('a;b[c]=%#', '/dev/sda1'), 'abc');
eq('share name empty label', nas.share_name('###', '/dev/sdd2'), 'sdd2');

eq('config defaults', nas.parse_config(null), { enabled: true, access: 'password', username: 'nas', password: '', readonly: false });
eq('config bad values', nas.parse_config({ access: 'x', username: 'Bad User', enabled: '0' }).access, 'password');

const pw = nas.ksmbd_uci({ access: 'password', readonly: false }, nas.shares(slice(mounts, 0, 1), info));
eq('uci password', pw, "# written by cortex-nas: the USB disks shared on the LAN\n\nconfig share 'usb_sdb1'\n\toption name 'movies'\n\toption path '/mnt/sdb1'\n" +
	"\toption comment 'USB disk sdb1'\n\toption browseable 'yes'\n\toption force_root '1'\n\toption create_mask '0666'\n\toption dir_mask '0777'\n\toption veto_files '/.dttos*/'\n" +
	"\toption read_only 'no'\n\toption writeable 'yes'\n\toption guest_ok 'no'\n");
eq('uci guest ro', !!match(nas.ksmbd_uci({ access: 'guest', readonly: true }, nas.shares(mounts, info)), /read_only 'yes'\n\toption guest_ok 'yes'/), true);
eq('uci quote', !!match(nas.ksmbd_uci({ access: 'guest' }, [ { id: 'x', name: "it's", path: '/mnt/x', device: '/dev/sdx' } ]), /option name 'it'\\''s'/), true);

eq('password short', nas.valid_password('short'), false);
eq('password ok', nas.valid_password('long enough'), true);

eq('password long', nas.valid_password(sprintf('%64s', 'x')), true);
eq('password too long', nas.valid_password(sprintf('%65s', 'x')), false);
eq('password control', nas.valid_password('long enough\n'), false);

/* single sources: the copies nas.uc's facts have */
{
	const pkg = replace(sourcepath(0, true), /\/tests$/, '');
	const conf = {};

	for (let l in split(readfile(`${pkg}/files/cortex-nas.config`) ?? '', '\n')) {
		const m = match(l, /^[ \t]+option ([a-z]+) '([^']*)'/);
		if (m) conf[m[1]] = m[2];
	}

	eq('config ships DEFAULTS', nas.parse_config(conf), nas.DEFAULTS);
	eq('config names every default', sort(keys(conf)), sort(keys(nas.DEFAULTS)));

	/* keep.d lists only what is not a conffile (sysupgrade keeps those) */
	const mk = readfile(`${pkg}/Makefile`) ?? '';
	const at = index(mk, '/conffiles\n');
	const conffiles = at < 0 ? [] : filter(split(substr(mk, at + 11, index(substr(mk, at), 'endef') - 11), '\n'), length);
	const keep = filter(split(readfile(`${pkg}/files/cortex-nas.keep`) ?? '', '\n'), length);

	eq('conffiles', conffiles, [ '/etc/config/cortex-nas' ]);
	eq('keep file has no conffile', filter(keep, (k) => k in conffiles), []);

	/* the web UI's fallbacks (for a router that does not send them yet) */
	const js = readfile(`${pkg}/../luci-app-cortex/htdocs/luci-static/resources/view/cortex/set/storage.js`) ?? '';
	const fb = match(js, /const FALLBACK = \{ access_modes: \[ ([^]]*) \], pw_min: ([0-9]+), pw_max: ([0-9]+) \}/);

	eq('storage.js FALLBACK', fb ? [ map(split(fb[1], ', '), (x) => replace(x, /'/g, '')), +fb[2], +fb[3] ] : null,
		[ nas.ACCESS, nas.PW_MIN, nas.PW_MAX ]);
}

print(`${n - fails}/${n} passed\n`);
if (fails) exit(1);
