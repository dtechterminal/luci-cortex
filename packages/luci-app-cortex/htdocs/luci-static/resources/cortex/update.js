'use strict';
'require baseclass';
'require cortex.dom as dom';
'require cortex.modal as ui';
'require rpc';
'require cortex.data as data';
'require cortex.net as net';
'require cortex.slot as slot';
'require cortex.e as E';

/*
 * Updates, UniFi style, of two kinds: Cortex (the web UI and its services;
 * packages, no restart) and the firmware (an image; restarts the router).
 * An "Update Available" popup with the release's changelog (once per browser
 * session, until "Later" dismisses that release), and the progress dialogs:
 * download → verify → install → reboot for the firmware, and for Cortex the
 * same without the reboot, after which the page loads again. Backed by the
 * rpcd object cortex.update (package cortex-update); without it nothing
 * is shown.
 *
 * Dev builds (the owner's own images) never install by themselves, and a
 * manual install there needs an explicit confirmation: the release image
 * brings the release defaults (DHCP server on the LAN, no key-only SSH).
 *
 * The changelog is rendered from a small Markdown subset (headings,
 * bullets, paragraphs, code, bold, https links) into DOM nodes; text only
 * ever becomes text nodes. Licensed to the public under the Apache
 * License 2.0.
 */

const callStatus = rpc.declare({ object: 'cortex.update', method: 'status' });
const callCheck = rpc.declare({ object: 'cortex.update', method: 'check', params: [ 'force' ] });
const callDownload = rpc.declare({ object: 'cortex.update', method: 'download' });
const callInstall = rpc.declare({ object: 'cortex.update', method: 'install', params: [ 'force_flavour', 'replace_stock' ] });
const callDismiss = rpc.declare({ object: 'cortex.update', method: 'dismiss', params: [ 'tag' ] });
const callSetSettings = rpc.declare({ object: 'cortex.update', method: 'set_settings', params: [ 'enabled', 'auto_install', 'time', 'cortex_auto' ] });
const callCortexInstall = rpc.declare({ object: 'cortex.update', method: 'cortex_install' });
const callCortexDismiss = rpc.declare({ object: 'cortex.update', method: 'dismiss', params: [ 'cortex' ] });

const SEEN = 'cortex.update.popup';

/* progress phases while an update is under way (cortex-update progress.json) */
const BUSY = [ 'downloading', 'verifying', 'installing' ];
const isBusy = (st) => !!st?.progress && BUSY.indexOf(st.progress.phase) >= 0;

/* the same for Cortex (cortex.bundle BUSY; cortex-update's tests check it) */
const CORTEX_BUSY = [ 'downloading', 'checking', 'installing', 'testing' ];
const cortexBusy = (st) => CORTEX_BUSY.indexOf(st?.cortex?.progress?.phase) >= 0;

/* the release notes' section the popup shows; the firmware CI writes
   this heading (ci/build.sh changelog()) */
const NOTES_HEADING = "## What's new";

function useStyles() {
	return data.loadCss('update');
}
const sleep = (ms) => new Promise((r) => window.setTimeout(r, ms));

/* ------------------------------------------------------------------
 * Markdown subset -> a plain tree (no DOM), then -> nodes via E()
 * ------------------------------------------------------------------ */

const HREF = /^https:\/\/[A-Za-z0-9.-]+(:\d+)?(\/[^\s"'<>`\\]*)?$/;
const INLINE = /(`+)([^`]+?)\1|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^()\s]+)\)/g;

/* Markdown backslash escapes (\< from the release notes) -> the character */
const unescape = (s) => s.replace(/\\([\\`*_{}[\]()#+\-.!<>|])/g, '$1');

/* inline text -> [ { t: 'text'|'code'|'b'|'a', v, href } ] */
function inline(s) {
	const out = [];
	let at = 0, m;

	INLINE.lastIndex = 0;

	while ((m = INLINE.exec(s)) != null) {
		if (m.index > at) out.push({ t: 'text', v: unescape(s.slice(at, m.index)) });

		if (m[2] != null)
			out.push({ t: 'code', v: m[2] });
		else if (m[3] != null)
			out.push({ t: 'b', v: m[3] });
		else if (HREF.test(m[5]))
			out.push({ t: 'a', v: m[4], href: m[5] });
		else
			out.push({ t: 'text', v: m[4] });	/* not https: the label only */

		at = INLINE.lastIndex;
	}

	if (at < s.length) out.push({ t: 'text', v: unescape(s.slice(at)) });

	return out;
}

/* Markdown -> [ { t: 'h', level, c } | { t: 'p', c } | { t: 'ul'|'ol', items: [c] } | { t: 'pre', v } ] */
function parse(md) {
	const blocks = [];
	const lines = String(md ?? '').replace(/\r\n?/g, '\n').split('\n');
	let para = null, list = null, fence = null;

	const flush = () => { para = null; list = null; };

	for (const line of lines) {
		if (fence) {
			if (/^\s*```/.test(line)) { blocks.push({ t: 'pre', v: fence.join('\n') }); fence = null; }
			else fence.push(line);
			continue;
		}

		let m;

		if (/^\s*```/.test(line)) { flush(); fence = []; }
		else if (/^\s*$/.test(line)) flush();
		else if ((m = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line))) { flush(); blocks.push({ t: 'h', level: m[1].length, c: inline(m[2]) }); }
		else if ((m = /^\s*([-*+]|\d{1,3}[.)])\s+(.*)$/.exec(line))) {
			const kind = /\d/.test(m[1]) ? 'ol' : 'ul';

			para = null;
			if (!list || list.t != kind) { list = { t: kind, items: [] }; blocks.push(list); }
			list.items.push(inline(m[2]));
		}
		else if (list && /^\s+\S/.test(line)) {
			const last = list.items[list.items.length - 1];

			last.push({ t: 'text', v: ' ' }, ...inline(line.trim()));
		}
		else {
			list = null;
			if (!para) { para = { t: 'p', c: [] }; blocks.push(para); }
			else para.c.push({ t: 'text', v: ' ' });
			para.c.push(...inline(line.trim()));
		}
	}

	if (fence) blocks.push({ t: 'pre', v: fence.join('\n') });

	return blocks;
}

/* tree -> nodes. Every text goes in as an array element, which E() and
   dom.append() turn into a text node (never HTML). */
function render(blocks, El) {
	El = El || E;

	const span = (c) => c.map((x) =>
		x.t == 'code' ? El('code', {}, [ x.v ]) :
		x.t == 'b' ? El('strong', {}, [ x.v ]) :
		x.t == 'a' ? El('a', { 'href': x.href, 'target': '_blank', 'rel': 'noopener noreferrer' }, [ x.v ]) :
		x.v);

	return blocks.map((b) =>
		b.t == 'h' ? El(b.level <= 2 ? 'h5' : 'h6', {}, span(b.c)) :
		b.t == 'pre' ? El('pre', {}, [ b.v ]) :
		b.t == 'ul' || b.t == 'ol' ? El(b.t, {}, b.items.map((c) => El('li', {}, span(c)))) :
		El('p', {}, span(b.c)));
}

/* the release body's NOTES_HEADING section, or all of it */
const NOTES_RE = new RegExp(`^##[ \\t]+${NOTES_HEADING.replace(/^#+[ \t]*/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^\\n]*\\n([\\s\\S]*?)(?=^##[ \\t]|(?![\\s\\S]))`, 'm');

function whatsNew(body) {
	const s = String(body ?? '');
	const m = NOTES_RE.exec(s);

	return m ? m[1].trim() : s.trim();
}

/* ------------------------------------------------------------------ */

function date(iso) {
	const d = iso ? new Date(iso) : null;

	return d && !isNaN(d) ? d.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' }) : '';
}

const ago = (sec) => data.ago(sec, _('Never'));
const mb = (n) => n ? data.fmtBytes(n) : '';

function installedLabel(st) {
	return st?.installed?.release || st?.installed?.revision || _('Unknown version');
}

function isDev(st) {
	return st?.installed?.flavour != 'release';
}

function changelog(rel) {
	const text = whatsNew(rel?.body);
	const nodes = render(parse(text));

	return E('div', { 'class': 'u-upd-log' }, nodes.length ? nodes : [ E('p', { 'class': 'u-muted' }, [ _('No changelog was published with this release.') ]) ]);
}

function notesLink(rel) {
	const u = rel?.html_url;

	return u && HREF.test(u) ? E('a', { 'href': u, 'target': '_blank', 'rel': 'noopener noreferrer' }, [ _('Release on GitHub') + ' ›' ]) : '';
}

/* the release signature as cortex.update status sends it (latest.signed,
   settings.require_signature), merged over SIGN_OLD: what an older
   cortex-update that sends neither means. It checks no signature
   (cortex.update release_signed() is null for its state) and refuses
   nothing, so no warning and no hidden button then. Checked against the
   backend by cortex-update's tests. */
const SIGN_OLD = { signed: null, require_signature: false };

function signInfo(st) {
	return {
		signed: st?.latest?.signed ?? SIGN_OLD.signed,
		require_signature: st?.settings?.require_signature ?? SIGN_OLD.require_signature
	};
}

/* a release without a signature (latest.signed false) */
const isUnsigned = (st) => signInfo(st).signed === false;

/* the Update button: a release is available and the router would take
   it (not an unsigned one on a router that installs signed releases only) */
const mayInstall = (st) => !!st?.available && !(isUnsigned(st) && signInfo(st).require_signature);

function unsignedWarning(st) {
	return E('div', { 'class': 'u-sinfo warn' }, [
		E('span', {}, [
			E('strong', {}, [ _('This release is not signed.') ]), ' ',
			signInfo(st).require_signature ?
				_('This router installs signed releases only, so it will not install this one.') :
				_('The router cannot confirm that the project published it. It can be installed by hand, but never automatically.')
		])
	]);
}

function devWarning(st) {
	return E('div', { 'class': 'u-sinfo warn' }, [
		E('span', {}, [
			E('strong', {}, [ _('This router runs a development build (%s).').format(installedLabel(st)) ]), ' ',
			_('The release image brings the release defaults: the LAN DHCP server and no key-only SSH from early boot. On a network where another router hands out addresses, that can start a second DHCP server. Development builds are never updated automatically.')
		])
	]);
}

/* what sysupgrade carries over to the new firmware and what it does not */
const keepNote = () => [
	_('Kept: all settings (WiFi, Internet, firewall, DHCP, VPN, VoIP), passwords, SSH keys and scheduled jobs.'),
	_('Not kept: packages you installed yourself, and files you added elsewhere unless /etc/sysupgrade.conf lists them. The traffic history of each device starts again at every restart.')
].map((t) => E('p', { 'class': 'u-fhelp' }, [ t ]));

/* ------------------------------------------------------------------
 * the update itself: confirm (dev) -> download -> verify -> install
 * ------------------------------------------------------------------ */

/* stock: one line on what happens to the stock firmware, or null */
function progressModal(st, stock) {
	const bar = E('div', { 'class': 'u-upd-bar' }, [ E('div', { 'class': 'u-upd-fill', 'style': 'width:0%' }) ]);
	const line = E('p', { 'class': 'spinning' }, [ _('Starting…') ]);
	const note = E('p', { 'class': 'u-muted' }, [ st.latest.signed ?
		_('The router checks the release signature, then the image against the release\'s SHA-256 sums and with sysupgrade, before anything is written. Your settings are kept.') :
		_('The router checks the image against the release\'s SHA-256 sums and with sysupgrade before anything is written. Your settings are kept.')
	]);

	ui.showModal(_('Updating to %s').format(st.latest.tag), [ line, bar, stock ? E('p', {}, [ stock ]) : '', note ]);

	return {
		set(text, pct) {
			dom.content(line, [ text ]);
			bar.hidden = pct == null;
			if (pct != null) bar.firstChild.style.width = `${Math.max(0, Math.min(100, pct))}%`;
		},
		fail(msg) {
			ui.showModal(_('Update not installed'), [
				E('p', {}, [ _('Nothing was written to the flash. The router keeps running %s.').format(installedLabel(st)) ]),
				E('pre', { 'class': 'u-slot-out' }, [ msg || _('(no details)') ]),
				E('div', { 'class': 'button-row' }, [ E('button', { 'type': 'button', 'class': 'btn', 'click': ui.hideModal }, [ _('Close') ]) ])
			]);
		}
	};
}

/* "1.431.17" against another: -1, 0, 1 */
function cmpVersion(a, b) {
	const x = a.split('.').map(Number), y = b.split('.').map(Number);

	for (let i = 0; i < Math.max(x.length, y.length); i++)
		if ((x[i] || 0) != (y[i] || 0)) return (x[i] || 0) < (y[i] || 0) ? -1 : 1;

	return 0;
}

/* a firmware that brings an older Cortex than the one installed says so:
   progress.cortex is known once its signed files are downloaded */
function olderCortex(st) {
	const now = st.cortex?.installed, then = st.progress?.cortex;

	return now && then && cmpVersion(then, now) < 0 ? E('div', { 'class': 'u-sinfo' }, [ E('span', {}, [
		_('This firmware comes with Cortex %s, older than the %s you have.').format(then, now), ' ',
		st.cortex.auto ? _('The router installs the newer one again by itself a few minutes after the start.') :
			_('Install the newer one again after the restart, under Settings › Updates.')
	]) ]) : '';
}

/* back: what the router goes back to, for an update into the slot that does
   not run; null: the stock firmware, as ever */
function rebooting(st, slots, back) {
	ui.showModal(_('Installing %s').format(st.latest.tag), [
		E('p', { 'class': 'spinning' }, [ _('Writing the new firmware, then restarting. This takes a few minutes; do not power off the router.') ]),
		/* only a router with a second firmware slot checks and goes back */
		slots ? E('p', {}, [ _('After the restart the router checks the new firmware by itself, which takes about two minutes. There is nothing to confirm. If the check fails, it goes back to %s.').format(back || _('the stock firmware, from where OpenWrt can be installed again')) ]) : '',
		olderCortex(st),
		E('p', { 'class': 'u-muted' }, [ _('This page reloads when the router answers again.') ])
	]);
}

/* follow the install until the router stops answering (sysupgrade took
   it down), then wait for it to come back. ui.awaitReconnect reloads the
   page as soon as the web server answers, so it starts only once the
   router is down. */
async function awaitDown(st, pm, slots, back) {
	const t0 = Date.now();
	let shown = false;

	while (Date.now() - t0 < 600000) {
		/* without the stream the router may be down already */
		await net.next('update', 2000, 6000);

		let s;

		try { s = await callStatus(); }
		catch (e) { break; }

		const p = s?.progress;

		if (p?.phase == 'failed') return pm.fail(p.error);
		if (p?.phase == 'verifying') pm.set(_('Checking the image again…'), null);
		if (p?.phase == 'installing' && !shown) { rebooting(st, slots, back); shown = true; }
	}

	rebooting(st, slots, back);
	ui.awaitReconnect(window.location.host);
}

/* replace: the person has agreed that this update erases the stock firmware */
async function run(st, force, replace) {
	const here = net.here();
	/* asked now: later the router is busy or gone */
	const slots = await slot.status();

	if (!here()) return;

	const pm = progressModal(st, replace === slot.willReplace(slots) ? slot.updateLine(slots) : null);
	const back = replace || slots?.slots && slots.slots.kind != 'stock' ? _('the version that runs now (%s), with its settings').format(installedLabel(st)) : null;

	try {
		let r = await callDownload();

		if (!r?.ok && r?.error != 'running') throw new Error(r?.error);

		/* download + verify run in the background; follow progress.json
		   (the CLI wrote "downloading" before it answered) */
		for (let i = 0; ; i++) {
			const now = await callStatus(), p = now?.progress;

			/* the user went to another page: nothing is installed behind it */
			if (!here()) return;

			if (p?.tag == st.latest.tag && p.phase == 'ready') { st = Object.assign({}, st, { progress: p, cortex: now.cortex }); break; }
			if (p?.phase == 'failed') throw new Error(p.error);
			if (p?.phase == 'downloading') pm.set(_('Downloading %s… %d%%').format(mb(p.total), p.percent ?? 0), p.percent ?? 0);
			else if (p?.phase == 'verifying') pm.set(_('Verifying the image…'), 100);
			if (i > 1800) throw new Error(_('The download did not finish in time.'));

			await net.next('update', 1000);
		}

		pm.set(_('Verified. Starting the installation…'), null);
		r = await callInstall(!!force, !!replace);

		if (!r?.ok) throw new Error(r?.message || r?.error);

		return awaitDown(st, pm, slots, back);
	}
	catch (e) {
		if (here()) pm.fail(e?.message || String(e));
	}
}

/* dev builds: an explicit confirmation before anything is downloaded */
function confirmDev(st) {
	const box = E('input', { 'type': 'checkbox' });
	const go = E('button', { 'type': 'button', 'class': 'btn cbi-button-negative important', 'disabled': '' }, [ _('Install the release image') ]);

	box.addEventListener('change', () => { go.disabled = !box.checked; });
	go.addEventListener('click', () => { if (box.checked) go_on(st, true); });

	ui.showModal(_('Install a release image on a development build?'), [
		devWarning(st),
		E('p', {}, [ _('Your settings are kept, and the update falls back on its own if the new firmware does not come up healthy.') ]),
		E('label', { 'class': 'u-fcheck' }, [ box, E('span', {}, [ _('I understand. Replace %s with the release %s.').format(installedLabel(st), st.latest.tag) ]) ]),
		E('div', { 'class': 'button-row' }, [ E('button', { 'type': 'button', 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]), ' ', go ])
	]);
}

/* the install guide of this router's releases */
const guide = (st) => st?.repo ? `https://github.com/${st.repo}/blob/main/notes/install-guide.md#your-own-copy-of-the-stock-firmware` : null;

/* the first update that can go into the stock firmware's place, and nobody has chosen */
function confirmReplace(st, force, s) {
	const { box, nodes } = slot.eraseWarning(s, guide(st)), name = slot.stock(s);
	const go = E('button', { 'type': 'button', 'class': 'btn cbi-button-negative important', 'disabled': '' }, [ _('Erase it and update') ]);
	const keep = E('button', { 'type': 'button', 'class': 'btn cbi-button-positive' }, [ _('Keep it and update') ]);

	box.addEventListener('change', () => { go.disabled = !box.checked; });
	/* either answer is saved as the setting first: the firmware erases nothing without it */
	const answer = (on) => slot.keepStock(on).then(() => run(st, force, !on))
		.catch((e) => ui.addNotification(null, E('p', {}, [ e.message ])));

	go.addEventListener('click', () => { if (box.checked) answer(false); });
	keep.addEventListener('click', () => answer(true));

	ui.showModal(_('This update can erase %s').format(name), [
		E('p', {}, [ _('The router has room for two firmware versions. It can now write %s over %s and keep %s, which runs now, as the way back. Later updates take turns in the same way.').format(st.latest.tag, name, installedLabel(st)) ]),
		nodes[0],
		E('p', {}, [ _('Do not unplug the router during the update.') ]),
		E('p', {}, [ _('Or keep %s: then this update replaces the version that runs, as before, and if it fails the router goes back to %s. You can change this later under Settings › Management › Backup and Restart.').format(name, name) ]),
		nodes[1],
		E('div', { 'class': 'button-row' }, [ E('button', { 'type': 'button', 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]), ' ', keep, ' ', go ])
	]);
}

async function go_on(st, force) {
	const s = await slot.status();

	return slot.mayReplace(s) ? confirmReplace(st, force, s) : run(st, force, slot.willReplace(s));
}

function start(st) {
	if (!st?.latest) return;

	return isDev(st) ? confirmDev(st) : go_on(st, false);
}

/* ------------------------------------------------------------------
 * Cortex: no restart. The dialog follows the router's progress; rpcd
 * starts anew in between, so an answer may be missing now and then
 * ------------------------------------------------------------------ */

const NO_RESTART = () => _('No restart: Internet, WiFi and VoIP keep working. Only this page loads again at the end. Your settings are kept.');

async function runCortex(st) {
	const v = st.cortex.latest.version, here = net.here();
	const line = E('p', { 'class': 'spinning' }, [ _('Starting…') ]);
	const say = {
		downloading: _('Downloading…'), checking: _('Checking the signature and the packages…'),
		installing: _('Installing…'), testing: _('Checking that everything works…')
	};
	const end = (title, text, detail) => ui.showModal(title, [
		E('p', {}, [ text ]),
		detail ? E('pre', { 'class': 'u-slot-out' }, [ detail ]) : '',
		E('div', { 'class': 'button-row' }, [ E('button', { 'type': 'button', 'class': 'btn', 'click': () => location.reload() }, [ _('Close') ]) ])
	]);

	useStyles();
	ui.showModal(_('Updating Cortex to %s').format(v), [ line, E('p', { 'class': 'u-muted' }, [ NO_RESTART() ]) ]);

	const r = await L.resolveDefault(callCortexInstall(), null);

	if (!r?.ok && r?.error != 'running')
		return end(_('Update not installed'), _('Nothing was changed.'), r?.error);

	for (let t0 = Date.now(); Date.now() - t0 < 900000; await sleep(1000)) {
		const p = (await L.resolveDefault(callStatus(), null))?.cortex?.progress;

		if (!here()) return;
		if (p?.phase == 'done') {
			dom.content(line, [ _('Done. Loading the new version…') ]);
			return location.reload();
		}
		if (p?.phase == 'back')
			return end(_('Went back to the previous version'), _('Cortex %s did not work on this router, so the previous version is back. Nothing else was touched.').format(v), p.error);
		if (p?.phase == 'failed')
			return end(_('Update not installed'), _('Nothing was changed.'), p.error);
		if (say[p?.phase]) dom.content(line, [ say[p.phase] ]);
	}

	end(_('Update not installed'), _('The router did not say how the update ended. Look under Settings › Updates.'));
}

function showCortex(st, popup) {
	const c = st.cortex;
	const later = () => {
		ui.hideModal();
		if (popup) L.resolveDefault(callCortexDismiss(c.latest.version), null);
	};

	useStyles();
	ui.showModal(c.available ? _('Cortex Update Available') : _('Cortex %s').format(c.latest.version), [
		E('div', { 'class': 'u-upd-head' }, [
			E('div', { 'class': 'u-upd-ver' }, [ _('Cortex %s').format(c.latest.version) ]),
			E('div', { 'class': 'u-muted' }, [ [ date(c.latest.published), c.installed ? _('installed: %s').format(c.installed) : '' ].filter(Boolean).join(' · ') ])
		]),
		c.needs ? E('div', { 'class': 'u-sinfo' }, [ E('span', {}, [ needsText(c) ]) ]) : '',
		changelog(c.latest),
		c.available ? E('p', { 'class': 'u-fhelp' }, [ NO_RESTART() ]) : '',
		E('div', { 'class': 'u-upd-links' }, [ notesLink(c.latest) ]),
		E('div', { 'class': 'button-row' }, [
			E('button', { 'type': 'button', 'class': 'btn', 'click': later }, [ popup ? _('Later') : _('Close') ]), ' ',
			c.available ? E('button', { 'type': 'button', 'class': 'btn cbi-button-positive important', 'click': () => runCortex(st) }, [ _('Update') ]) : ''
		])
	], 'u-upd-modal');
}

/* what a Cortex version waits for */
function needsText(c) {
	return c.needs.firmware ? _('Cortex %s needs firmware %s or newer. Update the firmware first.').format(c.latest.version, c.needs.firmware) :
		_('Cortex %s needs a newer firmware, which is not released yet.').format(c.latest.version);
}

/* Cortex was updated (by itself, or from another window) while this page is
   open: load it again, unless a dialog is open or something is not saved. The
   offer of an update is no such dialog: nothing is typed there */
let shownVersion = null, watching = false;

const unsaved = () => net.typed() || !!document.querySelector('.u-ebar:not([hidden])') ||
	/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName) ||
	(document.body.classList.contains('modal-overlay-active') && !document.querySelector('#modal_overlay .modal.u-upd-modal'));

function watch(st) {
	shownVersion ??= st?.cortex?.installed;

	if (watching || !shownVersion) return;

	watching = true;

	let asked = Date.now(), due = false;	/* due: the router had news of an update while nobody saw this page */
	const look = () => {
		if (document.hidden || (!due && Date.now() - asked < 60000)) return;

		asked = Date.now();
		due = false;
		L.resolveDefault(callStatus(), null).then((s) => {
			const v = s?.cortex?.installed;

			if (v && v != shownVersion && !cortexBusy(s) && !unsaved()) location.reload();
		});
	};

	net.onNewsAlways('update', () => { due = true; look(); });
	document.addEventListener('visibilitychange', look);
	window.setInterval(look, 300000);
}

/* "Update Available" with the changelog */
function showRelease(st, popup) {
	const later = () => {
		ui.hideModal();
		if (popup) L.resolveDefault(callDismiss(st.latest.tag), null);
	};

	/* what happens to the stock firmware, as soon as the router has told */
	const stock = E('p', { 'class': 'u-upd-stock', 'hidden': '' });

	if (mayInstall(st))
		slot.status().then((s) => {
			const line = slot.updateLine(s);

			if (line) dom.content(stock, [ slot.willReplace(s) ? E('strong', {}, [ line ]) : line ]);
			stock.hidden = !line;
		});

	ui.showModal(_('Update Available'), [
		E('div', { 'class': 'u-upd-head' }, [
			E('div', { 'class': 'u-upd-ver' }, [ st.latest.tag ]),
			E('div', { 'class': 'u-muted' }, [
				[ date(st.latest.published), mb(st.latest.size), _('installed: %s').format(installedLabel(st)) ].filter(Boolean).join(' · ')
			])
		]),
		isDev(st) ? devWarning(st) : '',
		isUnsigned(st) ? unsignedWarning(st) : '',
		changelog(st.latest),
		stock,
		...(mayInstall(st) ? keepNote() : []),
		E('div', { 'class': 'u-upd-links' }, [ notesLink(st.latest) ]),
		E('div', { 'class': 'button-row' }, [
			E('button', { 'type': 'button', 'class': 'btn', 'click': later }, [ popup ? _('Later') : _('Close') ]), ' ',
			mayInstall(st) ? E('button', { 'type': 'button', 'class': 'btn cbi-button-positive important', 'click': () => start(st) }, [ _('Update') ]) : ''
		])
	], 'u-upd-modal');
}

/* ------------------------------------------------------------------ */

return baseclass.extend({
	/* exported for the tests and the Firmware tab */
	parse: parse,
	render: render,
	whatsNew: whatsNew,
	NOTES_HEADING: NOTES_HEADING,
	BUSY: BUSY,
	isBusy: isBusy,

	/* -> status, or null without the backend */
	status() {
		return L.resolveDefault(callStatus(), null).then((s) => s?.installed ? s : null);
	},

	/* the status call as it is: a rejection reaches the caller */
	rawStatus: () => callStatus(),

	/* "Check now": ask GitHub, then wait (up to 25 s) until the check is
	   done -> the new status (null without the backend) */
	checkNow() {
		const t0 = Date.now();
		const poll = () => this.status().then((s) => s?.checking && Date.now() - t0 < 25000 ? net.next('update', 1000, 5000).then(poll) : s);

		return callCheck(true).then(() => sleep(800)).then(poll);
	},

	/*
	 * Page start (from the theme's menu script): for a signed-in admin,
	 * once per browser session, show the popup when a release is
	 * available and was not dismissed. The check itself is cached on the
	 * router (at most one GitHub request an hour from here).
	 */
	popup() {
		const path = L.env.dispatchpath || [];

		if (!L.env.sessionid || path[0] != 'admin') return Promise.resolve();

		let seen = null, checked = null;

		try { seen = sessionStorage.getItem(SEEN); checked = sessionStorage.getItem(`${SEEN}.checked`); } catch (e) {}

		/* "check" (cached for an hour on the router) once per browser
		   session; every other page only reads the status */
		const q = checked ? callStatus() : callCheck(false);

		try { sessionStorage.setItem(`${SEEN}.checked`, '1'); } catch (e) {}

		return L.resolveDefault(q, null).then((st) => {
			watch(st);

			/* the firmware first: it brings a Cortex of its own */
			const c = st?.cortex, fw = st?.available && st.latest?.tag && st.dismissed != st.latest.tag;
			const tag = fw ? st.latest.tag : c?.available && c.dismissed != c.latest.version ? `cortex ${c.latest.version}` : null;

			if (!tag || seen == tag) return;
			if (isBusy(st) || cortexBusy(st)) return;
			if (document.body.classList.contains('modal-overlay-active')) return;

			try { sessionStorage.setItem(SEEN, tag); } catch (e) {}

			useStyles();
			if (fw) showRelease(st, true);
			else showCortex(st, true);
		});
	},

	/* Settings › System › Firmware: the Updates card */
	card(st, redraw) {
		useStyles();

		if (!st)
			return E('p', { 'class': 'u-muted' }, [ _('The update service (cortex-update) is not installed.') ]);

		const dev = isDev(st);
		const kv = (k, v) => E('div', { 'class': 'u-kv' }, [ E('span', {}, [ k ]), E('span', {}, Array.isArray(v) ? v : [ v ]) ]);
		const msg = E('span', { 'class': 'u-acts-msg', 'role': 'status' });
		const cmp = st.compare;
		const head = st.error ?
			E('div', { 'class': 'u-sinfo warn' }, [ E('span', {}, [ _('The last check failed: %s').format(st.error) ]) ]) :
			cmp == 'upgrade' ? E('div', { 'class': 'u-sinfo' }, [ E('span', {}, [ _('%s is available.').format(st.latest.tag) ]) ]) :
			cmp == 'current' ? E('div', { 'class': 'u-sinfo' }, [ E('span', {}, [ _('This router runs the latest release.') ]) ]) :
			cmp == 'unknown' ? E('div', { 'class': 'u-sinfo warn' }, [ E('span', {}, [
				_('This router runs a build that is not a release (%s), so it cannot tell whether %s is newer. Installing it is up to you.').format(installedLabel(st), st.latest.tag) ]) ]) :
			cmp == 'newer' ? E('div', { 'class': 'u-sinfo' }, [ E('span', {}, [ _('This router runs a newer build than the latest release.') ]) ]) :
			E('div', { 'class': 'u-sinfo' }, [ E('span', {}, [ _('No release information yet. Check now to ask GitHub.') ]) ]);

		const check = (ev) => {
			const b = ev.currentTarget;

			b.disabled = true;
			dom.content(msg, [ _('Checking…') ]);
			msg.className = 'u-acts-msg';

			return this.checkNow().then((s) => redraw?.(s))
				.catch((e) => { dom.content(msg, [ e.message ]); msg.className = 'u-acts-msg u-bad'; })
				.finally(() => { b.disabled = false; });
		};

		/* settings: staged like every Settings page, applied with Save & Apply */
		const sv = st.settings || {};
		const enabled = E('input', { 'type': 'checkbox', 'checked': sv.enabled ? '' : null });
		const auto = E('input', { 'type': 'checkbox', 'checked': sv.auto_install && !dev ? '' : null, 'disabled': dev ? '' : null });
		const time = E('input', { 'type': 'text', 'class': 'cbi-input-text u-upd-time', 'value': sv.time, 'placeholder': 'HH:MM', 'aria-label': _('Time') });
		const smsg = E('span', { 'class': 'u-acts-msg', 'role': 'status' });
		const sync = () => { time.disabled = !enabled.checked; auto.disabled = dev || !enabled.checked; };
		const save = E('button', { 'type': 'button', 'class': 'btn', 'click': () => {
			if (data.vHHMM(time.value)) {
				dom.content(smsg, [ data.vHHMM(time.value) ]);
				smsg.className = 'u-acts-msg u-bad';
				return;
			}

			callSetSettings(enabled.checked, !dev && auto.checked, time.value.trim()).then((r) => {
				if (!r?.ok) throw new Error(r?.error || _('The router refused the change.'));
				dom.content(smsg, [ _('Staged. Use Save & Apply to apply it.') ]);
				smsg.className = 'u-acts-msg u-ok';
			}).catch((e) => { dom.content(smsg, [ e.message ]); smsg.className = 'u-acts-msg u-bad'; });
		} }, [ _('Save') ]);
		const cron = st.cron?.hour != null ? _('Runs at %02d:%02d, a few minutes after the chosen time, so routers do not all ask GitHub at once.').format(st.cron.hour, st.cron.minute) : '';

		enabled.addEventListener('change', sync);
		sync();

		return E('div', { 'class': 'u-slot u-upd' }, [
			head,
			st.available && isUnsigned(st) ? unsignedWarning(st) : '',
			E('div', { 'class': 'u-slot-kv' }, [
				kv(_('Installed'), [ installedLabel(st), ' ', data.chip(dev ? _('dev build') : _('release'), dev ? 'warn' : '') ]),
				kv(_('Latest release'), st.latest ? [ st.latest.tag, st.latest.published ? ` · ${date(st.latest.published)}` : '' ].join('') : '-'),
				kv(_('Last check'), ago(st.last_check)),
				st.progress?.phase == 'ready' ? kv(_('Downloaded'), _('%s, verified').format(st.progress.tag)) : ''
			]),
			E('div', { 'class': 'u-sact' }, [
				E('button', { 'type': 'button', 'class': 'btn', 'click': check }, [ _('Check now') ]),
				st.latest ? E('button', { 'type': 'button', 'class': 'btn', 'click': () => showRelease(st, false) }, [ _('Changelog') ]) : '',
				mayInstall(st) ? E('button', { 'type': 'button', 'class': 'btn cbi-button-positive', 'click': () => start(st) }, [ _('Update to %s').format(st.latest.tag) ]) : '',
				msg
			]),
			E('div', { 'class': 'u-fhead' }, [ _('Automatic updates') ]),
			E('div', { 'class': 'u-upd-set' }, [
				E('label', { 'class': 'u-fcheck' }, [ enabled, E('span', {}, [ _('Check for updates every day') ]) ]),
				E('label', { 'class': `u-fcheck${dev ? ' u-fdis' : ''}` }, [ auto, E('span', {}, [ _('Install updates automatically') ]) ]),
				dev ? E('p', { 'class': 'u-fhelp' }, [ _('Not available on a development build: its release image would bring the release defaults (DHCP server on the LAN). Install updates by hand here instead.') ]) :
					E('p', { 'class': 'u-fhelp' }, [ _('Only newer releases are installed, at the check time. Settings are kept, and a new firmware that does not come up healthy falls back by itself.') ]),
				E('label', { 'class': 'u-fcheck' }, [ E('span', {}, [ _('Check time') ]), time ]),
				cron ? E('p', { 'class': 'u-fhelp' }, [ cron ]) : '',
				E('div', { 'class': 'u-sact' }, [ save, smsg ])
			])
		]);
	},

	start: start,
	guide: guide,
	show: (st) => showRelease(st, false),
	showCortex: (st) => showCortex(st, false),
	cortexBusy: cortexBusy,
	CORTEX_BUSY: CORTEX_BUSY,
	needsText: needsText,
	cmpVersion: cmpVersion,
	isDev: isDev,
	isUnsigned: isUnsigned,
	mayInstall: mayInstall,
	keepNote: keepNote,
	/* stage the update settings in this session (the setup wizard) */
	setSettings: (enabled, auto, time, cortex) => callSetSettings(!!enabled, !!auto, time, cortex)
});
