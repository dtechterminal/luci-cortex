'use strict';
'require baseclass';
'require rpc';
'require cortex.modal as ui';
'require cortex.ui as cui';
'require cortex.e as E';

/*
 * Channel AI (package cortex-chanai, rpcd object cortex.chanai): the calls,
 * the words for its states, reasons, errors and history events, and the
 * radio limits (DFS, 160 MHz) as the phy reports them. Used by
 * Settings › WiFi (Channel Plan, radio editor) and the Channel AI tab.
 *
 * Nothing here is board-specific: DFS and 160 MHz come from the daemon's
 * phy readout (radar_detect_widths from the nl80211 interface
 * combinations, the regdb DFS region and flags) and iwinfo's htmodes.
 * The wiphy needs no interface, so the daemon reads it for a radio that
 * is off too. Only when nothing could be read (Channel AI missing, or the
 * phy not found) are the limits unknown, and DFS is then treated as not
 * usable.
 *
 * Times are shown in router time (status.tz_offset), like the nightly
 * window, whatever the browser's time zone.
 * Licensed to the public under the Apache License 2.0.
 */

const callStatus = rpc.declare({ object: 'cortex.chanai', method: 'status', params: [ 'radio' ], expect: { '': {} } });
const callHistory = rpc.declare({ object: 'cortex.chanai', method: 'history', params: [ 'range', 'radio', 'limit' ], expect: { '': {} } });
const callGetSettings = rpc.declare({ object: 'cortex.chanai', method: 'get_settings', expect: { '': {} } });
const callSetSettings = rpc.declare({ object: 'cortex.chanai', method: 'set_settings', expect: { '': {} }, params: {
	enabled: true, nightly: true, nightly_apply: true, window_start: true, window_end: true, remember_channel: true, overlap_2g: true, radios: true,
	min_gain: true, stay_bonus: true, busy_bytes: true, call_bytes: true, max_stations: true, min_sta_ratio: true
} });
const callOptimize = rpc.declare({ object: 'cortex.chanai', method: 'optimize', params: [ 'radio', 'force' ], expect: { '': {} } });
const callApply = rpc.declare({ object: 'cortex.chanai', method: 'apply', params: [ 'radio', 'plan_id', 'force' ], expect: { '': {} } });
const callDismiss = rpc.declare({ object: 'cortex.chanai', method: 'dismiss', params: [ 'radio', 'plan_id' ], expect: { '': {} } });

/* Fallbacks for when the daemon does not send these (Channel AI missing
 * or older): the source is cortex-chanai's chanai.uc.
 * Licence-exempt 5 GHz ends here (IN: G.S.R. 1048(E)), chanai.uc
 * BAND_EDGE; status sends each radio's band_edge. No block may reach
 * past it, so never 160 MHz at 163. */
const BAND_EDGE = { IN: 5875 };
/* the 2.4 GHz channels that do not overlap, chanai.uc DEFAULT_2G; status sends default_2g */
const DEFAULT_2G = [ 1, 6, 11 ];

/* iwinfo htmodes that mean 160 MHz: the one copy of the 'listed' half of
   the 160 MHz rule (w160Ok(), caps()) */
const has160 = (modes) => (modes || []).some((m) => /^(VHT|HE|EHT)160$/.test(m));

const STATE = {
	disabled: _('Radio off'),
	off: _('Channel AI off'),
	stopped: _('Not running'),
	excluded: _('Not managed'),
	idle: _('Watching'),
	cac: _('Checking for radar'),
	deferred: _('Waiting'),
	scanning: _('Scanning nearby channels…'),
	confirming: _('Double-checking the result…'),
	proposed: _('Better channel found'),
	applying: _('Switching channel…'),
	checking: _('Checking devices after the switch…'),
	rollback: _('Switching back…')
};

/* why a run or a move is waiting */
const REASON = {
	call_active: _('a phone call is in progress'),
	clients_busy: _('devices on this radio are busy'),
	possible_call: _('a device looks like it is on a WiFi call'),
	many_clients: _('many devices are connected'),
	daily_limit: _('it already moved this radio in the last 24 hours'),
	scan_unsupported: _('this radio cannot scan other channels while it broadcasts')
};

const ERROR = {
	no_radio: _('This radio was not found.'),
	disabled: _('Channel AI is off. Turn it on under Settings and apply the change.'),
	not_running: _('Channel AI is not running. It starts shortly after it is turned on and applied.'),
	radio_down: _('This radio is off.'),
	radio_excluded: _('This radio is left out of Channel AI.'),
	busy: _('Channel AI is already working on this radio. Try again when it has finished.'),
	call_active: _('A phone call is in progress. Try again after the call.'),
	clients_busy: _('Devices on this radio are busy right now (one moved more than %s in the last minute).'),
	possible_call: _('A device on this radio looks like it is on a WiFi call.'),
	no_plan: _('This proposal is no longer available.'),
	plan_expired: _('This proposal has expired. Run Optimize Now again.'),
	stale_plan: _('The radio has changed channel since this proposal. Run Optimize Now again.'),
	csa_failed: _('The radio refused the channel switch. Nothing changed.'),
	scan_failed: _('The scan failed. Nothing changed.'),
	scan_unsupported: _('This radio\'s driver cannot scan other channels while the radio broadcasts, so Channel AI cannot compare channels on it. Nothing changed.'),
	radar_channel: _('This radio is on a channel with radar detection and has to listen there all the time, so Channel AI does not scan. WiFi leaves the channel by itself when it hears a radar.'),
	radar_wait: _('WiFi on this radio is still checking for radar. Try again in a minute.'),
	width_unsupported: _('This radio runs 80+80 MHz, which Channel AI does not handle.'),
	radio_not_ready: _('The radio is not ready yet. Try again in a minute.'),
	dfs_target: _('The target is a DFS channel, which this radio cannot use. Nothing changed.'),
	queue_failed: _('The request could not be passed to Channel AI. Try again.'),
	unavailable: _('Channel AI did not answer.')
};

/* busy clients can be overridden with force; a phone call never */
const FORCEABLE = { clients_busy: 1, possible_call: 1 };

const TRIGGER = { nightly: _('Nightly'), manual: _('Optimize Now'), radar: _('Radar'), rollback: _('Rollback'), external: _('Outside Channel AI') };

const RESULT = {
	scan: { no_change: _('No better channel'), proposed: _('Change proposed'), deferred: _('Waited'), skipped: _('Skipped'),
		failed: _('Scan failed'), dismissed: _('Kept current channel') },
	move: { ok: _('Moved'), rolled_back: _('Switched back'), failed: _('Move failed'), skipped: _('Move skipped'), deferred: _('Switch-back waiting') },
	radar: { detected: _('Radar detected'), ok: _('Moved for radar') },
	external: { ok: _('Channel changed') }
};

/* status.radios[].channels[].reason */
const CHAN_REASON = {
	width: _('No block at this width here'),
	dfs: _('DFS: needs radar detection, and is used only at 160 MHz'),
	no_ir: _('Transmitting is not allowed here'),
	plan: _('Left out in your channel plan'),
	country_edge: _('The block would run past the band edge'),
	band_default: _('On 2.4 GHz Channel AI uses only 1, 6 and 11, which do not overlap, unless you allow overlapping channels'),
	radar_ban: _('Radar was seen here in the last 30 minutes')
};

function obj(r) {
	return r && typeof r == 'object' && !Array.isArray(r) ? r : null;
}

/* rpc reply -> { ok, error, ... }; an absent object or a denied call gives {} */
function act(p) {
	return Promise.resolve(p).then((r) => obj(r) && Object.keys(r).length ? r : { ok: false, error: 'unavailable' })
		.catch((e) => ({ ok: false, error: 'unavailable', message: e?.message }));
}

/* data.js's (reached through cortex.ui) */
const ago = (t) => cui.ago(t);

/* the router's offset from UTC in seconds (status.tz_offset), or null:
   then the browser's own time zone is used */
let tzOff = null;

/* a Date whose UTC fields are router time, and the formatter options */
function routerDate(t) {
	return tzOff == null ? [ new Date(t * 1000), {} ] : [ new Date((t + tzOff) * 1000), { timeZone: 'UTC' } ];
}

/* "03:12" today, "Dec 2, 03:12" otherwise, in router time */
function when(t) {
	if (!t) return null;

	const [ d, o ] = routerDate(t);
	const [ n ] = routerDate(Date.now() / 1000);
	const day = (x) => tzOff == null ? x.toDateString() : x.toISOString().slice(0, 10);

	return new Intl.DateTimeFormat(undefined, Object.assign(day(n) == day(d) ? { hour: '2-digit', minute: '2-digit' } :
		{ month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }, o)).format(d);
}

/* full date and time in router time, for tooltips */
function full(t) {
	if (!t) return '';

	const [ d, o ] = routerDate(t);

	return new Intl.DateTimeFormat(undefined, Object.assign({ dateStyle: 'medium', timeStyle: 'medium' }, o)).format(d);
}

const bytes = (n) => cui.fmtBytes(n);

const pct = (v) => v == null ? '-' : `${Math.round(v * 100)}%`;
const dbm = (v) => v == null ? '-' : `${Math.round(v)} dBm`;
const score = (v) => v == null ? '-' : (+v).toFixed(2);
const sentence = (s) => s ? String(s).charAt(0).toUpperCase() + String(s).slice(1) : '';

/* may a channel with radar detection (DFS) be used at this width (MHz)? Where
   160 MHz is available it is used for that only: narrower widths have channels
   without radar detection. Else as the daemon says. */
const dfsOk = (r, width) => r?.width160?.available === true ? +width == 160 : r?.dfs?.available === true;

/* "52-144": first and last of a sorted channel list */
function span(chans) {
	if (!chans.length) return '';

	return chans.length > 1 ? `${chans[0]}-${chans[chans.length - 1]}` : String(chans[0]);
}

return baseclass.extend({
	BAND: cui.BAND,
	DEFAULT_2G: DEFAULT_2G,
	STATE: STATE,
	REASON: REASON,
	TRIGGER: TRIGGER,
	CHAN_REASON: CHAN_REASON,
	FORCEABLE: FORCEABLE,
	/* said where 160 MHz is picked */
	NOTE_160: _('At 160 MHz this radio first listens for radar, so its WiFi starts about a minute later, every time. When it hears a radar, it leaves the channel at once: its WiFi can be off for a minute, or go on at 80 MHz. Fewer devices can use 160 MHz than 80 MHz. 2.4 GHz is not affected.'),
	fmt: { ago, when, full, pct, dbm, score, sentence, bytes },
	span: span,

	/* status, or null when Channel AI is not installed or not allowed; it
	   also sets the router time zone used by fmt.when() */
	status(radio) {
		return Promise.resolve(callStatus(radio)).then((r) => {
			if (!obj(r) || !Array.isArray(r.radios)) return null;
			if (typeof r.tz_offset == 'number') tzOff = r.tz_offset;
			/* by this browser's clock, for the countdown */
			r.radios.forEach((x) => { if (x.cac) x.cac.end = Date.now() + x.cac.left * 1000; });
			return r;
		}).catch(() => null);
	},

	history(range, radio, limit) {
		return Promise.resolve(callHistory(range || '24h', radio, limit)).then((r) => Array.isArray(r?.events) ? r.events : []).catch(() => []);
	},

	settings() {
		return Promise.resolve(callGetSettings()).then((r) => obj(r) && 'enabled' in r ? r : null).catch(() => null);
	},

	setSettings: (o) => act(callSetSettings(o)),
	optimize: (radio, force) => act(callOptimize(radio, !!force)),
	apply: (radio, id, force) => act(callApply(radio, id, !!force)),
	dismiss: (radio, id) => act(callDismiss(radio, id)),

	/* The Channel AI page is installed and this login may use it (menu
	   node admin/settings/wifi/chanai, ACL and fs depends satisfied). */
	available() {
		return ui.menu.load().then((tree) => !![ 'admin', 'settings', 'wifi', 'chanai' ]
			.reduce((n, k) => n?.children?.[k], tree)?.satisfied).catch(() => false);
	},

	/* WiFi | Channel AI, above both pages */
	tabs(active) {
		return cui.cap([ { id: 'wifi', label: _('WiFi Networks') }, { id: 'chanai', label: _('Channel AI') } ], active, (id) => {
			if (id != active)
				location.href = id == 'chanai' ? L.url('admin/settings/wifi/chanai') : L.url('admin/settings/wifi');
		}, 'u-stabs');
	},

	/* st: status or settings, for the thresholds the text quotes */
	error(code, fallback, st) {
		if (code == 'clients_busy')
			return ERROR.clients_busy.format(bytes(st?.busy_bytes ?? 1000000));

		return ERROR[code] || fallback || sentence(code) || ERROR.unavailable;
	},

	reason(code) {
		return REASON[code] || sentence(code);
	},

	result(e) {
		return RESULT[e.type]?.[e.result] || sentence(e.result);
	},

	radio(st, name) {
		return (st?.radios || []).filter((r) => r.name == name)[0] || null;
	},

	/*
	 * Is this channel a DFS channel? From the daemon's per-channel flag
	 * when it has one; otherwise the 5250-5730 MHz range, which needs radar
	 * detection under every regulatory domain this firmware ships.
	 */
	isDfs(r, ch, mhz) {
		const c = (r?.channels || []).filter((x) => x.channel == ch)[0];

		if (c) return !!c.dfs;

		return mhz >= 5250 && mhz <= 5730;
	},

	dfsOk: dfsOk,

	/*
	 * While WiFi listens for radar before it starts: a line that counts down,
	 * else null. The daemon's news draws the page again when it is over.
	 */
	cacNode(r) {
		if (!r?.cac) return null;

		const end = r.cac.end;
		const text = () => {
			const s = Math.ceil((end - Date.now()) / 1000);

			return s > 0 ? _('Checking for radar, WiFi starts in %d s').format(s) : _('Checking for radar, WiFi starts in a moment');
		};
		const node = E('span', { 'class': 'u-cac' }, [ text() ]);
		const tick = () => {
			if (!node.isConnected) return;

			node.textContent = text();
			if (Date.now() < end) window.setTimeout(tick, 1000);
		};

		window.setTimeout(tick, 1000);

		return node;
	},

	/* the last radar and where WiFi went, while it matters: the channels are
	   still closed, or WiFi still has the narrower width it fell back to */
	radarText(r) {
		const x = r?.radar;

		if (!x) return null;

		const narrow = x.to && x.to.width < x.from?.width && r.width == x.to.width;

		if (x.until <= Date.now() / 1000 && !narrow) return null;

		return [
			_('Radar was heard on channel %s at %s. WiFi may not use it until %s.').format(x.channels, when(x.t), when(x.until)),
			x.to ? _('WiFi moved to channel %d at %d MHz.').format(x.to.channel, x.to.width) : _('WiFi is moving to another channel.'),
			narrow ? _('It goes back to %d MHz when the radio is switched off and on again, or the router restarts.').format(x.from.width) : null
		].filter(Boolean).join(' ');
	},

	/* 160 MHz may be used: the daemon's check passed and iwinfo lists a
	   160 MHz mode (without htmodes, the daemon's word alone) */
	w160Ok: (r, htmodes) => r?.width160?.available === true &&
		(!htmodes?.length || has160(htmodes)),

	/* the top of the licence-exempt 5 GHz band in MHz, or null: the
	   daemon's per-radio band_edge (null there means none), else the
	   fallback table by country */
	edge(r, country) {
		if (r && 'band_edge' in r) return r.band_edge ?? null;

		return BAND_EDGE[r?.country || country] || null;
	},

	/* the non-overlapping 2.4 GHz channels: status default_2g, else the fallback */
	default2g: (st) => Array.isArray(st?.default_2g) && st.default_2g.length ? st.default_2g : DEFAULT_2G,

	/* 5 GHz block starts per width from status (blocks_5g), or null: then
	   data.block5() uses its fallback */
	blocks: (st) => obj(st?.blocks_5g),

	/*
	 * The radio's DFS and 160 MHz limits as plain lines, computed from the
	 * phy: radar_widths and the regdb DFS region (status.dfs), the 160 MHz
	 * check (status.width160: a regdb 160 block, radar detection for 160,
	 * a passed test of this WiFi chip) and the widths iwinfo lists.
	 * installed: Channel AI answered (false: nothing can read the radar
	 * widths, so DFS and 160 MHz stay off).
	 * -> null (not 5 GHz) | { dfs: { known, available, text }, w160: { known, available, listed, text } }
	 */
	caps(r, iw, band, installed) {
		if ((r?.band || band) != '5g')
			return null;

		const modes = iw?.htmodes || [];
		const listed = has160(modes);
		const dfsChans = (r?.channels || []).filter((c) => c.dfs).map((c) => c.channel);
		const label = dfsChans.length ? _('DFS channels (%s)').format(span(dfsChans)) : _('DFS channels');
		const country = r?.country || '?';
		const d = obj(r?.dfs);
		const w = obj(r?.width160);
		let dfs, w160;

		if (!d)
			dfs = { known: false, available: false, text: installed === false ?
				_('%s: not used. Without Channel AI this page cannot read the radio\'s radar detection.').format(label) :
				_('%s: not used. Channel AI could not read this radio\'s radar detection.').format(label) };
		else if (d.available)
			dfs = { known: true, available: true, text: dfsOk(r, 160) ?
				_('%s: used, because this radio is set to 160 MHz. WiFi listens for radar there and leaves when it hears one.').format(label) :
				_('%s: available. This radio detects radar at %s MHz.').format(label, (r.radar_widths || []).join(', ')) };
		else
			dfs = { known: true, available: false, text: {
				no_radar_detection: _('%s: not available. This radio has no radar detection, so using them is not allowed.').format(label),
				width_not_covered: _('%s: not available at %d MHz. This radio detects radar only at %s MHz.').format(label, r.width || 0, (r.radar_widths || []).join(', ')),
				dfs_region_unset: _('%s: not available. The regulatory database has no radar rules for country %s.').format(label, country),
				off: dfsOk(r, 160) ? _('%s: used only at 160 MHz. Narrower widths have channels without radar detection.').format(label) :
					_('%s: not used. This radio could use them, but this firmware does not offer them yet.').format(label)
			}[d.reason] || _('%s: not available.').format(label) };

		if (!listed && modes.length)
			w160 = { known: true, available: false, listed: false, text: _('160 MHz: not supported by this radio.') };
		else if (!w)
			w160 = { known: false, available: false, listed: listed, text: installed === false ?
				_('160 MHz: not offered. Without Channel AI this page cannot check that the radio can use it.') :
				_('160 MHz: not offered. Channel AI could not read this radio\'s limits.') };
		else if (w.available)
			w160 = { known: true, available: listed || !modes.length, listed: listed, text: [ (w.blocks || []).length ?
				_('160 MHz: available on %s.').format(w.blocks.join(', ')) : _('160 MHz: available.'),
				w.trial ? _('Only for a test: after a restart of the router it is no longer offered.') : null ].filter(Boolean).join(' ') };
		else {
			/* every reason that holds: e.g. no radar detection AND no
			   passed 160 MHz test, so a DFS fix alone would not bring it */
			const why = {
				band: _('it is not supported on this band'),
				regdb: _('the regulatory database allows no 160 MHz block for country %s').format(country),
				no_radar_detection: _('every 160 MHz block here includes DFS channels, and this radio has no radar detection'),
				dfs_region_unset: _('every 160 MHz block here includes DFS channels, and the regulatory database has no radar rules for country %s').format(country),
				not_verified: listed ? _('the radio can do it, but it has not passed its test on this router yet') :
					_('it has not passed its test on this router yet')
			};
			const parts = (w.reasons || [ w.reason ]).map((k) => why[k]).filter(Boolean);

			w160 = { known: true, available: false, listed: listed, text: parts.length ?
				_('160 MHz: not offered: %s.').format(parts.join(_('; and '))) : _('160 MHz: not offered.') };
		}

		return { dfs, w160 };
	}
});
