// Host-side tests for cortex.update: version compare, release parsing,
// SHA256SUMS, headers, settings and cron line, space and auto-install gates.
'use strict';

import * as fs from 'fs';
import * as up from 'cortex.update';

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
eq(up.classify('v2026.12.1', null), 'none', 'classify no release');

/* /etc/g2425g-release */
eq(up.parse_release_file("RELEASE=v2026.12.2\nFLAVOUR=release\n"), { release: 'v2026.12.2', flavour: 'release' }, 'release file');
eq(up.parse_release_file("RELEASE='dev-0123456789'\nFLAVOUR=\"dev\"\n"), { release: 'dev-0123456789', flavour: 'dev' }, 'quoted');
eq(up.parse_release_file("RELEASE=$(reboot)\nFLAVOUR=evil\n"), { release: null, flavour: null }, 'junk refused');
eq(up.parse_release_file(null), { release: null, flavour: null }, 'no file');

const tmp = fs.mkdtemp('/tmp/cu-test-XXXXXX');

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
eq(up.check_settings({}), { enabled: true, auto_install: false, time: '03:00', repo: up.REPO, dismissed: null }, 'defaults: daily check, no auto-install');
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
