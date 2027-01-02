// Host tests of cortex.bundle: what a release means for a router, what an
// update may touch and which services start again. The installation itself
// is tested with the real apk in DTTOS-wrt-main tools/test/cortex-install.
'use strict';

import * as fs from 'fs';
import * as cx from 'cortex.bundle';

let fails = 0;

function eq(a, b, what) {
	if (sprintf('%J', a) != sprintf('%J', b)) {
		print(`FAIL ${what}: ${sprintf('%J', a)}, want ${sprintf('%J', b)}\n`);
		fails++;
	}
}

const has = (o, text, what) => index(o?.error ?? '', text) >= 0 || eq(o, text, what);

eq(cx.version_ok('1.431.17'), '1.431.17', 'version');
for (let v in [ null, '', '1.2.3-rc1', 'v1.2.3', '1;x', 7 ]) eq(cx.version_ok(v), null, `version ${v}`);

/* GitHub's answer */
const REL = { tag_name: 'v1.2.3', published_at: 'x', body: 'b', html_url: 'javascript:x', assets: [ { name: 'cortex.json' }, { name: 'SHA256SUMS' } ] };
const rel = (o) => cx.parse_release(sprintf('%J', { ...REL, ...o }));

eq([ rel({}).version, rel({}).signed, rel({}).html_url ], [ '1.2.3', false, null ], 'release: unsigned, odd link dropped');
eq(rel({ assets: [ ...REL.assets, { name: 'SHA256SUMS.sig' } ] }).signed, true, 'release: signed');
has(rel({ prerelease: true }), 'pre-release', 'a pre-release is not for routers');
has(rel({ assets: [] }), 'has no cortex.json', 'no manifest');
has(cx.parse_release('<html>'), 'no release data', 'not JSON');

/* the manifest */
const M = { format: 1, version: '1.2.3', level: 2, firmware: { 'a/b': 'v2027.1.5', 'c/d': null, 'e/f': 'v1;rm' }, files: { mips: { name: 'cortex-mips.tar', size: 5 }, x: { name: '../x', size: 5 } } };
const man = (o) => cx.parse_manifest(sprintf('%J', { ...M, ...o }), 'v1.2.3');

eq(keys(man({}).files), [ 'mips' ], 'manifest: a file with an odd name is not there');
has(man({ version: '1.2.2' }), 'published again', 'manifest: an old release under a new tag');
has(man({ format: 2 }), 'newer updater', 'manifest: a later format');
has(man({ level: null }), 'what it needs', 'manifest: no level');

/* what it means here */
const inst = (v, l, a) => ({ version: v, level: l, arch: a ?? [ 'mips', 'noarch' ] });
const off = (i, repo) => { const o = cx.offer(man({}), i, repo ?? 'a/b'); return [ o.compare, o.available, o.needs ]; };

eq(off(inst('1.2.2', 2)), [ 'upgrade', true, null ], 'newer');
eq(off(inst('1.2.3', 2)), [ 'current', false, null ], 'the same');
eq(off(inst('1.3.0', 2)), [ 'newer', false, null ], 'older is never offered');
eq(off(inst('1.2.2', 1)), [ 'upgrade', false, { firmware: 'v2027.1.5' } ], 'needs firmware');
eq(off(inst('1.2.2', 1), 'c/d'), [ 'upgrade', false, { firmware: null } ], 'needs firmware that is not released');
eq(off(inst('1.2.2', 1), 'e/f'), [ 'upgrade', false, { firmware: null } ], 'an odd tag is not shown');
eq(off(inst('1.2.2', 2, [ 'arm' ])), [ 'upgrade', false, null ], 'nothing for this processor');
eq(cx.offer(null, inst('1.2.2', 2), 'a/b').available, false, 'no release known');

eq(map([ [ 'back', 'health', 0 ], [ 'back', 'cut', 1 ], [ 'back', 'cut', 2 ], [ 'ok', '', 0 ] ],
	(l) => !!cx.failed_before({ result: l[0], why: l[1], cuts: l[2], to: '1.2.3' }, '1.2.3')), [ true, false, true, false ], 'a failed version is not tried again, after a power cut once');

/* what is in the tar */
const I = { format: 1, version: '1.2.3', level: 1, arch: 'mips', packages: { 'cortex-x': '1-r1' } };
const info = (o, v) => cx.parse_info(sprintf('%J', { ...I, ...o }), [ 'mips' ], v ?? '1.2.3');

eq(info({}).error, null, 'info');
has(info({}, '1.2.4'), 'not 1.2.4', 'info: another version');
has(info({ arch: 'arm' }), 'not for this router', 'info: another processor');
has(info({ packages: { 'x; reboot': '1' } }), 'odd name', 'info: odd name');

/* apk's plan: only our packages */
const P = '(1/2) Upgrading cortex-x (1-r1 -> 1-r2)\n(2/2) Installing cortex-y (1-r1)\nOK: 3 MiB';

eq(cx.parse_plan(P, [ 'cortex-x', 'cortex-y' ]).steps, [ { op: 'upgrading', name: 'cortex-x' }, { op: 'installing', name: 'cortex-y' } ], 'plan');
has(cx.parse_plan(P, [ 'cortex-x' ]), 'cortex-y of the firmware', 'plan: another package');

/* services */
const d = `${getenv('TMPDIR') ?? '/tmp'}/cortex-bundle.${time()}`;

for (let p in [ '', '/usr', '/usr/sbin', '/usr/share', '/usr/share/ucode', '/usr/share/ucode/cortex' ]) fs.mkdir(d + p);
fs.writefile(`${d}/usr/sbin/a`, "import { x } from 'cortex.one';\n");
fs.writefile(`${d}/usr/share/ucode/cortex/one.uc`, "import * as t from 'cortex.two';\n");
fs.writefile(`${d}/usr/share/ucode/cortex/two.uc`, '');
eq(sort(keys(cx.uses('/usr/sbin/a', d))), [ '/usr/sbin/a', '/usr/share/ucode/cortex/one.uc', '/usr/share/ucode/cortex/two.uc' ], 'uses: modules of modules');

const svc = (pid) => cx.services({ a: { instances: { i: { running: true, pid, command: [ '/usr/sbin/a', '-x' ] } } } }, [ 'a', 'gone' ], d);

eq(cx.stale(svc(1), svc(1), [ '/usr/share/ucode/cortex/two.uc' ]), [ 'a' ], 'a service whose module changed starts again');
eq(cx.stale(svc(1), svc(2), [ '/usr/share/ucode/cortex/two.uc' ]), [], 'not twice');
eq(cx.stale(svc(1), svc(1), [ '/www/x.js' ]), [], 'others go on');

/* start scripts that an update took away */
const g = trim(fs.popen('mktemp -d', 'r').read('all'));
system(`mkdir -p ${g}/lib/apk/db ${g}/etc/init.d ${g}/etc/rc.d`);
fs.writefile(`${g}/lib/apk/db/installed`, 'C:x\nP:cortex-a\nV:1\nF:etc/init.d\nR:cortex-old\na:0:0:755\nZ:x\nR:cortex-stays\nF:etc/init.d/sub\nR:no\nF:usr/sbin\nR:cortex-tool\n\n' +
	'C:x\nP:dropbear\nF:etc/init.d\nR:dropbear\n\nC:x\nP:cortex-by-hand\nF:etc/init.d\nR:by-hand\n\nC:x\nP:cortex-b\nR:top\nF:etc/init.d\nR:$(reboot)\nR:cortex-b\n\n');
for (let n in [ 'cortex-stays', 'cortex-b' ]) fs.writefile(`${g}/etc/init.d/${n}`, '');
for (let n in [ 'S95cortex-old', 'K9cortex-old', 'S95cortex-older', 'S95cortex-stays', 'S19dropbear', 'S50by-hand' ]) fs.symlink('../init.d/' + replace(n, /^[SK][0-9]+/, ''), `${g}/etc/rc.d/${n}`);
fs.writefile(`${g}/etc/rc.d/S11cortex-old`, 'a file, no link');
const own = cx.scripts([ 'cortex-a', 'cortex-b' ], g);
eq(own, [ 'cortex-old', 'cortex-stays', 'cortex-b' ], 'the start scripts of our packages, none of the firmware or of a person');
eq(map(cx.gone(own, g), (s) => [ s.name, sort(s.links) ]), [ [ 'cortex-old', [ '/etc/rc.d/K9cortex-old', '/etc/rc.d/S95cortex-old' ] ] ], 'the one that is gone, with its links only');
eq([ cx.scripts([ 'cortex-a' ], g + '/none'), cx.gone([], g), cx.gone([ '../x', '' ], g) ], [ [], [], [] ], 'nothing to say');
system(`rm -rf ${g}`);
system(`rm -rf '${d}'`);

eq(cx.grants({ g: { read: { ubus: { o: [ 'f' ] } }, write: { uci: [ 'c' ] } } }),
	[ { scope: 'access-group', objects: [ [ 'g', 'read' ], [ 'g', 'write' ] ] }, { scope: 'ubus', objects: [ [ 'o', 'f' ] ] }, { scope: 'uci', objects: [ [ 'c', 'write' ] ] } ], 'rights of an ACL file');

/* the web UI's copy of the phases */
const js = fs.readfile(`${ARGV[0]}/packages/luci-app-cortex/htdocs/luci-static/resources/cortex/update.js`);

eq(match(js, /const CORTEX_BUSY = \[ ([^\]]*) \]/)?.[1], join(', ', map(cx.BUSY, (b) => `'${b}'`)), "update.js CORTEX_BUSY is cortex.bundle's BUSY");

print(fails ? `${fails} failed\n` : 'ok   cortex.bundle\n');
exit(fails ? 1 : 0);
