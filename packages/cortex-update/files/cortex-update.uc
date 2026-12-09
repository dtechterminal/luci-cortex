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
//   cortex-update install [--force-flavour] [--wait]
//       check the downloaded image again and start sysupgrade (settings
//       kept) detached; refused on a dev build without --force-flavour.
//       The checks run in the background unless --wait; the phases
//       (verifying, installing, failed) go to progress.json
//   cortex-update auto         the daily cron run: check, and install
//                              only when auto_install allows it
//   cortex-update cron         write the crontab entry from uci (init script)
//   cortex-update status       print the summary rpcd's status returns
//
// Test options: --state DIR --release-file F --rom-key F --api URL
// --sysupgrade CMD --spawn CMD --fwtool CMD --cacert F --allow-http
// --board NAME --meminfo F --self CMD (how to run this script again)
// --settings JSON (instead of uci) --no-log --sigverify CMD --keys DIR
//
// The run dir decides which image is fetched and the hash it must have:
// it is made 0700, and every command but cron refuses to run unless it is
// a real directory of ours that no one else can write.
// Licensed under the GNU General Public License v2.0 only.
'use strict';

import * as fs from 'fs';
import * as up from 'cortex.update';

const UA = 'cortex-update/1.0 (OpenWrt)';

/* the run directory: cortex.update's, or --state (tests) */
let RUN = up.RUN_DIR;
let O = {};

function opts(args) {
	const o = { _: [] };
	const flags = [ 'force', 'background', 'wait', 'force-flavour', 'allow-http', 'no-log' ];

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

	return true;
}

function unlock(name) {
	fs.unlink(`${RUN}/${name}.lock/pid`);
	fs.rmdir(`${RUN}/${name}.lock`);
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

	for (let k in [ 'state', 'release-file', 'rom-key', 'api', 'sysupgrade', 'spawn', 'fwtool', 'cacert', 'board', 'meminfo', 'self', 'settings', 'spawn-log', 'sigverify', 'keys' ])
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

		const named = up.installer_release(fs.readfile(instf));

		fs.unlink(instf);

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
		spawn(`install --wait${o['force-flavour'] ? ' --force-flavour' : ''}${passthrough()}`);

		return { ok: true, started: true, tag: p.tag };
	}

	if (!lock('install'))
		return { ok: false, error: 'running' };

	progress(P);

	/* the file sat in /tmp since the download: check all of it again */
	const bad = fs.stat(img)?.size == st.release.asset.size ? verify(img, p.sha256) : 'the downloaded image is gone or changed size';

	if (bad) {
		fs.unlink(img);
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
	log(`installing ${p.tag} over ${i.release ?? 'unknown'} (${i.flavour} build${o['force-flavour'] && i.flavour != 'release' ? ', flavour change confirmed' : ''}); settings kept`);

	const spawn = O.spawn ?? '/sbin/start-stop-daemon';
	const r = run(`${spawn} -S -b -x ${O.sysupgrade ?? '/sbin/sysupgrade'} -- -v ${shq(img)}`);

	unlock('install');

	if (r.rc != 0) {
		P.phase = 'failed';
		P.error = `could not start sysupgrade: ${r.out}`;
		progress(P);

		return { ok: false, error: P.error };
	}

	return { ok: true, installing: true, tag: p.tag };
}

/* the daily run from cron */
function cmd_auto() {
	const s = settings();

	if (!s.enabled)
		return { ok: true, skipped: 'checks are off' };

	const c = cmd_check({});
	const st = c.state ?? read_json(`${RUN}/${up.STATE_FILE}`);
	const g = up.auto_gate(s, inst(), st?.release?.tag);

	if (!g.ok)
		return { ok: c.ok, checked: true, install: false, reason: g.reason, error: c.error };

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
	check: () => cmd_check(O),
	download: () => cmd_download(O),
	install: () => cmd_install(O),
	auto: () => cmd_auto(),
	cron: () => cmd_cron(),
	status: () => ({ installed: inst(), settings: settings(), state: read_json(`${RUN}/${up.STATE_FILE}`), progress: read_json(`${RUN}/${up.PROGRESS_FILE}`) })
};

if (!cmds[cmd]) {
	warn('usage: cortex-update check|download|install|auto|cron|status [options]\n');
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
