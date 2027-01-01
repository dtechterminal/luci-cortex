// rpcd ucode plugin: object "cortex.update" (firmware updates from the
// project's GitHub releases; the work is done by /usr/sbin/cortex-update).
//
//   status                  -> { installed: { release, flavour },
//                                latest: { tag, name, published, body, html_url, size, signed } | null,
//                                compare: upgrade|current|newer|unknown|none,
//                                available, dismissed, last_check, last_attempt, error,
//                                checking, progress: { phase, percent, ... } | null,
//                                settings: { enabled, auto_install, require_signature, time }, repo, cron, auto_allowed }
//                              latest.signed: the release publishes a signature (cortex.update
//                              SIG; checked at download, progress.signed says it verified).
//                              false: unsigned, installed by hand only (the UI warns)
//   check     { force }     -> status (starts a check in the background when
//                                the cache is older than an hour, or force)
//   download                -> { ok, started|ready } | { ok: false, error }
//   install { force_flavour, replace_stock }
//                           -> { ok, started } | { ok: false, error, message }
//                              replace_stock: the person has agreed that this
//                              update erases the stock firmware (two slots)
//   dismiss   { tag }       -> { ok }       "Later": no popup for this tag
//   get_settings            -> { enabled, auto_install, time, minute, hour, flavour }
//   set_settings { enabled, auto_install, time }
//                           -> { ok, staged } | { ok: false, error, fields }
//
//   status.cortex           -> the same for Cortex (web UI and services; no restart):
//                              { installed, supported, latest: { version, published, body, html_url } | null,
//                                compare, available, needs: { firmware } | null, dismissed, error, last_check,
//                                checking, progress, auto, last, older }
//                              supported: this firmware can update Cortex by itself
//                              last: how the last one ended (result, from, to, why)
//                              older: the newer version this router had before its firmware changed
//   cortex_install          -> { ok, started, version } | { ok: false, error }
//   dismiss   { cortex }    -> "Later" for this Cortex version
//   set_settings { cortex_auto }  Cortex installs by itself (not given: stays as it is)
//
// set_settings and dismiss stage uci "cortex-update" in the caller's
// session; set_settings is applied with LuCI's Save & Apply (the init
// script then rewrites the crontab line), dismiss is committed at once.
// Licensed under the GNU General Public License v2.0 only.
'use strict';

import { readfile, popen, access } from 'fs';
import { connect } from 'ubus';
import { cursor } from 'uci';
import * as up from 'cortex.update';
import * as cx from 'cortex.bundle';

const ubus = connect();
/* the config, run directory and CLI: cortex.update's */
const CONF = up.CONF, SECTION = up.SECTION, RUN = up.RUN_DIR, CLI = up.CLI;

function read_json(path) {
	let v;

	try { v = json(readfile(path) ?? ''); } catch (e) { v = null; }

	return type(v) == 'object' ? v : null;
}

function cli(args) {
	const p = popen(`${CLI} ${args} 2>/dev/null`);
	const out = p ? p.read('all') : '';

	p?.close();

	let r;

	try { r = json(out); } catch (e) { r = null; }

	return type(r) == 'object' ? r : { ok: false, error: 'cortex-update did not answer' };
}

function settings(c) {
	return up.load_settings(c);
}

function progress() {
	const p = read_json(`${RUN}/${up.PROGRESS_FILE}`);

	if (!p) return null;

	/* a worker that died leaves its last phase behind */
	if (p.phase in [ 'downloading', 'verifying' ] && !up.busy(RUN, 'download') && !up.busy(RUN, 'install') &&
	    time() - (p.updated ?? 0) > 30) {
		p.phase = 'failed';
		p.error ??= 'the update process stopped unexpectedly';
	}

	/* "ready" only while the verified image is still there (/tmp is
	   cleared by a reboot or by hand) */
	if (p.phase == 'ready' && !(p.file && access(p.file)))
		return null;

	return p;
}

function cortex_status(s) {
	const i = cx.installed();
	const st = read_json(`${RUN}/${cx.STATE_FILE}`) ?? {};
	const r = st.manifest ? st.release : null;
	const o = cx.offer(st.manifest, i, s.repo);
	const p = read_json(`${RUN}/${cx.PROGRESS_FILE}`);

	/* a worker that died leaves its last phase behind */
	if (p && (p.phase in cx.BUSY) && !up.busy(RUN, 'cortex') && time() - (p.updated ?? 0) > 15) {
		p.phase = 'failed';
		p.error = 'the update process stopped unexpectedly';
	}

	return {
		installed: i.version,
		supported: i.level > 0 && !!access(cx.UNDO),
		latest: r ? { version: r.version, published: r.published, body: r.body, html_url: r.html_url } : null,
		compare: o.compare,
		available: o.available,
		/* only a newer one is worth a firmware update */
		needs: o.compare in [ 'upgrade', 'unknown' ] ? o.needs : null,
		dismissed: s.dismissed_cortex,
		error: st.error,
		last_check: st.last_check,
		checking: up.busy(RUN, 'cortex-check'),
		progress: p,
		auto: s.cortex_auto,
		last: i.last,
		older: up.compare('v' + (i.version ?? ''), 'v' + (s.cortex ?? '')) == -1 ? s.cortex : null
	};
}

function status() {
	const c = cursor();
	const s = settings(c);
	const i = up.installed();
	const st = read_json(`${RUN}/${up.STATE_FILE}`) ?? {};
	const r = st.release;
	const cmp = up.classify(i.release, r?.tag);
	const e = up.cron_entry({ ...s, enabled: true }, up.router_seed());

	return {
		installed: i,
		latest: r ? { tag: r.tag, name: r.name, published: r.published, body: r.body, html_url: r.html_url, size: r.asset?.size,
			/* null: a state.json of an older layout (not known yet) */
			signed: up.release_signed(st) } : null,
		compare: cmp,
		/* the popup and the Update button: a newer v-tag, or any release on a dev/unknown build */
		available: cmp == 'upgrade' || cmp == 'unknown',
		dismissed: s.dismissed,
		last_check: st.last_check,
		last_attempt: st.last_attempt,
		error: st.error,
		checking: up.busy(RUN, 'check'),
		progress: progress(),
		settings: { enabled: s.enabled, auto_install: s.auto_install, require_signature: s.require_signature, time: s.time },
		/* the releases' repository (owner/name), for links to it */
		repo: s.repo,
		cron: s.enabled ? { minute: e?.minute, hour: e?.hour } : null,
		auto_allowed: i.flavour == 'release',
		cortex: cortex_status(s)
	};
}

/* stage values in the session's uci delta, then optionally commit */
function stage(req, values, commit) {
	const sid = req.args?.ubus_rpc_session;
	const c = cursor();
	const calls = c.get(CONF, SECTION) != null ? [] :
		[ [ 'add', { config: CONF, type: 'settings', name: SECTION } ] ];

	push(calls, [ 'set', { config: CONF, section: SECTION, values: values } ]);

	if (commit)
		push(calls, [ 'commit', { config: CONF } ]);

	let i = 0;

	function step(rc) {
		if (rc != null && rc != 0)
			return req.reply({ ok: false, error: `uci ${calls[i - 1][0]} failed (${rc})` });

		if (i >= length(calls))
			return req.reply({ ok: true, staged: !commit, session: sid != null });

		const c2 = calls[i++];

		return ubus.defer('uci', c2[0], sid ? { ...c2[1], ubus_rpc_session: sid } : c2[1], (rc2) => step(rc2));
	}

	return step(null);
}

const methods = {
	status: {
		call: function() {
			return status();
		}
	},

	check: {
		args: { force: false },
		call: function(req) {
			const force = req.args?.force === true || req.args?.force == 1;

			cli(`check --background${force ? ' --force' : ' --max-age 3600'}`);

			return status();
		}
	},

	download: {
		call: function() {
			return cli('download');
		}
	},

	install: {
		args: { force_flavour: false, replace_stock: false },
		call: function(req) {
			const f = req.args?.force_flavour === true || req.args?.force_flavour == 1;
			/* nothing but a plain yes */
			const r = req.args?.replace_stock === true;

			return cli(`install${f ? ' --force-flavour' : ''}${r ? ' --replace-stock' : ''}`);
		}
	},

	cortex_install: {
		call: function() {
			return cli('cortex-install');
		}
	},

	dismiss: {
		args: { tag: '', cortex: '' },
		call: function(req) {
			const tag = req.args?.tag;

			if (cx.version_ok(req.args?.cortex))
				return stage(req, { dismissed_cortex: req.args.cortex }, true);

			if (!up.parse_version(tag))
				return { ok: false, error: 'tag must be a release tag (vX.Y.Z)' };

			return stage(req, { dismissed: tag }, true);
		}
	},

	get_settings: {
		call: function() {
			const s = settings(cursor());
			const e = up.cron_entry({ ...s, enabled: true }, up.router_seed());

			return { enabled: s.enabled, auto_install: s.auto_install, cortex_auto: s.cortex_auto, time: s.time,
				minute: e?.minute, hour: e?.hour, flavour: up.installed().flavour };
		}
	},

	set_settings: {
		args: { enabled: false, auto_install: false, cortex_auto: false, time: '' },
		call: function(req) {
			const a = req.args ?? {};
			const yes = (v) => v === true || v == 1 || v == '1';
			const v = up.check_settings({ enabled: yes(a.enabled) ? '1' : '0', auto_install: yes(a.auto_install) ? '1' : '0', time: a.time || null });

			if (v.error)
				return { ok: false, error: v.message, fields: { [v.error]: v.message } };

			/* dev builds never install by themselves */
			if ((v.auto_install || yes(a.cortex_auto)) && up.installed().flavour != 'release')
				return { ok: false, error: 'automatic installation is only for release builds', fields: { auto_install: 'release builds only' } };

			return stage(req, { enabled: v.enabled ? '1' : '0', auto_install: v.auto_install ? '1' : '0', time: v.time,
				...(a.cortex_auto != null ? { cortex_auto: yes(a.cortex_auto) ? '1' : '0' } : {}) }, false);
		}
	}
};

// nothing here has to outlive a call: rpcd may free this plugin while idle
global.rpcd_idle_unload = true;

return { 'cortex.update': methods };
