// cortex.update: the pure parts of the firmware updater (no I/O but the
// small file readers), shared by the CLI, the rpcd object and the tests.
//
//   versions     v-tags (v2026.12.2) compared numerically per part; dev-*
//                and anything else is "unknown" and never auto-installed
//   releases     GitHub's /releases/latest JSON -> what the UI shows
//   SHA256SUMS   the hash of one asset
//   signature    SHA256SUMS.sig (Ed25519 + ML-DSA-65, checked by
//                cortex-sigverify), the release tag the signed files name
//                (install.sh's RELEASE) and when an unsigned release may
//                install
//   schedule     uci cortex-update -> the crontab line, spread by MAC, and
//                the locked rewrite of root's crontab
//   gates        free space, and whether a scheduled run may install
//   run dir      the private directory the CLI keeps its state in
//   paths        the CLI, its run dir and state files, the uci config: the
//                CLI and the rpcd object take them from here
//
// /etc/g2425g-release (written only by the firmware's ci/build.sh) is read
// in ucode only by installed() here; cortex-report imports it.
// router_seed, spread, parse_time and the crontab writer are cortex.common's
// (one copy for every cortex package), re-exported below.
// Licensed under the GNU General Public License v2.0 only.
'use strict';

import * as fs from 'fs';
import * as common from 'cortex.common';

/* the board's name: what the router reports (/tmp/sysinfo/board_name, the
   value sysupgrade -T checks); BOARD only stands in where that file is
   missing (the host tests). The firmware's ci/build.sh checks BOARD and
   ASSET against its DEVICE, and parse_version's v-tag rule against the tag
   it releases. */
export const BOARD = 'nokia,g-2425g';
export const BOARD_FILE = '/tmp/sysinfo/board_name';
export const ASSET = 'openwrt-econet-en7528-nokia_g-2425g-squashfs-sysupgrade.bin';
export const SUMS = 'SHA256SUMS';
/* the release signature over SHA256SUMS (release signature format v1, made
   by the firmware repository's release signer; the format and its own size
   limit live in cortex-sigverify's cortex-sigverify.c), the checker and the
   trusted public keys (*.pem, installed by the Makefile). SIG_MAX: the
   largest signature download (equal to SIG_MAX in cortex-sigverify.c,
   checked by the ssot guard). */
export const SIG = 'SHA256SUMS.sig';
export const SIG_MAX = 65536;
export const SIGVERIFY = '/usr/bin/cortex-sigverify';
export const KEYS_DIR = '/usr/share/cortex-update/keys';
/* the default of uci cortex-update.settings.require_signature: off while
   releases without SHA256SUMS.sig still exist (hand installs of those are
   allowed, with a warning; automatic installs never take them). A later
   release turns it on here: cortex-update.config leaves the option unset,
   so routers that keep their settings over sysupgrade follow this value. */
export const REQUIRE_SIGNATURE = false;
/*
 * The signature covers SHA256SUMS, which names files, not the release. So
 * an older signed release published again under a newer tag would pass on
 * its own. The release tag is bound through the installer the firmware's
 * ci/stamp.py stamps for each release: INSTALLER is listed in SHA256SUMS,
 * and its RELEASE='<tag>' line must name the tag cortex-update is acting
 * on (installer_release()). INSTALLER_MAX: the largest download of it.
 */
export const INSTALLER = 'install.sh';
export const INSTALLER_MAX = 262144;
/* the layout of state.json: a state written by an older cortex-update
   (no sig_url, no installer_url) is checked again, not served from the
   cache */
export const STATE_V = 3;
/* the default of uci cortex-update.settings.repo: the releases' repository */
export const REPO = 'dtechterminal/g2425g-openwrt';
/* the crontab line's marker (the package's prerm removes the line with
   crontab_update(null), so it names it only here) */
export const TAG = '# cortex-update';
/* the only default of uci cortex-update.settings.time: check_settings()
   applies it, the web UI shows the time cortex.update status sends, and
   cortex-update.config names it (checked by the tests) */
export const DEFAULT_TIME = '03:00';

/* where things live: the CLI, its private run directory (the CLI's
   --state can point elsewhere) with the check's state and the download's
   progress, the release stamp and the uci config with its section */
export const CLI = '/usr/sbin/cortex-update';
export const RUN_DIR = '/var/run/cortex-update';
/* a router with two firmware slots: its tool, and the note for one update
   that it reads (the firmware's g2425g-slots ORDER) */
export const SLOTS = '/usr/sbin/g2425g-slots';
export const SLOT_ORDER = '/tmp/g2425g-update';
export const STATE_FILE = 'state.json';
export const PROGRESS_FILE = 'progress.json';
export const RELEASE_FILE = '/etc/g2425g-release';
export const CONF = 'cortex-update';
export const SECTION = 'settings';

/* the per-router seed, spread and HH:MM: cortex.common's, one copy for
   cortex-speedtest and cortex-update */
export const router_seed = common.router_seed, spread = common.spread, parse_time = common.parse_time;

/* ---------------------------------------------------------------------
 * versions
 * ------------------------------------------------------------------ */

/* "v2026.12.2" -> [ 2026, 12, 2 ]; null for anything else */
export function parse_version(v) {
	const m = match(v ?? '', /^v([0-9]{1,9}(\.[0-9]{1,9}){0,5})$/);

	return m ? map(split(m[1], '.'), (p) => int(p)) : null;
}

/* -1, 0 or 1; null when either side is not a v-tag */
export function compare(a, b) {
	const x = parse_version(a), y = parse_version(b);

	if (!x || !y) return null;

	for (let i = 0; i < max(length(x), length(y)); i++) {
		const p = x[i] ?? 0, q = y[i] ?? 0;

		if (p != q) return p < q ? -1 : 1;
	}

	return 0;
}

/*
 * installed vs latest:
 *   upgrade  installed is an older v-tag: a real update
 *   current  the same release
 *   newer    the box runs something newer than the latest release
 *   unknown  installed is a dev build or not stamped: the release is shown,
 *            but it is never an automatic upgrade
 *   none     no release known yet
 */
export function classify(installed, latest) {
	if (!latest) return 'none';

	const c = compare(installed, latest);

	if (c == null) return 'unknown';

	return c < 0 ? 'upgrade' : c == 0 ? 'current' : 'newer';
}

/* when this image was built (epoch), or null */
export function built(file) {
	const m = match(fs.readfile(file ?? '/usr/lib/os-release') ?? '', /OPENWRT_BUILD_DATE="?([0-9]+)/);

	return m ? +m[1] : null;
}

/* is the release worth offering? A newer v-tag; over a test or dev build, whose
   name says nothing, one that was published after it was built: never an older one */
export function offered(cmp, published, built_at) {
	if (cmp != 'unknown') return cmp == 'upgrade';

	const m = match(published ?? '', /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})Z$/);

	return !built_at || (m != null && timegm({ year: +m[1], mon: +m[2], mday: +m[3], hour: +m[4], min: +m[5], sec: +m[6] }) > built_at);
}

/* /etc/g2425g-release: RELEASE=... FLAVOUR=... (shell syntax, maybe quoted;
   the firmware's ci/build.sh writes it unquoted) */
export function parse_release_file(text) {
	const out = { release: null, flavour: null };

	for (let l in split(text ?? '', '\n')) {
		const m = match(l, /^(RELEASE|FLAVOUR)=['"]?([A-Za-z0-9._+-]*)['"]?\s*$/);

		if (m) out[lc(m[1])] = m[2] != '' ? m[2] : null;
	}

	if (!(out.flavour in [ 'release', 'dev' ])) out.flavour = null;

	return out;
}

const FLAVOUR_SH = '/lib/g2425g/flavour.sh';
let image_flavour = null;	/* fixed when the image is built: asked once */

/* does the read-only image hold an SSH key (a dev build)? */
function image_key(rom_key) {
	if (rom_key == null && image_flavour == null && fs.access(FLAVOUR_SH)) {
		const p = fs.popen(`. ${FLAVOUR_SH}; g2425g_flavour`);
		const out = trim((p ? p.read('all') : '') ?? '');

		p?.close();

		if (out in [ 'dev', 'release' ])
			image_flavour = out;
	}

	if (rom_key == null && image_flavour != null)
		return image_flavour == 'dev';

	/* flavour.sh missing (or a test's key file): its rule, read here */
	return fs.stat(rom_key ?? (fs.access('/rom/etc') ? '/rom/etc/dropbear/authorized_keys' : '/etc/dropbear/authorized_keys'))?.size > 0;
}

/*
 * What runs here: { release, flavour }. The flavour comes from
 * /lib/g2425g/flavour.sh (an SSH key in the read-only image means dev). A
 * stamp that says dev also counts; when the two disagree, dev wins, as
 * dev is the one an update must not overwrite unasked.
 */
export function installed(release_file, rom_key) {
	const r = parse_release_file(fs.readfile(release_file ?? RELEASE_FILE));

	if (image_key(rom_key) || r.flavour == 'dev')
		r.flavour = 'dev';
	else
		r.flavour ??= 'release';

	/* builds from before the stamp: show the OpenWrt revision instead */
	if (!r.release) {
		const m = match(fs.readfile('/etc/openwrt_release') ?? '', /DISTRIB_REVISION='([^']+)'/);

		if (m) r.revision = m[1];
	}

	return r;
}

/* ---------------------------------------------------------------------
 * GitHub release
 * ------------------------------------------------------------------ */

function https_or(u, allow_http) {
	u = '' + (u ?? '');

	if (match(u, /^https:\/\/[A-Za-z0-9.-]+(:[0-9]+)?\/[^ \t\r\n'"\\<>]*$/)) return u;
	if (allow_http && match(u, /^http:\/\/[A-Za-z0-9.-]+(:[0-9]+)?\/[^ \t\r\n'"\\<>]*$/)) return u;

	return null;
}

function clip(s, n) {
	s = type(s) == 'string' ? s : '';

	return length(s) > n ? substr(s, 0, n) : s;
}

/*
 * /releases/latest JSON -> { tag, name, published, body, html_url,
 * asset: { name, url, size }, sums_url, sig_url, installer_url } or
 * { error }. sig_url is null for a release without SIG, installer_url for
 * one without INSTALLER. allow_http is for the host tests' fake server
 * only.
 */
export function parse_release(text, allow_http) {
	let r;

	try { r = json(text ?? ''); } catch (e) { r = null; }

	if (type(r) != 'object')
		return { error: 'GitHub sent no release data' };
	if (r.draft || r.prerelease)
		return { error: 'the latest release is a draft or pre-release' };
	if (!parse_version(r.tag_name))
		return { error: `the latest release has no v-tag (${clip(r.tag_name, 40)})` };

	const out = {
		tag: r.tag_name,
		name: clip(r.name, 200) || r.tag_name,
		published: clip(r.published_at, 40),
		body: clip(r.body, 65536),
		html_url: https_or(r.html_url, false),
		asset: null,
		sums_url: null,
		sig_url: null,
		installer_url: null
	};

	for (let a in (type(r.assets) == 'array' ? r.assets : [])) {
		if (type(a) != 'object') continue;

		if (a.name == ASSET && +a.size > 0)
			out.asset = { name: a.name, url: https_or(a.browser_download_url, allow_http), size: +a.size };
		else if (a.name == SUMS)
			out.sums_url = https_or(a.browser_download_url, allow_http);
		else if (a.name == INSTALLER)
			out.installer_url = https_or(a.browser_download_url, allow_http);
		else if (a.name == SIG) {
			out.sig_url = https_or(a.browser_download_url, allow_http);
			/* a signature with a bad link must not pass as "unsigned" */
			if (!out.sig_url)
				return { error: `release ${out.tag} has a ${SIG} with a bad download link` };
		}
	}

	if (!out.asset?.url)
		return { error: `release ${out.tag} has no ${ASSET}` };
	if (!out.sums_url)
		return { error: `release ${out.tag} has no ${SUMS}` };

	return out;
}

/* where the assets of release `tag` of `repo` (owner/name) are downloaded */
export function release_base(repo, tag) {
	return `https://github.com/${repo}/releases/download/${tag}`;
}

/*
 * May the download of release asset `name` of `tag` come from `url`? Only
 * from the GitHub release of the configured repo (checked again before
 * curl runs, whatever state.json says). allow_http (the host tests' fake
 * server) only asks for a well-formed URL.
 */
export function release_url_ok(url, repo, tag, name, allow_http) {
	if (!https_or(url, allow_http))
		return false;
	if (allow_http)
		return true;

	return lc(url) == lc(release_base(repo, tag) + '/' + name);
}

/* SHA256SUMS text -> the hex hash of `name`, or null */
export function parse_sums(text, name) {
	for (let l in split(text ?? '', '\n')) {
		const m = match(l, /^([0-9a-fA-F]{64}) [ *](.+)$/);

		if (m && trim(m[2]) == name) return lc(m[1]);
	}

	return null;
}

/*
 * The release tag the installer names: its RELEASE='<tag>' line (written by
 * the firmware's ci/stamp.py from installer/install.sh's
 * RELEASE='@RELEASE@'), or null when there is none or more than one.
 */
export function installer_release(text) {
	let tag = null;

	for (let l in split(text ?? '', '\n')) {
		const m = match(l, /^RELEASE='([A-Za-z0-9._+-]{1,64})'$/);

		if (!m) continue;
		if (tag != null) return null;

		tag = m[1];
	}

	return tag;
}

/* the Cortex version a firmware release brings: the installer's CORTEX='...'
   line (ci/stamp.py), or null for an older release */
export function installer_cortex(text) {
	return match(text ?? '', /\nCORTEX='([0-9.]{1,40})'\n/)?.[1];
}

/*
 * Does the release in state.json `st` publish a signature? true or false;
 * null for a state of an older layout (not known yet: an older
 * cortex-update checked no signature). rpcd's status sends it as
 * latest.signed; the web UI's SIGN_OLD in cortex/update.js is the null
 * case.
 */
export function release_signed(st) {
	if (type(st?.release) != 'object' || st.v != STATE_V)
		return null;

	return st.release.sig_url != null;
}

/* HTTP response headers (curl -D) -> { status, etag, remaining, reset } */
export function parse_headers(text) {
	const out = { status: null, etag: null, remaining: null, reset: null };

	for (let l in split(text ?? '', '\n')) {
		l = trim(l);

		let m = match(l, /^HTTP\/[0-9.]+ ([0-9]{3})/);

		if (m) { out.status = +m[1]; continue; }	/* the last response wins */

		m = match(l, /^([A-Za-z-]+):[ \t]*(.*)$/);

		if (!m) continue;

		const k = lc(m[1]);

		if (k == 'etag') out.etag = clip(m[2], 200);
		else if (k == 'x-ratelimit-remaining') out.remaining = +m[2];
		else if (k == 'x-ratelimit-reset') out.reset = +m[2];
	}

	return out;
}

/* ---------------------------------------------------------------------
 * settings and schedule
 * ------------------------------------------------------------------ */

const on = (v, dflt) => v == null ? dflt : (v === true || v == '1' || v == 'on' || v == 'true');

/* uci values -> { enabled, auto_install, require_signature, time, repo,
   dismissed } or { error, message } */
export function check_settings(s) {
	const out = {
		enabled: on(s?.enabled, true),
		auto_install: on(s?.auto_install, false),
		/* Cortex itself: as the firmware until someone chooses */
		cortex_auto: on(s?.cortex_auto, on(s?.auto_install, false)),
		/* the newest Cortex this router had (cortex-update writes it) */
		cortex: s?.cortex ?? null,
		require_signature: on(s?.require_signature, REQUIRE_SIGNATURE),
		time: s?.time ?? DEFAULT_TIME,
		repo: s?.repo ?? REPO,
		dismissed: s?.dismissed ?? null,
		dismissed_cortex: s?.dismissed_cortex ?? null
	};

	if (!parse_time(out.time))
		return { error: 'time', message: 'time must be HH:MM' };
	/* the lengths apart: with two repeats of up to a hundred in it, the
	   pattern took the router 58 ms to compile */
	if (!match(out.repo, /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/) || length(filter(split(out.repo, '/'), (p) => length(p) > 100)))
		return { error: 'repo', message: 'repo must be owner/name' };

	return out;
}

/*
 * The stored settings (uci cortex-update.settings), checked; the defaults
 * when uci is missing or a value is invalid. c: a uci cursor (one is
 * opened when null).
 */
export function load_settings(c) {
	if (c == null) {
		let uci;

		try { uci = require('uci'); } catch (e) { return check_settings({}); }

		c = uci.cursor();
	}

	const s = check_settings(c.get_all(CONF, SECTION) ?? {});

	return s.error ? check_settings({}) : s;
}

/* the releases' repository (owner/name): the configured one, else REPO */
export function repo(c) {
	return load_settings(c).repo;
}

/* the board this router reports, else BOARD (path is for tests) */
export function board(path) {
	return trim(fs.readfile(path ?? BOARD_FILE) ?? '') || BOARD;
}

/* the daily crontab entry, or null when checks are off: { line, minute, hour } */
export function cron_entry(s, seed, cmd) {
	s = check_settings(s);

	if (s.error || !s.enabled) return null;

	cmd ??= `${CLI} auto >/dev/null 2>&1`;

	let [ h, m ] = parse_time(s.time);

	/* a different spread than the speed test's, so the two do not line up */
	m += spread('update-' + (seed ?? ''), 15);

	if (m >= 60) {
		m -= 60;
		h = (h + 1) % 24;
	}

	return { line: `${m} ${h} * * * ${cmd} ${TAG}`, minute: m, hour: h };
}

/* crontab text with our line replaced (or removed when line is null) */
export function crontab_merge(text, line) {
	return common.crontab_merge(text, line, TAG);
}

/*
 * Put our line into root's crontab (or take it out when line is null),
 * under the lock every cortex package takes: cortex.common crontab_update.
 * path, install and lockdir are for tests. Returns { changed, ok }.
 */
export function crontab_update(line, path, install, lockdir) {
	return common.crontab_update(line, TAG, path, install, lockdir);
}

/* ---------------------------------------------------------------------
 * locks (directories with a pid file, under the run directory)
 * ------------------------------------------------------------------ */

export function alive(pid) {
	const cmd = pid > 0 ? fs.readfile(`/proc/${pid}/cmdline`) : null;

	return cmd != null && index(cmd, 'cortex-update') >= 0;
}

/* a run of `name` (check, download, install) holds its lock */
export function busy(run, name) {
	const d = `${run}/${name}.lock`;
	const st = fs.stat(d);

	if (!st) return false;

	const pid = +(fs.readfile(`${d}/pid`) ?? 0);

	return alive(pid) || (!pid && time() - st.mtime < 15);
}

/* ---------------------------------------------------------------------
 * run directory
 * ------------------------------------------------------------------ */

/* the effective uid of this process */
export function euid() {
	const m = match(fs.readfile('/proc/self/status') ?? '', /\nUid:[ \t]+[0-9]+[ \t]+([0-9]+)/);

	return m ? +m[1] : null;
}

/*
 * The state directory chooses which image is downloaded and what hash it
 * must have, so it must be ours alone: created 0700, and refused unless it
 * is a real directory (no symlink) owned by `uid` that no one else can
 * write. Returns null when it is fine, or the reason.
 */
export function run_dir_check(path, uid) {
	fs.mkdir(path, 0700);

	const st = fs.lstat(path);

	if (!st)
		return `cannot create ${path}`;
	if (st.type != 'directory')
		return `${path} is not a directory`;
	if (uid == null || st.uid != uid)
		return `${path} belongs to uid ${st.uid}, not to this process`;
	if (st.perm?.group_write || st.perm?.other_write)
		return `${path} is writable by others`;

	return null;
}

/* ---------------------------------------------------------------------
 * gates
 * ------------------------------------------------------------------ */

/* MemAvailable from /proc/meminfo text, in bytes */
export function mem_available(text) {
	const m = match(text ?? '', /MemAvailable:[ \t]+([0-9]+) kB/);

	return m ? +m[1] * 1024 : null;
}

/* room for a download of `size` bytes: both RAM and /tmp need twice that */
export function space_check(size, mem, tmp) {
	const need = 2 * size;
	/* MB as the web UI shows sizes (cortex/data.js fmtBytes: 1000-based) */
	const mb = (b) => sprintf('%.1f MB', b / 1000000);

	if (!(size > 0))
		return { ok: false, error: 'the image size is unknown' };
	if (mem != null && mem < need)
		return { ok: false, error: `not enough free memory: ${mb(mem)} available, ${mb(need)} needed` };
	if (tmp != null && tmp < need)
		return { ok: false, error: `not enough space in /tmp: ${mb(tmp)} free, ${mb(need)} needed` };

	return { ok: true };
}

/*
 * May a release whose SHA256SUMS is signed (true) or not (anything else)
 * be downloaded and installed? A signed one always (its signature was
 * checked); an unsigned one only by hand, and not when the owner set
 * require_signature. Returns { ok, reason }.
 */
export function signature_gate(signed, auto, require_signature) {
	if (signed === true)
		return { ok: true, reason: 'signed release' };
	if (auto)
		return { ok: false, reason: `this release is not signed (no ${SIG}): automatic updates install signed releases only` };
	if (require_signature)
		return { ok: false, reason: `this release is not signed (no ${SIG}), and this router accepts signed releases only (require_signature)` };

	return { ok: true, reason: 'unsigned release, installed by hand' };
}

/*
 * May a scheduled run install `latest` by itself? Only when the owner
 * turned it on, the box runs a release build, and what it runs is a real
 * v-tag older than the latest. Returns { ok, reason }.
 */
export function auto_gate(settings, inst, latest_tag) {
	if (!settings?.auto_install)
		return { ok: false, reason: 'automatic installation is off' };
	if (inst?.flavour != 'release')
		return { ok: false, reason: `this is a ${inst?.flavour ?? 'unknown'} build: updates are installed by hand only` };
	if (!latest_tag)
		return { ok: false, reason: 'no release known' };
	if (!parse_version(inst?.release))
		return { ok: false, reason: `the installed version (${inst?.release ?? 'unknown'}) is not a release tag` };

	const c = compare(inst.release, latest_tag);

	if (c >= 0)
		return { ok: false, reason: c == 0 ? 'already up to date' : 'the installed release is newer' };

	return { ok: true, reason: `${inst.release} -> ${latest_tag}` };
}
