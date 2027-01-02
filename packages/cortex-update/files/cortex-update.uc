#!/usr/bin/ucode -S
// cortex-update: firmware updates from the project's GitHub releases.
//
//   cortex-update check [--force] [--max-age S] [--background]
//       ask GitHub for the latest release (cached: ETag, at most one
//       request a minute even with --force, and none while rate-limited)
//       and write state.json in the run dir (cortex.update RUN_DIR)
//   cortex-update download [--wait]
//       fetch the latest release's sysupgrade image into the run dir
//       (/var/run is in /tmp), check its SHA-256 against SHA256SUMS and run
//       sysupgrade -T; progress in the run dir's progress.json
//       (in the background unless --wait). SHA256SUMS itself must carry a
//       valid release signature (cortex.update SIG, checked with
//       cortex-sigverify against the keys in cortex.update KEYS_DIR) before
//       any hash in it is trusted, and the signed files must name the
//       release's own tag (the installer's RELEASE line, cortex.update
//       INSTALLER), so an older signed release published again under a
//       newer tag is refused; a release without a signature is installed by
//       hand only, never automatically, and not at all with
//       require_signature (cortex.update signature_gate)
//   cortex-update install [--force-flavour] [--replace-stock] [--wait]
//       check the downloaded image again and start sysupgrade (settings
//       kept) detached; refused on a dev build without --force-flavour.
//       The checks run in the background unless --wait; the phases
//       (verifying, installing, failed) go to progress.json.
//       On a router with two firmware slots the update may replace the
//       stock firmware only with --replace-stock: a person has agreed to
//       lose it. For this image only, and never from "auto"
//   cortex-update auto         the daily cron run: check, and install
//                              only when auto_install allows it
//   cortex-update boot         the run some minutes after a start: check; a
//                              firmware that brought an older Cortex gets the
//                              newer one again when Cortex updates itself
//   cortex-update cortex-check|cortex-install [--wait]
//       the same for Cortex itself (web UI and services), which installs
//       without a restart: see cortex.bundle. Only signed releases
//   cortex-update cortex-file TAR
//       install a bundle made by hand, e.g. of a test build: its package key
//       has to be one this router trusts already (/etc/apk/keys)
//   cortex-update cron         write the crontab entry from uci (init script)
//   cortex-update status       print the summary rpcd's status returns
//
// Test options: --state DIR --release-file F --rom-key F --api URL
// --sysupgrade CMD --spawn CMD --fwtool CMD --cacert F --allow-http
// --board NAME --meminfo F --self CMD (how to run this script again)
// --settings JSON (instead of uci) --no-log --sigverify CMD --keys DIR
// --cortex-api URL --cortex-base URL (the release's files)
// --order F (the note for the slots, instead of cortex.update SLOT_ORDER)
//
// The run dir decides which image is fetched and the hash it must have:
// it is made 0700, and every command but cron refuses to run unless it is
// a real directory of ours that no one else can write.
// Licensed under the GNU General Public License v2.0 only.
'use strict';

import * as fs from 'fs';
import * as up from 'cortex.update';
import * as cx from 'cortex.bundle';
import { news } from 'cortex.news';

const UA = 'cortex-update/1.0 (OpenWrt)';

/* the run directory: cortex.update's, or --state (tests) */
let RUN = up.RUN_DIR;
let O = {};

function opts(args) {
	const o = { _: [] };
	const flags = [ 'force', 'background', 'wait', 'force-flavour', 'replace-stock', 'allow-http', 'no-log' ];

	for (let i = 0; i < length(args); i++) {
		if (substr(args[i], 0, 2) != '--')
			push(o._, args[i]);
		else if (substr(args[i], 2) in flags)
			o[substr(args[i], 2)] = true;
		else
			o[substr(args[i], 2)] = args[++i];
	}

	return o;
}

function shq(s) {
	return "'" + replace('' + s, "'", "'\\''") + "'";
}

function log(msg) {
	if (O['no-log']) return;
	system(`logger -t cortex-update ${shq(msg)} 2>/dev/null`);
}

function read_json(path) {
	let v;

	try { v = json(fs.readfile(path) ?? ''); } catch (e) { v = null; }

	return type(v) == 'object' ? v : null;
}

function write_json(path, v) {
	fs.mkdir(RUN, 0700);
	fs.writefile(`${path}.tmp`, sprintf('%J', v));
	fs.rename(`${path}.tmp`, path);
}

function settings() {
	if (O.settings) {
		let t;

		try { t = json(O.settings); } catch (e) { t = {}; }

		return up.check_settings(t);
	}

	return up.load_settings();
}

function inst() {
	return up.installed(O['release-file'], O['rom-key']);
}

function run(cmd) {
	const p = fs.popen(`${cmd} 2>&1`);
	const out = p ? p.read('all') : '';

	return { rc: p ? p.close() : -1, out: trim(out ?? '') };
}

function self_pid() {
	return +split(fs.readfile('/proc/self/stat') ?? '0', ' ')[0];
}

/* lock directory with a pid file; a dead holder's lock is taken over */
function lock(name) {
	const d = `${RUN}/${name}.lock`;

	fs.mkdir(RUN, 0700);

	if (!fs.mkdir(d)) {
		const pid = +(fs.readfile(`${d}/pid`) ?? 0);
		const age = time() - (fs.stat(d)?.mtime ?? 0);

		if (up.alive(pid) || (!pid && age < 15))
			return false;

		fs.unlink(`${d}/pid`);
		fs.rmdir(d);

		if (!fs.mkdir(d))
			return false;
	}

	fs.writefile(`${d}/pid`, '' + self_pid());
	news('update');

	return true;
}

function unlock(name) {
	fs.unlink(`${RUN}/${name}.lock/pid`);
	fs.rmdir(`${RUN}/${name}.lock`);
	news('update');
}

function busy(name) {
	return up.busy(RUN, name);
}

function spawn(args) {
	system(`setsid ${O.self ?? up.CLI} ${args} </dev/null >${O["spawn-log"] ?? "/dev/null"} 2>&1 &`);
}

/* passthrough of the test options to a background run of ourselves */
function passthrough() {
	let a = '';

	for (let k in [ 'state', 'release-file', 'rom-key', 'api', 'sysupgrade', 'spawn', 'fwtool', 'cacert', 'board', 'meminfo', 'self', 'settings', 'spawn-log', 'sigverify', 'keys', 'cortex-api', 'cortex-base', 'order' ])
		if (O[k] != null) a += ` --${k} ${shq(O[k])}`;
	for (let k in [ 'allow-http', 'no-log' ])
		if (O[k]) a += ` --${k}`;

	return a;
}

function curl_base() {
	const ca = O.cacert ?? '/etc/ssl/certs/ca-certificates.crt';
	let c = `curl -sS -A ${shq(UA)}`;

	if (!O['allow-http'])
		c += " --proto '=https' --proto-redir '=https'";
	if (fs.access(ca))
		c += ` --cacert ${shq(ca)}`;

	return c;
}

/* ------------------------------------------------------------------ */

function api_url(s) {
	return O.api ?? `https://api.github.com/repos/${s.repo}/releases/latest`;
}

function cmd_check(o) {
	const s = settings();
	const st = read_json(`${RUN}/${up.STATE_FILE}`) ?? {};
	const now = time();
	const age = now - (st.last_check ?? 0);

	/* a state.json of an older layout is fetched again, not served */
	const fresh = st.v == up.STATE_V;

	if (o['max-age'] != null && fresh && st.release && st.last_check && age < +o['max-age'] && !st.error)
		return { ok: true, cached: true, state: st };

	/* GitHub allows 60 unauthenticated requests an hour per address */
	if (st.rate_reset && now < st.rate_reset)
		return { ok: false, error: st.error ?? 'GitHub rate limit', state: st };
	if (st.last_attempt && now - st.last_attempt < 60 && !(o.force && now - st.last_attempt >= 30))
		return { ok: true, cached: true, state: st };

	if (o.background) {
		if (busy('check'))
			return { ok: true, running: true };

		spawn(`check${o.force ? ' --force' : ''}${passthrough()}`);

		return { ok: true, started: true };
	}

	if (!lock('check'))
		return { ok: true, running: true };

	const hdr = `${RUN}/check.hdr`, body = `${RUN}/check.body`;
	let c = `${curl_base()} -L --max-redirs 3 --max-time 15 --connect-timeout 10 -H 'Accept: application/vnd.github+json' -H 'X-GitHub-Api-Version: 2022-11-28'`;

	if (fresh && st.etag && st.release && st.repo == s.repo)
		c += ` -H ${shq('If-None-Match: ' + st.etag)}`;

	fs.unlink(hdr);
	fs.unlink(body);

	const r = run(`${c} -D ${shq(hdr)} -o ${shq(body)} ${shq(api_url(s))}`);
	const h = up.parse_headers(fs.readfile(hdr));
	const text = fs.readfile(body);

	fs.unlink(hdr);
	fs.unlink(body);

	st.last_attempt = now;
	st.repo = s.repo;
	delete st.rate_reset;

	if (h.status == 304 && st.release) {
		st.last_check = now;
		st.error = null;
	}
	else if (h.status == 200) {
		const rel = up.parse_release(text, !!O['allow-http']);

		if (rel.error) {
			st.error = rel.error;
		}
		else {
			if (st.release?.tag != rel.tag)
				log(`release ${rel.tag} published ${rel.published}`);

			st.release = rel;
			st.etag = h.etag;
			st.last_check = now;
			st.error = null;
			st.v = up.STATE_V;
		}
	}
	else if ((h.status == 403 || h.status == 429) && (h.remaining == 0 || h.status == 429)) {
		st.rate_reset = h.reset > now ? h.reset : now + 3600;
		st.error = 'GitHub rate limit reached; the next check waits until it resets';
	}
	else if (h.status == 404) {
		/* no release on GitHub (or the repo is not public): nothing newer
		 * to install, so the check counts as done, not failed */
		if (st.release) log(`no published release found for ${s.repo}`);
		st.release = null;
		st.etag = null;
		st.last_check = now;
		st.error = null;
		st.v = up.STATE_V;
	}
	else {
		st.error = h.status ? `GitHub answered HTTP ${h.status}` :
			`could not reach GitHub${r.out ? ': ' + substr(replace(r.out, /^curl: \([0-9]+\) /, ''), 0, 160) : ''}`;
	}

	write_json(`${RUN}/${up.STATE_FILE}`, st);
	unlock('check');

	return st.error ? { ok: false, error: st.error, state: st } : { ok: true, state: st };
}

/* ------------------------------------------------------------------ */

function progress(p) {
	p.updated = time();
	write_json(`${RUN}/${up.PROGRESS_FILE}`, p);
	news('update');
}

function image_path() {
	return `${RUN}/firmware.bin`;
}

function sha256(path) {
	const r = run(`sha256sum ${shq(path)}`);

	return r.rc == 0 ? match(r.out, /^([0-9a-f]{64})/)?.[1] : null;
}

/* the fwtool metadata names this board */
function check_board(path) {
	const board = O.board ?? up.board();
	const r = run(`${O.fwtool ?? 'fwtool'} -q -i /dev/stdout ${shq(path)}`);
	let m;

	try { m = json(r.out); } catch (e) { m = null; }

	if (r.rc != 0 || type(m) != 'object')
		return 'the image has no firmware metadata';
	if (!(board in (m.supported_devices ?? [])))
		return `the image is not for this router (${join(', ', m.supported_devices ?? [])})`;

	return null;
}

/* SHA-256 against the expected hash, board metadata, sysupgrade -T */
function verify(path, sha) {
	const got = sha256(path);

	if (!got)
		return 'could not hash the image';
	if (got != sha)
		return `SHA-256 mismatch: the download is ${got}, SHA256SUMS says ${sha}`;

	const b = check_board(path);

	if (b) return b;

	const t = run(`${O.sysupgrade ?? '/sbin/sysupgrade'} -T ${shq(path)}`);

	if (t.rc != 0)
		return `sysupgrade -T refused the image: ${substr(t.out, -300)}`;

	return null;
}

function room(size) {
	const mi = fs.readfile(O.meminfo ?? '/proc/meminfo');
	const sv = fs.statvfs(RUN) ?? fs.statvfs('/tmp');

	return up.space_check(size, up.mem_available(mi), sv ? sv.bavail * sv.frsize : null);
}

function cmd_download(o) {
	const st = read_json(`${RUN}/${up.STATE_FILE}`);
	const rel = st?.release;

	if (!rel?.asset)
		return { ok: false, error: 'no release known: check for updates first' };
	if (st.v != up.STATE_V)
		return { ok: false, error: 'the release information is out of date: check for updates first' };

	/* state.json names the URLs: only the configured repo's release assets */
	const s = settings(), repo = s.repo;

	if (!up.release_url_ok(rel.asset.url, repo, rel.tag, up.ASSET, !!O['allow-http']) ||
	    !up.release_url_ok(rel.sums_url, repo, rel.tag, up.SUMS, !!O['allow-http']) ||
	    (rel.sig_url != null && !up.release_url_ok(rel.sig_url, repo, rel.tag, up.SIG, !!O['allow-http'])) ||
	    (rel.installer_url != null && !up.release_url_ok(rel.installer_url, repo, rel.tag, up.INSTALLER, !!O['allow-http'])))
		return { ok: false, error: `the release download links are not ${repo}'s ${rel.tag} assets: check for updates again` };

	const p = read_json(`${RUN}/${up.PROGRESS_FILE}`);

	if (p?.phase == 'ready' && p.tag == rel.tag && fs.stat(image_path())?.size == rel.asset.size) {
		/* downloaded earlier (maybe by hand, unsigned): the gate again */
		const g = up.signature_gate(p.signed, o.auto, s.require_signature);

		return g.ok ? { ok: true, ready: true, tag: rel.tag, signed: p.signed === true } :
			{ ok: false, error: g.reason, signed: p.signed === true };
	}
	if (busy('download'))
		return { ok: false, error: 'running', tag: p?.tag };

	/* no signature published: refused here, before anything is fetched,
	   when this run may not take an unsigned release */
	if (rel.sig_url == null) {
		const g = up.signature_gate(false, o.auto, s.require_signature);

		if (!g.ok) {
			log(`download of ${rel.tag} refused: ${g.reason}`);

			return { ok: false, error: g.reason, signed: false };
		}
	}

	const sp = room(rel.asset.size);

	if (!sp.ok)
		return { ok: false, error: sp.error };

	if (!o.wait) {
		progress({ phase: 'downloading', tag: rel.tag, percent: 0, bytes: 0, total: rel.asset.size, started: time() });
		spawn(`download --wait${passthrough()}`);

		return { ok: true, started: true, tag: rel.tag };
	}

	if (!lock('download'))
		return { ok: false, error: 'running' };

	const P = { phase: 'downloading', tag: rel.tag, percent: 0, bytes: 0, total: rel.asset.size, started: time(), signed: false };
	const img = image_path(), part = `${img}.part`, sums = `${RUN}/${up.SUMS}`, sigf = `${RUN}/${up.SIG}`;
	const instf = `${RUN}/${up.INSTALLER}`;

	function fail(err) {
		fs.unlink(part);
		fs.unlink(img);
		fs.unlink(sums);
		fs.unlink(sigf);
		fs.unlink(instf);
		P.phase = 'failed';
		P.error = err;
		progress(P);
		unlock('download');
		log(`download of ${rel.tag} failed: ${err}`);

		return { ok: false, error: err };
	}

	fs.unlink(img);
	fs.unlink(part);
	progress(P);

	fs.unlink(sums);
	fs.unlink(sigf);

	const cs = run(`${curl_base()} -fL --max-time 30 --connect-timeout 15 --max-filesize 65536 -o ${shq(sums)} ${shq(rel.sums_url)}`);

	if (cs.rc != 0)
		return fail(`could not download ${up.SUMS}: ${substr(cs.out, 0, 160)}`);

	/* the signature over SHA256SUMS, checked before any hash in it is used */
	if (rel.sig_url != null) {
		const cg = run(`${curl_base()} -fL --max-time 30 --connect-timeout 15 --max-filesize ${up.SIG_MAX} -o ${shq(sigf)} ${shq(rel.sig_url)}`);

		if (cg.rc != 0)
			return fail(`could not download ${up.SIG}: ${substr(cg.out, 0, 160)}`);

		const v = run(`${O.sigverify ?? up.SIGVERIFY} ${shq(O.keys ?? up.KEYS_DIR)} ${shq(sigf)} ${shq(sums)}`);

		fs.unlink(sigf);

		if (v.rc != 0)
			return fail(`the release signature is not valid, so the download was stopped: ${substr(replace(v.out, /^cortex-sigverify: /, ''), 0, 200) || 'the signature check did not run'}`);

		/* the signed files must be this release's: the installer that
		   SHA256SUMS lists names the tag (an older signed release
		   published again under a newer tag fails here) */
		const ish = up.parse_sums(fs.readfile(sums), up.INSTALLER);

		if (!ish || rel.installer_url == null)
			return fail(`the signed ${up.SUMS} does not list ${up.INSTALLER}, so the release tag cannot be checked`);

		fs.unlink(instf);

		const ci = run(`${curl_base()} -fL --max-time 30 --connect-timeout 15 --max-filesize ${up.INSTALLER_MAX} -o ${shq(instf)} ${shq(rel.installer_url)}`);

		if (ci.rc != 0)
			return fail(`could not download ${up.INSTALLER}: ${substr(ci.out, 0, 160)}`);
		if (sha256(instf) != ish)
			return fail(`${up.INSTALLER} does not match the signed ${up.SUMS}`);

		const text = fs.readfile(instf), named = up.installer_release(text);

		fs.unlink(instf);

		P.cortex = cx.version_ok(up.installer_cortex(text));

		if (named != rel.tag)
			return fail(`the signed files are release ${named ?? 'unknown'}, not ${rel.tag}: an older release published again is not installed`);

		P.signed = true;
	}
	else
		log(`release ${rel.tag} has no ${up.SIG}: downloading it by hand without a signature check`);

	const sha = up.parse_sums(fs.readfile(sums), rel.asset.name);

	fs.unlink(sums);

	if (!sha)
		return fail(`${up.SUMS} has no entry for ${rel.asset.name}`);

	progress(P);

	const rcf = `${RUN}/curl.rc`;

	fs.unlink(rcf);
	system(`( ${curl_base()} -fL --max-time 900 --connect-timeout 15 --max-filesize ${rel.asset.size + 4096} ` +
		`-o ${shq(part)} ${shq(rel.asset.url)} >${shq(RUN + '/curl.err')} 2>&1; echo $? > ${shq(rcf)} ) &`);

	while (!fs.access(rcf)) {
		sleep(500);

		const n = fs.stat(part)?.size ?? 0;

		if (n != P.bytes) {
			P.bytes = n;
			P.percent = min(100, int(n * 100 / rel.asset.size));
			progress(P);
		}
	}

	sleep(50);

	const rc = +trim(fs.readfile(rcf) ?? '1');
	const err = trim(fs.readfile(`${RUN}/curl.err`) ?? '');

	fs.unlink(rcf);
	fs.unlink(`${RUN}/curl.err`);

	if (rc != 0)
		return fail(`download failed (curl ${rc})${err ? ': ' + substr(err, 0, 160) : ''}`);
	if (fs.stat(part)?.size != rel.asset.size)
		return fail(`download is ${fs.stat(part)?.size ?? 0} bytes, the release says ${rel.asset.size}`);

	fs.rename(part, img);
	P.bytes = P.total;
	P.percent = 100;
	P.phase = 'verifying';
	progress(P);

	const bad = verify(img, sha);

	if (bad)
		return fail(bad);

	P.phase = 'ready';
	P.sha256 = sha;
	P.file = img;
	P.finished = time();
	progress(P);
	unlock('download');
	log(`downloaded and verified ${rel.tag} (${sha}, ${P.signed ? 'signature valid' : 'not signed'})`);

	return { ok: true, ready: true, tag: rel.tag, sha256: sha, signed: P.signed };
}

/* what the firmware's g2425g-slots has to know about this update */
function order_path() {
	return O.order ?? (fs.access(up.SLOTS, 'x') ? up.SLOT_ORDER : null);
}

function order(tag, replace_sha) {
	const f = order_path();

	if (!f) return;

	fs.unlink(f);
	fs.writefile(f, `release=${tag}\n${replace_sha ? `replace_stock=${replace_sha}\n` : ''}`);
}

function no_order() {
	const f = order_path();

	if (f) fs.unlink(f);
}

function cmd_install(o) {
	const p = read_json(`${RUN}/${up.PROGRESS_FILE}`);
	const st = read_json(`${RUN}/${up.STATE_FILE}`);
	const i = inst();
	const img = image_path();

	if (!o.wait && (p?.phase in [ 'verifying', 'installing' ]) && time() - (p.updated ?? 0) < 120)
		return { ok: false, error: 'running', tag: p.tag };

	/* a background run (o.wait) finds the phase it was started with */
	if (!(p?.phase == 'ready' || (o.wait && p?.phase == 'verifying')) || !p.sha256 || p.tag != st?.release?.tag)
		return { ok: false, error: 'no verified image: download the update first' };
	if (busy('download') || busy('install'))
		return { ok: false, error: 'running' };
	if (busy('cortex'))
		return { ok: false, error: 'a Cortex update is running: try again in a minute' };
	if (i.flavour != 'release' && !o['force-flavour'])
		return { ok: false, error: 'flavour', flavour: i.flavour,
			message: `this router runs a ${i.flavour} build; installing the release image needs --force-flavour` };

	/* require_signature may have been turned on since the download */
	const sg = up.signature_gate(p.signed, o.auto, settings().require_signature);

	if (!sg.ok)
		return { ok: false, error: sg.reason, signed: p.signed === true };

	const P = { ...p, phase: 'verifying', error: null };

	if (!o.wait) {
		progress(P);
		spawn(`install --wait${o['force-flavour'] ? ' --force-flavour' : ''}${o['replace-stock'] ? ' --replace-stock' : ''}${passthrough()}`);

		return { ok: true, started: true, tag: p.tag };
	}

	if (!lock('install'))
		return { ok: false, error: 'running' };

	progress(P);
	/* before the image check, which asks the slots as well */
	order(p.tag, o['replace-stock'] && p.sha256);

	/* the file sat in /tmp since the download: check all of it again */
	const bad = fs.stat(img)?.size == st.release.asset.size ? verify(img, p.sha256) : 'the downloaded image is gone or changed size';

	if (bad) {
		fs.unlink(img);
		no_order();
		P.phase = 'failed';
		P.error = bad;
		progress(P);
		unlock('install');
		log(`install of ${p.tag} refused: ${bad}`);

		return { ok: false, error: bad };
	}

	P.phase = 'installing';
	P.from = i.release;
	P.flavour = i.flavour;
	P.install_started = time();
	progress(P);
	log(`installing ${p.tag} over ${i.release ?? 'unknown'} (${i.flavour} build${o['force-flavour'] && i.flavour != 'release' ? ', flavour change confirmed' : ''}); settings kept${o['replace-stock'] ? '; the stock firmware may be replaced' : ''}`);

	const spawn = O.spawn ?? '/sbin/start-stop-daemon';
	const r = run(`${spawn} -S -b -x ${O.sysupgrade ?? '/sbin/sysupgrade'} -- -v ${shq(img)}`);

	unlock('install');

	if (r.rc != 0) {
		no_order();
		P.phase = 'failed';
		P.error = `could not start sysupgrade: ${r.out}`;
		progress(P);

		return { ok: false, error: P.error };
	}

	return { ok: true, installing: true, tag: p.tag };
}

/* ------------------------------------------------------------------
 * Cortex itself: a bundle of packages, no restart (cortex.bundle)
 * ------------------------------------------------------------------ */

const CX_STATE = () => `${RUN}/${cx.STATE_FILE}`;
const CX_WORK = () => `${RUN}/cortex`;

function cortex_progress(p) {
	p.updated = time();
	write_json(`${RUN}/${cx.PROGRESS_FILE}`, p);
	news('update');
}

/* a file of Cortex release `tag` -> an error, or null */
function cortex_fetch(tag, name, out, max, secs) {
	const base = O['allow-http'] ? O['cortex-base'] : up.release_base(cx.REPO, tag);

	fs.unlink(out);

	const r = run(`${curl_base()} -fL --max-time ${secs ?? 30} --connect-timeout 15 --max-filesize ${max} -o ${shq(out)} ${shq(base + '/' + name)}`);

	return r.rc == 0 ? null : `could not download ${name}: ${substr(r.out, 0, 160)}`;
}

/* the sums of release `tag`, once their signature is checked: { text } or { error } */
function cortex_sums(tag) {
	const d = CX_WORK(), sums = `${d}/${up.SUMS}`, sig = `${d}/${up.SIG}`;

	fs.mkdir(d, 0700);

	const e = cortex_fetch(tag, up.SUMS, sums, 65536) ?? cortex_fetch(tag, up.SIG, sig, up.SIG_MAX);

	if (e) return { error: e };

	const v = run(`${O.sigverify ?? up.SIGVERIFY} ${shq(O.keys ?? up.KEYS_DIR)} ${shq(sig)} ${shq(sums)}`);

	if (v.rc != 0)
		return { error: `the signature of this Cortex release is not valid: ${substr(replace(v.out, /^cortex-sigverify: /, ''), 0, 200) || 'the signature check did not run'}` };

	return { text: fs.readfile(sums) };
}

/* ask for the latest Cortex release; its manifest is fetched and its signature
   checked right away, as it says which firmware it needs */
function cmd_cortex_check(o) {
	const st = read_json(CX_STATE()) ?? {}, now = time();

	if (o['max-age'] != null && st.last_check && now - st.last_check < +o['max-age'] && !st.error)
		return { ok: true, cached: true, state: st };
	if (st.rate_reset && now < st.rate_reset)
		return { ok: false, error: st.error, state: st };
	if (st.last_attempt && now - st.last_attempt < 30)
		return { ok: true, cached: true, state: st };

	if (o.background) {
		if (!busy('cortex-check'))
			spawn(`cortex-check${passthrough()}`);

		return { ok: true, started: true };
	}

	if (!lock('cortex-check'))
		return { ok: true, running: true };

	const hdr = `${RUN}/cortex.hdr`, body = `${RUN}/cortex.body`;

	fs.unlink(hdr);
	fs.unlink(body);

	const r = run(`${curl_base()} -L --max-redirs 3 --max-time 15 --connect-timeout 10 -H 'Accept: application/vnd.github+json'` +
		`${st.etag && st.manifest ? ' -H ' + shq('If-None-Match: ' + st.etag) : ''} -D ${shq(hdr)} -o ${shq(body)} ` +
		shq(O['cortex-api'] ?? `https://api.github.com/repos/${cx.REPO}/releases/latest`));
	const h = up.parse_headers(fs.readfile(hdr)), text = fs.readfile(body);

	fs.unlink(hdr);
	fs.unlink(body);
	st.last_attempt = now;
	st.error = null;
	delete st.rate_reset;

	if (h.status == 200) {
		const rel = cx.parse_release(text);

		if (rel.error)
			st.error = rel.error;
		else if (!rel.signed)
			st.error = `Cortex ${rel.version} is not signed, so it is not installed`;
		else {
			const s = cortex_sums(rel.tag), mf = `${CX_WORK()}/${cx.MANIFEST}`;
			let m = null;

			st.error = s.error ?? cortex_fetch(rel.tag, cx.MANIFEST, mf, cx.MANIFEST_MAX);

			if (!st.error && sha256(mf) != up.parse_sums(s.text, cx.MANIFEST))
				st.error = `${cx.MANIFEST} does not match the signed ${up.SUMS}`;
			if (!st.error) {
				m = cx.parse_manifest(fs.readfile(mf), rel.tag);
				st.error = m.error;
			}
			if (!st.error) {
				if (st.release?.tag != rel.tag) log(`Cortex ${rel.version} published ${rel.published}`);
				st.release = rel;
				st.manifest = m;
				st.etag = h.etag;
			}
			if (!busy('cortex'))
				system(`rm -rf ${shq(CX_WORK())}`);
		}
	}
	else if (h.status == 404)
		st.release = st.manifest = st.etag = null;
	else if ((h.status == 403 || h.status == 429) && (h.remaining == 0 || h.status == 429)) {
		st.rate_reset = h.reset > now ? h.reset : now + 3600;
		st.error = 'GitHub rate limit reached; the next check waits until it resets';
	}
	else if (h.status != 304)
		st.error = h.status ? `GitHub answered HTTP ${h.status}` :
			`could not reach GitHub${r.out ? ': ' + substr(replace(r.out, /^curl: \([0-9]+\) /, ''), 0, 160) : ''}`;

	if (!st.error)
		st.last_check = now;

	write_json(CX_STATE(), st);
	unlock('cortex-check');

	return { ok: !st.error, error: st.error, state: st };
}

function ubus_json(args) {
	try { return json(run(`ubus -t 5 ${args} 2>/dev/null`).out); } catch (e) { return null; }
}

const lines = (text) => filter(split(text ?? '', '\n'), length);

/* does the web server hand out the login form? */
function login_page() {
	for (let u in [ 'https', 'http' ])
		if (index(run(`curl -skL --max-time 10 ${u}://127.0.0.1/cgi-bin/luci/`).out, 'luci_password') >= 0)
			return true;

	return false;
}

/* the files of list that are not the same under folders a and b (or missing
   in one). One program for all of them: hundreds of cmp take many seconds. A
   link is compared by where it goes: the theme has links to a folder, which
   have no checksum */
function differ(list, a, b) {
	const l = `${RUN}/cortex.list`, sums = {};

	fs.writefile(l, join('\n', list) + '\n');

	for (let d in [ a, b ])
		for (let s in lines(run(`cd ${shq(d)} && xargs sha256sum < ${shq(l)}`).out)) {
			const m = match(s, /^([0-9a-f]{64}) [ *](.*)$/);

			if (m) (sums[m[2]] ??= {})[d] = m[1];
		}

	for (let d in [ a, b ])
		for (let f in list)
			if (fs.lstat(`${d}/${f}`)?.type == 'link')
				(sums[f] ??= {})[d] = `-> ${fs.readlink(`${d}/${f}`)}`;

	fs.unlink(l);

	return filter(list, (f) => !sums[f]?.[a] || sums[f][a] != sums[f][b]);
}

/* the services of these packages' files */
function cortex_services(files) {
	const names = map(filter(files, (f) => match(f, /^etc\/init\.d\//)), (f) => fs.basename(f));

	return cx.services(ubus_json('call service list'), names);
}

/* services whose program changed but still run the old one, and rpcd */
function cortex_restart(files, before, changed) {
	for (let n in cx.stale(before, cortex_services(files), changed))
		run(`/etc/init.d/${n} restart`);

	/* a reload starts rpcd anew and keeps the logins */
	run('/etc/init.d/rpcd reload');
}

/* services of the packages that this version does not have any more: procd
   stops them, and nothing starts them again. names: only what belonged to a
   Cortex package (cx.scripts()) */
function cortex_gone(names) {
	for (let s in cx.gone(names)) {
		run(`ubus -t 5 call service delete ${shq(sprintf('%J', { name: s.name }))}`);

		for (let l in s.links) fs.unlink(l);

		log(`the service ${s.name} is not in this version: stopped`);
	}
}

/* new pages may need new rights: give them to the people who are logged in
   with all rights, as the next login would */
function cortex_rights(changed) {
	const acls = filter(changed, (f) => match(f, /^\/usr\/share\/rpcd\/acl\.d\/[^\/]+\.json$/));

	if (!length(acls)) return;

	/* "session list" prints one object after the other */
	const out = run('ubus -t 5 call session list').out;

	for (let t in split(out, /\n}\n/)) {
		const sid = match(t, /"ubus_rpc_session": "([0-9a-f]{32})"/)?.[1];

		if (!sid || !match(t, /"username": "root"/)) continue;

		for (let f in acls) {
			let a;

			try { a = json(fs.readfile(f)); } catch (e) { continue; }

			for (let g in cx.grants(a))
				run(`ubus -t 5 call session grant ${shq(sprintf('%J', { ubus_rpc_session: sid, ...g }))}`);
		}
	}
}

/* what is wrong after an update, or null: this program (a broken updater could
   never be updated), rpcd's objects, services, the
   login page */
function cortex_wrong(want) {
	const me = run(`${up.CLI} status`);

	if (me.rc != 0)
		return `the new cortex-update does not run: ${substr(me.out, 0, 200)}`;

	const have = lines(run('ubus -t 5 list').out);

	for (let n in want.objects)
		if (!(n in have))
			return `rpcd does not offer ${n}`;

	const now = cortex_services(want.services);

	for (let n in want.running)
		if (!now[n]?.running)
			return `the service ${n} does not run`;

	if (want.login && !login_page())
		return 'the login page does not answer';

	return null;
}

/*
 * Install a bundle. src: { tag, version, file } of the checked release, or
 * { path } of a tar made by hand. Until "apk add" nothing on the flash is
 * changed but the undo. Returns { ok } or { ok: false, error, back }.
 */
function cortex_install(src, P) {
	const d = CX_WORK(), tar = `${d}/bundle.tar`, x = `${d}/x`, tree = `${d}/tree`;
	const inst = cx.installed();

	system(`rm -rf ${shq(d)}`);
	fs.mkdir(d, 0700);

	function fail(e) {
		system(`rm -rf ${shq(d)}`);

		return { ok: false, error: e };
	}

	if (!fs.access(cx.UNDO))
		return fail('this firmware cannot update Cortex by itself');

	/* ---- get it */
	if (src.path) {
		if (run(`cp ${shq(src.path)} ${shq(tar)}`).rc != 0)
			return fail(`cannot read ${src.path}`);
	}
	else {
		const sp = room(src.file.size);

		if (!sp.ok) return fail(sp.error);

		const s = cortex_sums(src.tag);

		if (s.error) return fail(s.error);

		const e = cortex_fetch(src.tag, src.file.name, tar, src.file.size + 4096, 600);

		if (e) return fail(e);
		if (sha256(tar) != up.parse_sums(s.text, src.file.name))
			return fail(`${src.file.name} does not match the signed ${up.SUMS}`);
	}

	/* ---- look at it */
	P.phase = 'checking';
	cortex_progress(P);
	fs.mkdir(x);
	fs.mkdir(tree);

	if (run(`tar -xf ${shq(tar)} -C ${shq(x)}`).rc != 0)
		return fail('the bundle cannot be unpacked');

	fs.unlink(tar);

	const info = cx.parse_info(fs.readfile(`${x}/${cx.INFO}`), inst.arch, src.version);

	if (info.error) return fail(info.error);
	if (info.level > inst.level) return fail('this Cortex version needs a newer firmware');

	P.version = info.version;

	const names = keys(info.packages);
	const apk = `apk --keys-dir ${shq(src.path ? '/etc/apk/keys' : x + '/keys')} --no-network --no-cache --repositories-file /dev/null --repository ${shq(x + '/packages.adb')} --wait 60`;
	const add = `add --upgrade ${join(' ', names)}`;
	const sim = run(`${apk} --simulate ${add}`);

	if (sim.rc != 0 || match(sim.out, /UNTRUSTED/))
		return fail(`the packages do not fit this firmware: ${substr(sim.out, -300)}`);

	const plan = cx.parse_plan(sim.out, names);

	if (plan.error) return fail(plan.error);

	for (let s in plan.steps) {
		const f = `${x}/${s.name}-${info.packages[s.name]}.apk`;

		if (s.op in [ 'purging', 'deleting', 'downgrading' ])
			return fail(`it would take ${s.name} away or back`);

		if (run(`${apk} extract --destination ${shq(tree)} ${shq(f)}`).rc != 0)
			return fail(`${s.name} cannot be unpacked`);
	}

	const files = map(lines(run(`cd ${shq(tree)} && find . -type f -o -type l`).out), (f) => substr(f, 2));
	const changed = map(differ(files, tree, '/'), (f) => '/' + f);
	const vw = fs.statvfs('/www'), vr = fs.statvfs(cx.LIB);
	const dw = fs.stat('/www').dev, dr = fs.stat(cx.LIB).dev;
	let store = 0, old = 0;

	for (let f in files)
		store += cx.weight(f, fs.stat(`${tree}/${f}`)?.size ?? 0);
	for (let f in differ(map(changed, (f) => substr(f, 1)), '/rom', '/'))
		old += cx.weight(f, fs.stat('/' + f)?.size ?? 0);

	const need = cx.room(store, old, dw.major == dr.major && dw.minor == dr.minor);
	const mb = (b) => sprintf('%.1f MB', b / 1000000);

	for (let v in [ [ vw, need.www ], [ vr, need.root ] ])
		if (v[0].bavail * v[0].frsize < v[1])
			return fail(`not enough space: ${mb(v[0].bavail * v[0].frsize)} free, ${mb(v[1])} needed. Nothing was changed.`);

	/* ---- how it is before */
	fs.writefile(`${d}/names`, join('\n', names) + '\n');
	fs.writefile(`${d}/files`, join('\n', files) + '\n');
	fs.writefile(`${d}/changed`, join('\n', map(changed, (f) => substr(f, 1))) + '\n');

	const before = cortex_services(files), scripts = cx.scripts(names);
	const added = map(cx.gone(map(filter(files, (f) => match(f, /^etc\/init\.d\//)), (f) => fs.basename(f))), (s) => s.name);
	const objects = lines(run('ubus -t 5 list').out);
	const own = lines(fs.readfile(cx.LIB + '/own-files'));
	const want = {
		tree, services: files,
		files: filter(files, (f) => !(f in own) && !match(f, /^etc\/(config|uci-defaults)\//)),
		/* one that was missing before although its plugin was there is not ours to judge */
		objects: filter(keys(info.objects), (o) => o in objects || !fs.access('/' + info.objects[o])),
		running: filter(keys(before), (n) => before[n].running),
		login: login_page()
	};

	/* ---- the way back, then the update */
	const sv = run(`${cx.UNDO} save ${shq(d + '/names')} ${shq(d + '/files')} ${shq(inst.version ?? '')} ${shq(info.version)} ${shq(d + '/changed')}`);

	if (sv.rc != 0)
		return fail(`${sv.out || 'the way back could not be saved'}. Nothing was changed.`);

	P.phase = 'installing';
	cortex_progress(P);
	log(`installing Cortex ${info.version} over ${inst.version ?? 'unknown'}: ${join(', ', map(plan.steps, (s) => s.name)) || 'no package is newer'}`);

	const r = length(plan.steps) ? run(`${apk} ${add}`) : { rc: 0 };
	let bad = r.rc != 0 ? `apk: ${substr(r.out, -300)}` : null, why = 'failed';

	if (!bad) {
		run(`${cx.UNDO} own`);

		for (let n in names) run(`rm -f /etc/config/${replace(n, /[^a-z0-9-]/g, '')}.apk-new`);

		fs.mkdir('/usr/share/cortex');
		fs.writefile(cx.PACKAGES_FILE, join('\n', names) + '\n');
		fs.writefile(cx.VERSION_FILE, info.version + '\n');
		fs.writefile(cx.TWIN_FILE, info.version + '\n');
		run(`${cx.UNDO} after`);
		system('rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache; sync');
		cortex_restart(files, before, changed);

		/* ---- does it work? Services and rpcd need a moment */
		P.phase = 'testing';
		cortex_progress(P);
		why = 'health';

		const t0 = time();

		const other = differ(want.files, want.tree, '/');

		if (length(other))
			bad = `/${other[0]} is not as in the update`;

		for (let good = 0; !length(other) && good < 2 && time() - t0 < +(O.patience ?? 45); ) {
			sleep(1000);
			bad = cortex_wrong(want);
			good = bad ? 0 : good + 1;
		}
	}

	if (bad) {
		log(`Cortex ${info.version} does not work: ${bad}. Going back to ${inst.version}`);

		const now = cortex_services(files), b = run(`${cx.UNDO} back ${why}`);

		cortex_restart(files, now, changed);
		if (b.rc == 0) cortex_gone(added);
		system(`rm -rf ${shq(d)}`);

		return { ok: false, back: b.rc == 0, error: bad };
	}

	run(`${cx.UNDO} keep`);
	cortex_gone(scripts);
	cortex_rights(changed);
	/* kept over firmware updates: a firmware that brings an older one is noticed */
	run(`uci set ${up.CONF}.${up.SECTION}.cortex=${shq(info.version)} && uci commit ${up.CONF}`);
	system(`rm -rf ${shq(d)}`);
	log(`Cortex ${info.version} installed, no restart needed`);

	return { ok: true, version: info.version, changed: length(changed) };
}

/* what the router could install, and why not */
function cortex_offer(st) {
	return cx.offer(st?.manifest, cx.installed(), settings().repo);
}

function cmd_cortex_install(o) {
	const st = read_json(CX_STATE()), of = cortex_offer(st);

	if (!o.file) {
		if (!st?.release || !st.manifest)
			return { ok: false, error: 'no Cortex release known: check for updates first' };
		if (of.needs)
			return { ok: false, error: `Cortex ${st.manifest.version} needs firmware ${of.needs.firmware ?? 'of a later release'} or newer` };
		if (!of.available)
			return { ok: false, error: of.file ? 'Cortex is up to date' : 'this Cortex release has nothing for this router' };
	}
	if (busy('cortex') || busy('download') || busy('install'))
		return { ok: false, error: 'running' };

	const P = { phase: 'downloading', version: st?.manifest?.version, from: cx.installed().version, started: time() };

	if (!o.wait && !o.file) {
		cortex_progress(P);
		spawn(`cortex-install --wait${passthrough()}`);

		return { ok: true, started: true, version: P.version };
	}

	if (!lock('cortex'))
		return { ok: false, error: 'running' };

	cortex_progress(P);

	const r = cortex_install(o.file ? { path: o.file } : { tag: st.release.tag, version: st.manifest.version, file: of.file }, P);

	P.phase = r.ok ? 'done' : r.back ? 'back' : 'failed';
	P.error = r.error;
	cortex_progress(P);
	unlock('cortex');

	if (r.error) log(`Cortex update: ${r.error}`);

	return r;
}

/* may Cortex install by itself now? { ok, reason } */
function cortex_auto(s, st) {
	const of = cortex_offer(st), i = inst();

	if (!s.cortex_auto)
		return { ok: false, reason: 'automatic installation is off' };
	if (i.flavour != 'release' || !up.parse_version(i.release))
		return { ok: false, reason: 'this is a test build: updates are installed by hand only' };
	if (!of.available || of.compare != 'upgrade')
		return { ok: false, reason: of.needs ? 'it needs a newer firmware' : 'already up to date' };
	if (cx.failed_before(cx.installed().last, st.manifest.version))
		return { ok: false, reason: `Cortex ${st.manifest.version} did not work here` };

	return { ok: true };
}

/* some minutes after a start: a firmware update may have brought a Cortex
   that is older than the one before */
function cmd_boot() {
	const s = settings();

	/* procd started us; an update of this package restarts that service */
	if (!O.wait) {
		spawn(`boot --wait${passthrough()}`);

		return { ok: true, started: true };
	}

	cmd_check({ 'max-age': 3600 });

	const c = cmd_cortex_check({ 'max-age': 3600 });
	const older = up.compare('v' + (cx.installed().version ?? ''), 'v' + (s.cortex ?? '')) == -1;

	if (!older || !cortex_auto(s, c.state).ok)
		return { ok: true, install: false };

	log('this firmware has an older Cortex than before: installing the newer one again');

	return cmd_cortex_install({ wait: true });
}

/* the daily run from cron */
function cmd_auto() {
	const s = settings();

	if (!s.enabled)
		return { ok: true, skipped: 'checks are off' };

	const cc = cmd_cortex_check({});
	const c = cmd_check({});
	const st = c.state ?? read_json(`${RUN}/${up.STATE_FILE}`);
	const g = up.auto_gate(s, inst(), st?.release?.tag);

	/* a firmware update restarts the router and brings its own Cortex; the
	   newer one follows after the start (cmd_boot) */
	if (!g.ok) {
		const a = cortex_auto(s, cc.state ?? read_json(CX_STATE()));

		return { ok: c.ok, checked: true, install: false, reason: g.reason, error: c.error,
			cortex: a.ok ? cmd_cortex_install({ wait: true }) : a.reason };
	}

	log(`automatic update: ${g.reason}`);

	const d = cmd_download({ wait: true, auto: true });

	if (!d.ok)
		return { ok: false, error: d.error };

	return cmd_install({ wait: true, auto: true });
}

function cmd_cron() {
	const e = up.cron_entry(settings(), up.router_seed());
	const w = up.crontab_update(e?.line);

	if (!w.ok)
		log(`could not ${e ? 'add' : 'remove'} the crontab entry for the daily check`);
	else if (w.changed && e)
		system('/etc/init.d/cron enabled || /etc/init.d/cron enable; /etc/init.d/cron running || /etc/init.d/cron start');

	return { ok: w.ok, line: e?.line, minute: e?.minute, hour: e?.hour };
}

O = opts(slice(ARGV, 0));

if (O.state) RUN = O.state;

const cmd = O._[0];
const cmds = {
	check: () => { cmd_cortex_check({ ...O, 'max-age': O['max-age'] ?? (O.force ? null : 3600) }); return cmd_check(O); },
	download: () => cmd_download(O),
	install: () => cmd_install(O),
	auto: () => cmd_auto(),
	cron: () => cmd_cron(),
	boot: () => cmd_boot(),
	'cortex-check': () => cmd_cortex_check(O),
	'cortex-install': () => cmd_cortex_install(O),
	'cortex-file': () => O._[1] ? cmd_cortex_install({ file: O._[1] }) : { ok: false, error: 'which file?' },
	status: () => ({ installed: inst(), settings: settings(), state: read_json(`${RUN}/${up.STATE_FILE}`), progress: read_json(`${RUN}/${up.PROGRESS_FILE}`) })
};

if (!cmds[cmd]) {
	warn('usage: cortex-update check|download|install|auto|boot|cron|status|cortex-check|cortex-install|cortex-file [options]\n');
	exit(2);
}

const bad_run = cmd != 'cron' ? up.run_dir_check(RUN, up.euid()) : null;

if (bad_run) {
	log(`refusing to run: ${bad_run}`);
	print(sprintf('%J\n', { ok: false, error: bad_run }));
	exit(1);
}

const r = cmds[cmd]();

print(sprintf('%J\n', r));
exit(r.ok === false ? 1 : 0);
