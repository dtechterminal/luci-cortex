// Host-side tests for cortex.update: version compare, release parsing,
// SHA256SUMS, headers, settings and cron line, space and auto-install gates.
'use strict';

import * as fs from 'fs';
import * as up from 'cortex.update';

const TMP = getenv('TMPDIR') || '/tmp';
const PKG = replace(sourcepath(0, true), /\/tests$/, '');

let pass = 0, fail = 0;

function ok(c, what) {
	if (c) pass++;
	else { fail++; warn(`FAIL ${what}\n`); }
}

function eq(a, b, what) {
	ok(sprintf('%J', a) == sprintf('%J', b), `${what}: got ${sprintf('%J', a)}, want ${sprintf('%J', b)}`);
}

/* versions */
eq(up.parse_version('v2026.12.2'), [ 2026, 12, 2 ], 'parse v-tag');
eq(up.parse_version('dev-0123456789'), null, 'dev is no version');
eq(up.parse_version('2026.12.2'), null, 'no leading v');
eq(up.parse_version('v2026.12.2-rc1'), null, 'suffix refused');
eq(up.parse_version(null), null, 'null');
eq(up.compare('v2026.12.2', 'v2026.12.10'), -1, 'numeric per part, not string');
eq(up.compare('v2026.12.10', 'v2026.12.2'), 1, 'numeric per part, reversed');
eq(up.compare('v2026.12', 'v2026.12.0'), 0, 'missing part is 0');
eq(up.compare('v2026.12.2', 'v2026.12.2'), 0, 'equal');
eq(up.compare('v2027.1.1', 'v2026.12.31'), 1, 'year wins');
eq(up.compare('dev-abc', 'v2026.12.2'), null, 'dev compares as unknown');
eq(up.classify('v2026.12.1', 'v2026.12.2'), 'upgrade', 'classify upgrade');
eq(up.classify('v2026.12.2', 'v2026.12.2'), 'current', 'classify current');
eq(up.classify('v2026.12.3', 'v2026.12.2'), 'newer', 'classify newer');
eq(up.classify('dev-0123456789', 'v2026.12.2'), 'unknown', 'classify dev');
eq(up.classify(null, 'v2026.12.2'), 'unknown', 'classify unstamped');
/* a test image: only what was published after it was built */
const BUILT = timegm({ year: 2027, mon: 1, mday: 2, hour: 9, min: 34, sec: 46 });
eq(up.offered('unknown', '2026-12-31T20:26:25Z', BUILT), false, 'offered: never an older release over a test image');
eq(up.offered('unknown', '2027-01-02T12:00:00Z', BUILT), true, 'offered: a later one');
eq(up.offered('unknown', null, BUILT), false, 'offered: one without a day');
eq(up.offered('unknown', '2026-12-31T20:26:25Z', null), true, 'offered: an image that does not say when it was built, as before');
eq(up.offered('upgrade', null, BUILT) && !up.offered('current', '2027-02-01T00:00:00Z', BUILT) && !up.offered('newer', null, null), true, 'offered: with a tag, by the tag');
eq(up.classify('v2026.12.1', null), 'none', 'classify no release');

/* /etc/g2425g-release */
eq(up.parse_release_file("RELEASE=v2026.12.2\nFLAVOUR=release\n"), { release: 'v2026.12.2', flavour: 'release' }, 'release file');
eq(up.parse_release_file("RELEASE='dev-0123456789'\nFLAVOUR=\"dev\"\n"), { release: 'dev-0123456789', flavour: 'dev' }, 'quoted');
eq(up.parse_release_file("RELEASE=$(reboot)\nFLAVOUR=evil\n"), { release: null, flavour: null }, 'junk refused');
eq(up.parse_release_file(null), { release: null, flavour: null }, 'no file');

const tmp = fs.mkdtemp(`${TMP}/cu-test-XXXXXX`);

fs.writefile(`${tmp}/rel`, "RELEASE=v2026.12.1\nFLAVOUR=release\n");
fs.writefile(`${tmp}/key`, 'ssh-ed25519 AAAA test\n');
fs.writefile(`${tmp}/nokey`, '');
eq(up.installed(`${tmp}/rel`, `${tmp}/nokey`), { release: 'v2026.12.1', flavour: 'release' }, 'installed release');
eq(up.installed(`${tmp}/rel`, `${tmp}/key`).flavour, 'dev', 'a key in the image means dev, whatever the stamp says');
eq(up.installed(`${tmp}/none`, `${tmp}/none`), { release: null, flavour: 'release' }, 'unstamped release');

/* GitHub release JSON */
const REL = {
	tag_name: 'v2026.12.2', name: 'OpenWrt v2026.12.2', draft: false, prerelease: false,
	published_at: '2026-12-01T20:33:13Z', html_url: 'https://github.com/o/r/releases/tag/v2026.12.2',
	body: "## What's new\n- a",
	assets: [
		{ name: 'install.sh', size: 10, browser_download_url: 'https://github.com/o/r/install.sh' },
		{ name: up.ASSET, size: 10660097, browser_download_url: `https://github.com/o/r/releases/download/v2026.12.2/${up.ASSET}` },
		{ name: 'SHA256SUMS', size: 640, browser_download_url: 'https://github.com/o/r/releases/download/v2026.12.2/SHA256SUMS' }
	]
};
let r = up.parse_release(sprintf('%J', REL));

eq([ r.tag, r.asset?.size, r.sums_url, r.error ], [ 'v2026.12.2', 10660097, 'https://github.com/o/r/releases/download/v2026.12.2/SHA256SUMS', null ], 'parse release');
eq(up.parse_release(sprintf('%J', { ...REL, prerelease: true })).error != null, true, 'pre-release refused');
eq(up.parse_release(sprintf('%J', { ...REL, tag_name: 'nightly' })).error != null, true, 'non v-tag refused');
eq(up.parse_release(sprintf('%J', { ...REL, assets: [ REL.assets[1] ] })).error != null, true, 'no SHA256SUMS refused');
eq(up.parse_release('not json').error, 'GitHub sent no release data', 'bad json');

/* the release signature asset */
const SIGA = { name: up.SIG, size: 6000, browser_download_url: `https://github.com/o/r/releases/download/v2026.12.2/${up.SIG}` };

eq(r.sig_url, null, 'no signature asset: sig_url null');
eq(up.parse_release(sprintf('%J', { ...REL, assets: [ ...REL.assets, SIGA ] })).sig_url, SIGA.browser_download_url, 'signature asset: sig_url');
ok(up.parse_release(sprintf('%J', { ...REL, assets: [ ...REL.assets, { ...SIGA, browser_download_url: 'http://evil/s' } ] })).error != null,
	'a signature with a bad link is refused, not taken as unsigned');
ok(up.release_url_ok(SIGA.browser_download_url, 'o/r', 'v2026.12.2', up.SIG, false), 'url: the signature asset');
ok(!up.release_url_ok(SIGA.browser_download_url, 'o/r', 'v2026.12.2', up.SUMS, false), 'url: the signature is not SHA256SUMS');

/* the signature gate */
eq(up.signature_gate(true, true, true).ok, true, 'gate: signed, automatic, required');
eq(up.signature_gate(false, true, false).ok, false, 'gate: unsigned automatic refused');
eq(up.signature_gate(null, true, false).ok, false, 'gate: unknown counts as unsigned');
eq(up.signature_gate(false, false, false).ok, true, 'gate: unsigned by hand allowed');
eq(up.signature_gate(false, false, true).ok, false, 'gate: unsigned by hand refused with require_signature');
eq(up.REQUIRE_SIGNATURE, false, 'require_signature is off by default during the transition');

/* the release tag the signed files name: the stamped installer */
eq(r.installer_url, 'https://github.com/o/r/install.sh', 'parse release: installer_url');
eq(up.parse_release(sprintf('%J', { ...REL, assets: [ REL.assets[1], REL.assets[2] ] })).installer_url, null, 'no installer asset: installer_url null');
eq(up.installer_release("#!/bin/sh\nset -u\nRELEASE='v2026.12.31'\nBASE_URL='https://example.net'\n"), 'v2026.12.31', 'installer: the stamped RELEASE');
eq(up.installer_release("RELEASE='@RELEASE@'\n"), null, 'installer: an unstamped template names no release');
eq(up.installer_release("RELEASE='v1'\nRELEASE='v2'\n"), null, 'installer: two RELEASE lines name no release');
eq(up.installer_release("  RELEASE='v1'\nRELEASE=v2\n"), null, 'installer: only the exact line counts');
eq(up.installer_release(null), null, 'installer: nothing');
ok(index(fs.readfile(`${PKG}/tests/fake_server.py`), `'${up.INSTALLER}'`) >= 0, 'the fake server serves INSTALLER');

/* latest.signed in rpcd status: true, false, or null for an older state */
const SR = { tag: 'v2026.12.2', sig_url: 'https://x/s' };

eq(up.release_signed({ v: up.STATE_V, release: SR }), true, 'release_signed: signature published');
eq(up.release_signed({ v: up.STATE_V, release: { ...SR, sig_url: null } }), false, 'release_signed: no signature');
eq(up.release_signed({ release: SR }), null, 'release_signed: an older state is not known');
eq(up.release_signed({ v: 2, release: SR }), null, 'release_signed: state layout 2 is not known');
eq(up.release_signed({ v: up.STATE_V }), null, 'release_signed: no release');
ok(index(fs.readfile(`${PKG}/files/rpcd-cortex-update.uc`), 'signed: up.release_signed(st)') >= 0, 'rpcd status sends release_signed() as latest.signed');

/* the web UI's fallback for an older cortex-update (cortex/update.js
   SIGN_OLD): an older state means "not known", and such a router refuses
   nothing */
const ujs = fs.readfile(`${PKG}/../luci-app-cortex/htdocs/luci-static/resources/cortex/update.js`) ?? '';
const sold = match(ujs, /const SIGN_OLD = \{ signed: (null|true|false), require_signature: (true|false) \};/);

ok(sold != null, 'update.js has SIGN_OLD');
eq(sold?.[1], sprintf('%J', up.release_signed({ release: SR })), 'update.js SIGN_OLD.signed is release_signed() of an older state');
eq(sold?.[2], 'false', 'update.js SIGN_OLD.require_signature: an older cortex-update refuses nothing');

/* the UI's answers, checked by md-test.js: status as rpcd builds it */
const ui_cases = getenv('UI_CASES');

if (ui_cases) {
	const st = (signed, req) => ({ available: true, latest: { tag: 'v2026.12.2', signed: signed },
		settings: { enabled: true, auto_install: false, require_signature: req, time: up.DEFAULT_TIME } });
	const SV = { v: up.STATE_V, release: SR }, UV = { v: up.STATE_V, release: { ...SR, sig_url: null } };

	fs.writefile(ui_cases, sprintf('%J', [
		{ what: 'signed release', status: st(up.release_signed(SV), false), unsigned: false, may: true },
		{ what: 'signed release, signed only', status: st(up.release_signed(SV), true), unsigned: false, may: true },
		{ what: 'unsigned release', status: st(up.release_signed(UV), up.check_settings({}).require_signature), unsigned: true, may: !up.REQUIRE_SIGNATURE },
		{ what: 'unsigned release, signed only', status: st(up.release_signed(UV), up.check_settings({ require_signature: '1' }).require_signature), unsigned: true, may: false },
		{ what: 'an older state', status: st(up.release_signed({ release: SR }), true), unsigned: false, may: true },
		{ what: 'an older cortex-update (no signed, no require_signature)', status: { available: true, latest: { tag: 'v2026.12.2' }, settings: { enabled: true } }, unsigned: false, may: true },
		{ what: 'nothing available', status: { ...st(true, false), available: false }, unsigned: false, may: false }
	]));
}

const http = { ...REL, assets: [ { ...REL.assets[1], browser_download_url: 'http://evil/x.bin' }, REL.assets[2] ] };

eq(up.parse_release(sprintf('%J', http)).error != null, true, 'http asset URL refused');
eq(up.parse_release(sprintf('%J', http), true).asset.url, 'http://evil/x.bin', 'http allowed for tests only');
eq(up.parse_release(sprintf('%J', { ...REL, assets: [ { ...REL.assets[1], browser_download_url: "https://x/'; reboot; '" }, REL.assets[2] ] })).error != null, true, 'quote in URL refused');

/* SHA256SUMS */
const H = 'ab' + substr('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', 2);
eq(up.parse_sums(`${'1' + substr(H, 1)}  install.sh\n${H}  ${up.ASSET}\n`, up.ASSET), H, 'sums');
eq(up.parse_sums(`${uc(H)} *${up.ASSET}\n`, up.ASSET), H, 'sums binary mode, upper case');
eq(up.parse_sums(`${H}  other.bin\n`, up.ASSET), null, 'sums missing');

/* headers */
eq(up.parse_headers('HTTP/2 403\r\netag: "x"\r\nx-ratelimit-remaining: 0\r\nx-ratelimit-reset: 1800000000\r\n'),
	{ status: 403, etag: '"x"', remaining: 0, reset: 1800000000 }, 'headers');
eq(up.parse_headers('HTTP/1.1 302 Found\r\n\r\nHTTP/1.1 200 OK\r\n').status, 200, 'last status wins');

/* settings and cron */
eq(up.check_settings({}), { enabled: true, auto_install: false, cortex_auto: false, cortex: null, require_signature: up.REQUIRE_SIGNATURE, time: '03:00', repo: up.REPO, dismissed: null, dismissed_cortex: null }, 'defaults: daily check, no auto-install');
eq([ up.check_settings({ auto_install: '1' }).cortex_auto, up.check_settings({ auto_install: '1', cortex_auto: '0' }).cortex_auto ], [ true, false ], 'Cortex follows auto_install until someone chooses');
eq([ up.installer_cortex("#!/bin/sh\nRELEASE='v1'\nCORTEX='1.2.3'\nx"), up.installer_cortex("RELEASE='v1'\n") ], [ '1.2.3', null ], 'the Cortex version in the installer');
eq(up.check_settings({ require_signature: '1' }).require_signature, true, 'require_signature on');
eq(up.check_settings({ require_signature: '0' }).require_signature, false, 'require_signature off');
eq(up.check_settings({ time: '25:00' }).error, 'time', 'bad time');
eq(up.check_settings({ repo: 'a/b;reboot' }).error, 'repo', 'bad repo');
const e1 = up.cron_entry({}, '00:11:22:33:44:55');
const e2 = up.cron_entry({}, '00:11:22:33:44:66');

ok(e1.hour == 3 && e1.minute >= 0 && e1.minute < 15, `cron 03:00 + spread: ${e1.line}`);
ok(match(e1.line, /^[0-9]+ 3 \* \* \* \/usr\/sbin\/cortex-update auto .*# cortex-update$/), `cron line: ${e1.line}`);
eq(up.cron_entry({}, '00:11:22:33:44:55'), e1, 'cron stable per MAC');
eq(up.cron_entry({ time: '23:59' }, 'x').hour in [ 23, 0 ], true, 'wraps midnight');
eq(up.cron_entry({ enabled: '0' }, 'x'), null, 'off: no line');
eq(up.crontab_merge('1 2 * * * a\n5 3 * * * old # cortex-update\n', 'L # cortex-update'), '1 2 * * * a\nL # cortex-update\n', 'merge replace');
eq(up.crontab_merge('5 3 * * * old # cortex-update\n', null), '', 'merge remove');

/* the router seed: first MAC that is set and not all zeros */
const nd = fs.mkdtemp(`${TMP}/cu-net-XXXXXX`);

eq(up.router_seed(nd), null, 'seed: no interfaces');
fs.mkdir(`${nd}/eth0`); fs.writefile(`${nd}/eth0/address`, '00:00:00:00:00:00\n');
fs.mkdir(`${nd}/br-lan`); fs.writefile(`${nd}/br-lan/address`, '\n');
fs.mkdir(`${nd}/lan1`); fs.writefile(`${nd}/lan1/address`, '00:11:22:33:44:77\n');
eq(up.router_seed(nd), '00:11:22:33:44:77', 'seed: zero and empty MACs skipped');
fs.writefile(`${nd}/eth0/address`, '00:11:22:33:44:55\n');
eq(up.router_seed(nd), '00:11:22:33:44:55', 'seed: eth0 first');
system(`rm -rf ${nd}`);

/* the locked crontab writer (crontab - replaced by cat) */
const ct = fs.mkdtemp(`${TMP}/cu-cron-XXXXXX`);
const cf = `${ct}/crontabs/root`, lk = `${ct}/lock`, inst_cmd = `cat > ${cf}`;

fs.mkdir(`${ct}/crontabs`);
fs.writefile(cf, '1 2 * * * other\n');
eq(up.crontab_update('L # cortex-update', cf, inst_cmd, lk), { changed: true, ok: true }, 'crontab: line added');
eq(fs.readfile(cf), '1 2 * * * other\nL # cortex-update\n', 'crontab: other lines kept');
ok(!fs.access(lk), 'crontab: lock released');
eq(up.crontab_update('L # cortex-update', cf, inst_cmd, lk), { changed: false, ok: true }, 'crontab: unchanged, not rewritten');
fs.mkdir(lk);
system(`touch -d '-60 seconds' ${lk}`);
eq(up.crontab_update(null, cf, inst_cmd, lk), { changed: true, ok: true }, 'crontab: a stale lock is taken over');
eq(fs.readfile(cf), '1 2 * * * other\n', 'crontab: line removed');
ok(!fs.access(lk), 'crontab: stale lock gone');
eq(up.crontab_update('L # cortex-update', cf, 'exit 3', lk).ok, false, 'crontab: a failing crontab is reported');
/* a crontab that exits unread: more than a pipe buffer must fail the write, not kill us (SIGPIPE) */
const pipe0 = signal('PIPE');
let big = '';
for (let i = 0; i < 4000; i++) big += `${i % 60} 1 * * * /bin/true padding-padding-padding ${i}\n`;
fs.writefile(cf, big);
eq(up.crontab_update('L # cortex-update', cf, 'exit 0', lk).ok, false, 'crontab: an unread write is reported');
ok(!fs.access(lk), 'crontab: lock released after an unread write');
eq(signal('PIPE'), pipe0, 'crontab: SIGPIPE action restored');
eq(up.crontab_update('L # cortex-update', cf, 'exit 3', lk).ok, false, 'crontab: unread and failing is reported');
ok(!fs.access(lk), 'crontab: lock released after a failed write');
/* a stale lock that cannot be removed: waits about 5 s, then writes unlocked */
fs.mkdir(lk); fs.writefile(`${lk}/junk`, 'x');
system(`touch -d '-60 seconds' ${lk}`);
const t0 = time();
eq(up.crontab_update('L # cortex-update', cf, inst_cmd, lk), { changed: true, ok: true }, 'crontab: a stuck lock does not block the write');
ok(time() - t0 >= 4, `crontab: a stuck lock is waited for (${time() - t0} s)`);
ok(fs.access(`${lk}/junk`), 'crontab: a lock that is not ours is left alone');
system(`rm -rf ${ct}`);

/* download URLs: only the configured repo's release assets */
const GH = `https://github.com/o/r/releases/download/v2026.12.2/${up.ASSET}`;

eq(up.release_url_ok(GH, 'o/r', 'v2026.12.2', up.ASSET, false), true, 'url: the release asset');
eq(up.release_url_ok(replace(GH, 'o/r', 'O/R'), 'o/r', 'v2026.12.2', up.ASSET, false), true, 'url: GitHub names are case-insensitive');
eq(up.release_url_ok(replace(GH, 'o/r', 'x/r'), 'o/r', 'v2026.12.2', up.ASSET, false), false, 'url: other repo refused');
eq(up.release_url_ok(replace(GH, 'github.com', 'evil.example'), 'o/r', 'v2026.12.2', up.ASSET, false), false, 'url: other host refused');
eq(up.release_url_ok(GH, 'o/r', 'v2026.12.3', up.ASSET, false), false, 'url: other tag refused');
eq(up.release_url_ok(GH, 'o/r', 'v2026.12.2', up.SUMS, false), false, 'url: other asset name refused');
eq(up.release_url_ok(replace(GH, 'https:', 'http:'), 'o/r', 'v2026.12.2', up.ASSET, false), false, 'url: http refused');
eq(up.release_url_ok('file:///etc/passwd', 'o/r', 'v2026.12.2', up.ASSET, true), false, 'url: not http(s) refused even in test mode');
eq(up.release_url_ok(null, 'o/r', 'v2026.12.2', up.ASSET, false), false, 'url: missing');

/* the run directory */
const rd = fs.mkdtemp(`${TMP}/cu-run-XXXXXX`);
const me = up.euid();

ok(me != null, 'euid read');
eq(up.run_dir_check(`${rd}/run`, me), null, 'run dir: created and accepted');
eq(fs.lstat(`${rd}/run`).perm.group_read || fs.lstat(`${rd}/run`).perm.other_read, false, 'run dir: created 0700');
ok(up.run_dir_check(`${rd}/run`, me + 1) != null, 'run dir: other owner refused');
system(`ln -s run ${rd}/link`);
ok(index(up.run_dir_check(`${rd}/link`, me) ?? '', 'not a directory') >= 0, 'run dir: symlink refused');
fs.writefile(`${rd}/file`, '');
ok(up.run_dir_check(`${rd}/file`, me) != null, 'run dir: file refused');
fs.mkdir(`${rd}/gw`);
system(`chmod 0777 ${rd}/gw`);
ok(index(up.run_dir_check(`${rd}/gw`, me) ?? '', 'writable by others') >= 0, 'run dir: world-writable refused');
system(`rm -rf ${rd}`);

eq(up.check_settings({}).time, up.DEFAULT_TIME, 'default time is DEFAULT_TIME');
eq(up.DEFAULT_TIME, '03:00', 'the update default time is 03:00');

/* the stored settings through a uci cursor (section 'settings') */
const cur = (v) => ({ get_all: (c, s) => c == up.CONF && s == up.SECTION ? v : null });

eq(up.load_settings(cur({ repo: 'example/fork', time: '4:30' })).repo, 'example/fork', 'settings: repo from section settings');
eq(up.load_settings(cur({ repo: 'example/fork', time: '4:30' })).time, '4:30', 'settings: time from section settings');
eq(up.load_settings(cur(null)).time, up.DEFAULT_TIME, 'settings: none stored -> DEFAULT_TIME');
eq(up.load_settings(cur({ repo: 'bad repo' })).repo, up.REPO, 'settings: an invalid value -> the defaults');
eq(up.repo(cur(null)), up.REPO, 'repo: default REPO');
eq(up.repo(cur({ repo: 'example/fork' })), 'example/fork', 'repo: the configured fork');

/* the release URL builder */
eq(up.release_base('example/fork', 'v2026.12.2'), 'https://github.com/example/fork/releases/download/v2026.12.2', 'release_base');
ok(up.release_url_ok(`${up.release_base('example/fork', 'v1')}/${up.ASSET}`, 'example/fork', 'v1', up.ASSET), 'release_url_ok: the release_base URL');

/* the board: the router's own name, BOARD only without one */
fs.writefile(`${tmp}/board_name`, 'other,board\n');
eq(up.board(`${tmp}/board_name`), 'other,board', 'board: from board_name');
eq(up.board(`${tmp}/no-board_name`), up.BOARD, 'board: fallback BOARD');

/* the package's files agree with the module */
const conf = fs.readfile(`${PKG}/files/cortex-update.config`);

eq(match(conf, /option time '([^']*)'/)?.[1], up.DEFAULT_TIME, 'config: time is DEFAULT_TIME');
eq(match(conf, /option repo '([^']*)'/)?.[1], up.REPO, 'config: repo is REPO');
ok(index(conf, `config settings '${up.SECTION}'`) >= 0, 'config: the settings section');
/* left unset, so the default is REQUIRE_SIGNATURE also on routers that
   keep this conffile over sysupgrade */
ok(!match(conf, /\n[ \t]*option[ \t]+require_signature/), 'config: require_signature is not set (the default is REQUIRE_SIGNATURE)');
ok(match(conf, /\n[ \t]*#option require_signature '[01]'/) != null, 'config: require_signature is documented, commented out');
eq(match(fs.readfile(`${PKG}/files/uci-defaults/50-cortex-update-repo`), /settings\.repo='([^']*)'/)?.[1], up.REPO, 'uci-defaults: migrates to REPO');

const mk = fs.readfile(`${PKG}/Makefile`);

ok(index(mk, `./files/cortex-update.uc $(1)${up.CLI}`) >= 0, 'Makefile: the CLI installed at CLI');
ok(index(mk, '+cortex-common') >= 0, 'Makefile: DEPENDS on cortex-common');
ok(index(mk, '+cortex-sigverify') >= 0, 'Makefile: DEPENDS on cortex-sigverify');
ok(index(mk, `./files/keys/*.pem $(1)${up.KEYS_DIR}/`) >= 0, 'Makefile: the keys installed at KEYS_DIR');
ok(length(fs.lsdir(`${PKG}/files/keys`) ?? []) >= 2, 'the trusted keys ship (one per algorithm at least)');
ok(index(fs.readfile(`${PKG}/../cortex-sigverify/Makefile`) ?? '', `$(1)${up.SIGVERIFY}\n`) >= 0, 'cortex-sigverify Makefile: installed at SIGVERIFY');
ok(index(mk, "import { crontab_update } from 'cortex.update'; crontab_update(null);") >= 0, 'Makefile: prerm removes the line through the module');
ok(index(mk, `'${up.TAG}'`) < 0, 'Makefile: no copy of the crontab marker');
ok(index(mk, 'lib/upgrade/keep.d') < 0 && !fs.access(`${PKG}/files/cortex-update.keep`), 'conffiles is the only keep list');
ok(index(mk, `define Package/cortex-update/conffiles\n/etc/config/${up.CONF}\nendef`) >= 0, 'Makefile: conffiles names the config');

/* space */
eq(up.mem_available('MemTotal: 1 kB\nMemAvailable:      87976 kB\n'), 87976 * 1024, 'MemAvailable');
eq(up.space_check(15e6, 87e6, 107e6).ok, true, 'room for 15 MB');
eq(up.space_check(15e6, 20e6, 107e6).ok, false, 'RAM under 2x refused');
eq(up.space_check(15e6, 87e6, 29e6).ok, false, '/tmp under 2x refused');
eq(up.space_check(0, 87e6, 107e6).ok, false, 'unknown size refused');

/* the auto-install gate */
const S1 = { auto_install: true }, S0 = { auto_install: false };
const RL = { release: 'v2026.12.1', flavour: 'release' };

eq(up.auto_gate(S1, RL, 'v2026.12.2').ok, true, 'gate: release, older v-tag, on');
eq(up.auto_gate(S0, RL, 'v2026.12.2').ok, false, 'gate: auto_install off');
eq(up.auto_gate(S1, { ...RL, flavour: 'dev' }, 'v2026.12.2').ok, false, 'gate: dev never');
eq(up.auto_gate(S1, { release: 'dev-0123456789', flavour: 'release' }, 'v2026.12.2').ok, false, 'gate: dev-* version never');
eq(up.auto_gate(S1, { release: null, flavour: 'release' }, 'v2026.12.2').ok, false, 'gate: unknown version never');
eq(up.auto_gate(S1, { ...RL, release: 'v2026.12.2' }, 'v2026.12.2').ok, false, 'gate: same');
eq(up.auto_gate(S1, { ...RL, release: 'v2026.12.3' }, 'v2026.12.2').ok, false, 'gate: newer installed');
eq(up.auto_gate(S1, RL, null).ok, false, 'gate: no release');

system(`rm -rf ${tmp}`);

print(`cortex.update: ${pass} passed, ${fail} failed\n`);
exit(fail ? 1 : 0);
