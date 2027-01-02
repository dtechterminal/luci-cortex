// cortex.bundle: updates of Cortex itself (the web UI and its services), a
// signed bundle of apk packages that installs without a restart. This module
// has the rules; the work is cmd_cortex_* in /usr/sbin/cortex-update.
//
//   release     GitHub's release of luci-cortex: MANIFEST, one tar per
//               processor, SHA256SUMS and its signature. All of it is for
//               every router; a router's firmware comes from its own repository
//   manifest    { format, version, level, firmware: { repo: tag }, files: { arch: { name, size } } }
//   info        inside the tar: { format, version, level, arch, packages: { name: version }, objects: { object: its plugin } }
//   level       what a bundle needs of the firmware (/lib/cortex/base), one
//               number worked out from packages/cortex-update/needs.tsv
//   undo        /lib/cortex/undo, the firmware's: the way back
//
// Licensed under the GNU General Public License v2.0 only.
'use strict';

import * as fs from 'fs';
import * as up from 'cortex.update';

export const REPO = 'dtechterminal/luci-cortex';
export const MANIFEST = 'cortex.json';
export const MANIFEST_MAX = 65536;
export const INFO = 'info.json';
export const FORMAT = 1;
export const STATE_FILE = 'cortex-state.json';
export const PROGRESS_FILE = 'cortex-progress.json';
/* phases of progress.json while an update runs, then ready states: done,
   back (it did not work, the old version is back), failed (nothing changed) */
export const BUSY = [ 'downloading', 'checking', 'installing', 'testing' ];

/* the firmware's side */
export const LIB = '/lib/cortex';
export const UNDO = LIB + '/undo';
export const BASE_FILE = LIB + '/base';
export const VERSION_FILE = LIB + '/version';
/* the same once more where the web UI is: see VERSION in /lib/cortex/undo */
export const TWIN_FILE = '/usr/share/cortex/version';
export const PACKAGES_FILE = LIB + '/packages';
export const LAST_FILE = LIB + '/last';
export const ARCH_FILE = '/etc/apk/arch';
/* apk's list of what is installed, and the folders of start scripts and their links */
const DB = '/lib/apk/db/installed', INITD = '/etc/init.d/', RCD = '/etc/rc.d/';

const NAME = /^[a-z0-9][a-z0-9+._-]{0,63}$/;

/* "1.431.17"; null for anything else */
export function version_ok(v) {
	return type(v) == 'string' && up.parse_version('v' + v) ? v : null;
}

/* key=value lines -> object */
export function fields(text) {
	const out = {};

	for (let l in split(text ?? '', '\n')) {
		const m = match(l, /^([a-zA-Z_]+)=(.*)$/);

		if (m) out[m[1]] = m[2];
	}

	return out;
}

/* what this router has: { version, level, arch: [], last }. level 0: a
   firmware from before Cortex updates */
export function installed(root) {
	const r = (p) => fs.readfile((root ?? '') + p);

	return {
		version: version_ok(trim(r(VERSION_FILE) ?? '')),
		level: +(fields(r(BASE_FILE)).LEVEL ?? 0) || 0,
		arch: filter(split(r(ARCH_FILE) ?? '', /[ \t\n]+/), length),
		last: r(LAST_FILE) != null ? fields(r(LAST_FILE)) : null
	};
}

/* GitHub's /releases/latest -> { tag, version, published, body, html_url, signed } or { error } */
export function parse_release(text) {
	let r;

	try { r = json(text ?? ''); } catch (e) { r = null; }

	if (type(r) != 'object')
		return { error: 'GitHub sent no release data' };
	if (r.draft || r.prerelease)
		return { error: 'the latest Cortex release is a draft or pre-release' };
	if (!up.parse_version(r.tag_name))
		return { error: 'the latest Cortex release has no v-tag' };

	const names = map(type(r.assets) == 'array' ? r.assets : [], (a) => a?.name);

	for (let n in [ MANIFEST, up.SUMS ])
		if (!(n in names))
			return { error: `Cortex release ${r.tag_name} has no ${n}` };

	return {
		tag: r.tag_name,
		version: substr(r.tag_name, 1),
		published: substr('' + (r.published_at ?? ''), 0, 40),
		body: substr('' + (r.body ?? ''), 0, 65536),
		html_url: match('' + (r.html_url ?? ''), /^https:\/\/github\.com\/[A-Za-z0-9._\/-]+$/) ? r.html_url : null,
		signed: up.SIG in names
	};
}

/* the signed manifest of release `tag` -> { version, level, firmware, files }
   or { error }. It names its own version: an old release published again
   under a newer tag fails here. */
export function parse_manifest(text, tag) {
	let m;

	try { m = json(text ?? ''); } catch (e) { m = null; }

	if (type(m) != 'object' || type(m.files) != 'object')
		return { error: `${MANIFEST} cannot be read` };
	if (m.format != FORMAT)
		return { error: 'this Cortex release is made for a newer updater' };
	if (!version_ok(m.version) || 'v' + m.version != tag)
		return { error: `the signed files are Cortex ${version_ok(m.version) ?? 'unknown'}, not ${tag}: an older release published again is not installed` };
	if (type(m.level) != 'int' || m.level < 1)
		return { error: `${MANIFEST} does not say what it needs` };

	const files = {};

	for (let a, f in m.files)
		if (match(a, /^[a-z0-9_+-]{1,64}$/) && match(f?.name ?? '', /^cortex-[a-z0-9_+-]{1,64}\.tar$/) && +f.size > 0)
			files[a] = { name: f.name, size: +f.size };

	return { version: m.version, level: m.level, firmware: type(m.firmware) == 'object' ? m.firmware : {}, files };
}

/*
 * What a manifest means for this router:
 *   compare    as cortex.update classify()
 *   file       the tar for its processor
 *   needs      null, or { firmware: tag|null }: the first firmware of this
 *              router's repository that it runs on (null: not released yet)
 *   available  newer, and it runs here
 */
export function offer(m, inst, repo) {
	if (!m) return { compare: 'none', available: false, needs: null, file: null };

	const compare = up.classify(inst.version ? 'v' + inst.version : null, 'v' + m.version);
	const file = filter(map(inst.arch, (a) => m.files[a]), (f) => f != null)[0];
	const tag = m.firmware[repo];
	const needs = m.level > inst.level ? { firmware: up.parse_version(tag) ? tag : null } : null;

	return { compare, file, needs, available: (compare == 'upgrade' || compare == 'unknown') && !needs && file != null };
}

/* did this version fail here? A power cut may be tried once more */
export function failed_before(last, version) {
	return last?.result == 'back' && last.to == version && (last.why != 'cut' || +last.cuts >= 2);
}

/* info.json of an unpacked bundle -> itself or { error } */
export function parse_info(text, arch, version) {
	let m;

	try { m = json(text ?? ''); } catch (e) { m = null; }

	if (type(m) != 'object' || m.format != FORMAT || !version_ok(m.version) || type(m.packages) != 'object' || !length(m.packages))
		return { error: 'the bundle does not say what is in it' };
	if (version && m.version != version)
		return { error: `the bundle is Cortex ${m.version}, not ${version}` };
	if (!(m.arch in arch))
		return { error: `the bundle is for ${m.arch}, not for this router` };
	if (length(filter(keys(m.packages), (n) => !match(n, NAME))))
		return { error: 'the bundle has a package with an odd name' };

	m.objects = type(m.objects) == 'object' ? m.objects : {};

	return m;
}

/*
 * apk's list of steps ("(1/2) Upgrading luci-app-cortex (1.0.0-r54 -> 1.0.0-r69)")
 * -> [ { op, name } ]. ours: the names that may change; any other makes
 * { error }, as a Cortex update must leave the firmware's packages alone.
 */
export function parse_plan(text, ours) {
	const steps = [];

	for (let l in split(text ?? '', '\n')) {
		const m = match(l, /^\([0-9 ]+\/[0-9]+\) ([A-Z][a-z]+) ([^ ]+)/);

		if (!m) continue;
		if (!(m[2] in ours))
			return { error: `it would also change ${m[2]} of the firmware` };

		push(steps, { op: lc(m[1]), name: m[2] });
	}

	return { steps };
}

/* what a file of `size` bytes takes on the flash, which packs text in small
   pieces (a third is saved) and can't pack what is packed already */
export function weight(name, size) {
	return match(name, /\.(gz|xz|zst|png|jpg|webp|woff2)$/) ? size : size * 2 / 3;
}

/*
 * Room on the flash in bytes: { www, root }. store: weight of the new files,
 * all of them, as old and new are there at the same time; old: weight of the
 * files the way back keeps; same: /www and the rest are one storage.
 */
export function room(store, old, same) {
	const undo = old + 900000;

	return same ? { www: store + undo, root: store + undo } : { www: store, root: store / 2 + undo };
}

/* the files a program runs: itself and the cortex modules it imports */
export function uses(path, root, seen) {
	seen ??= {};

	if (seen[path]) return seen;

	const text = fs.readfile((root ?? '') + path, 262144);

	if (text == null) return seen;

	seen[path] = true;

	/* compiled programs have no imports */
	if (substr(text, 0, 4) != '\x7fELF')
		for (let m in (match(text, /(from|require\()[ \t]*['"]cortex\.[a-z0-9_.]+['"]/g) ?? [])) {
			const n = match(m[0], /['"](cortex\.[a-z0-9_.]+)['"]/)[1];

			uses(`/usr/share/ucode/${replace(n, /\./g, '/')}.uc`, root, seen);
		}

	return seen;
}

/* procd's "service list" -> { service: { running, pids: [], files: {} } } for these names */
export function services(list, names, root) {
	const out = {};

	for (let n in names) {
		const s = { running: false, pids: [], files: {} };

		for (let k, i in (list?.[n]?.instances ?? {})) {
			if (!i.running) continue;

			s.running = true;
			push(s.pids, i.pid);

			for (let a in (i.command ?? []))
				if (substr(a, 0, 1) == '/')
					uses(a, root, s.files);
		}

		out[n] = s;
	}

	return out;
}

/* which of them run an older program than the files say: changed is a list
   of paths, before and now are services() */
export function stale(before, now, changed) {
	return filter(keys(now), (n) => now[n].running &&
		length(filter(now[n].pids, (p) => p in (before[n]?.pids ?? []))) &&
		length(filter(changed, (f) => now[n].files[f] || before[n]?.files?.[f])));
}

/* the start scripts that these packages own, and no other package: apk's
   database has "P:name", then "F:folder" and below it "R:file" */
export function scripts(names, root) {
	const f = fs.open((root ?? '') + DB, 'r'), out = [];
	let ours = false, here = false, l;

	while (f && (l = f.read('line')) != null && length(l)) {
		const v = trim(substr(l, 2), '\n');

		switch (substr(l, 0, 2)) {
		case 'P:': ours = v in names; here = false; break;
		case 'F:': here = `/${v}/` == INITD; break;
		case 'R:': if (ours && here && match(v, NAME)) push(out, v); break;
		}
	}

	f?.close();

	return out;
}

/* of these services those whose start script is not there any more, with the
   start links that stayed: [ { name, links: [ path ] } ]. apk takes the script
   away and leaves the program running */
export function gone(names, root) {
	const r = root ?? '', there = fs.lsdir(r + RCD) ?? [];

	return map(filter(names, (n) => match(n, NAME) && !fs.lstat(r + INITD + n)), (n) => ({
		name: n,
		links: map(filter(there, (l) => match(l, /^[SK][0-9]/) && fs.readlink(r + RCD + l) == '../init.d/' + n), (l) => RCD + l)
	}));
}

/*
 * The rights an ACL file gives, as rpcd hands them out at login:
 * [ { scope, objects: [ [ object, function ] ] } ]. Sessions from before the
 * update get them too, so nobody has to log in again for a new page.
 */
export function grants(acl) {
	const out = {};
	const add = (scope, o, f) => push(out[scope] ??= [], [ o, f ]);

	for (let group, g in acl)
		for (let perm in [ 'read', 'write' ]) {
			if (type(g?.[perm]) != 'object') continue;

			add('access-group', group, perm);

			for (let scope, v in g[perm])
				if (type(v) == 'array')
					for (let o in v) add(scope, o, perm);
				else if (type(v) == 'object')
					for (let o, fns in v)
						for (let f in (type(fns) == 'array' ? fns : []))
							add(scope, o, f);
		}

	return map(keys(out), (scope) => ({ scope, objects: out[scope] }));
}
