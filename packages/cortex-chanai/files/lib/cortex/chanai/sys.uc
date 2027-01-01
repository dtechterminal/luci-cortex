// cortex.chanai.sys: the engine's view of the router.
//
// Everything is read in-process: nl80211 (survey, stations, wiphy, regdb,
// scan, and radar / channel-switch events from an nl80211 listener) and
// ubus (network.wireless, hostapd get_status). It subscribes to no hostapd
// object: a subscriber makes hostapd send a notification for every probe
// request. The only fork is the asterisk call count, and only when a run
// or a move is about to start, never per sample. The only things it
// changes:
//  - "ubus call hostapd switch_channel" (hostapd.uc), a CSA on the running
//    interface: args { phy, frequency, center_freq1, center_freq2,
//    sec_channel, oper_chwidth, csa_count };
//  - an off-channel scan (nl80211 TRIGGER_SCAN with the AP flag), only
//    when the engine runs an optimisation;
//  - wireless.<radio>.channel, committed with libuci (no ubus config event,
//    so nothing reloads), only for "Remember channel";
//  - its own files: RAM under /var/run/cortex-chanai and the history in
//    /etc/cortex/chanai-history.jsonl (rate-limited by the engine).
// Licensed under the GNU General Public License v2.0 only.
'use strict';

import * as fs from 'fs';
import * as nl80211 from 'nl80211';
import { cursor } from 'uci';
import { router_seed } from 'cortex.common';
import * as ai from 'cortex.chanai';
import { news } from 'cortex.news';

let syslog_mod = null;
try {
	syslog_mod = require('log');
	syslog_mod.openlog('cortex-chanai', syslog_mod.LOG_PID, syslog_mod.LOG_DAEMON);
} catch (e) {
	syslog_mod = null;
}

/* cortex.chanai's (the rpcd plugin reads the same files) */
export const RUN = ai.RUN;
export const PERSIST = ai.PERSIST;
export const CONF = ai.CONF;

const NL = nl80211.const;
const SCAN_FLAG_AP = 1 << 2;
const FEATURE_AP_SCAN = 1 << 8;		/* NL80211_FEATURE_AP_SCAN */
const RADAR_DETECTED = 0;		/* NL80211_RADAR_DETECTED */
const CMD_RADAR_DETECT = NL.NL80211_CMD_RADAR_DETECT ?? 94;
const CMD_CH_SWITCH_NOTIFY = NL.NL80211_CMD_CH_SWITCH_NOTIFY ?? 88;
const QUEUE_MAX = 64;

export function write_atomic(path, text) {
	const tmp = `${path}.tmp`;

	if (!fs.writefile(tmp, text)) return false;

	return fs.rename(tmp, path);
}

export function read_json(path) {
	let v;

	try { v = json(fs.readfile(path) ?? ''); } catch (e) { v = null; }

	return v;
}

/* the per-router seed of the nightly slot: cortex-common's, the same
 * one the speed test and the update check spread out by */
export function seed() {
	return router_seed();
}

/* The Asterisk binary: its fixed install path, the one g2425g-voice's
 * voice.uc also names as ASTERISK_BIN. cortex-chanai cannot import that:
 * g2425g-voice is not a dependency and ships in the firmware repo, not
 * this feed, and ucode's require() cannot load an ES module (one that
 * uses export), so a guarded require would always fall back to this. */
const ASTERISK_BIN = '/usr/sbin/asterisk';

/* JSON-lines history file -> array (same format as cortex-speedtest's) */
export function history_read(path) {
	const out = [];

	for (let l in split(fs.readfile(path) ?? '', '\n')) {
		if (l == '') continue;

		let r;

		try { r = json(l); } catch (e) { r = null; }
		if (type(r) == 'object') push(out, r);
	}

	return out;
}

/*
 * The phy of a wifi-device from its config, read-only, the way wifi-scripts'
 * find_phy() matches it (path, then macaddr, then the phy option), but
 * without renaming anything. Works while the radio is off. sysfs: the
 * /sys/class/ieee80211 directory (tests pass a fixture).
 */
export function phy_by_config(cfg, sysfs) {
	sysfs ??= '/sys/class/ieee80211';

	const phys = fs.lsdir(sysfs) ?? [];
	const idx = (p) => +trim(fs.readfile(`${sysfs}/${p}/index`) ?? '0');

	for (let path in (type(cfg?.path) == 'array' ? cfg.path : [ cfg?.path ])) {
		if (!path) continue;

		const parts = split(path, '+');
		let m = filter(phys, (p) => {
			const rp = fs.realpath(`${sysfs}/${p}/device`) ?? '';

			return rp != '' && substr(rp, -length(parts[0])) == parts[0];
		});

		m = sort(m, (a, b) => idx(a) - idx(b));

		if (m[+(parts[1] ?? 0)]) return m[+(parts[1] ?? 0)];
	}

	if (cfg?.macaddr)
		for (let p in phys)
			if (trim(fs.readfile(`${sysfs}/${p}/macaddress`) ?? '') == lc(cfg.macaddr)) return p;

	if (cfg?.phy && cfg.phy in phys)
		return cfg.phy;

	return null;
}

/*
 * nl80211 radar and channel-switch events, in-process (the mlme multicast
 * group, which the ucode module's event socket joins), into the engine's
 * event queue: { type: "radar" | "csa", ifname, freq, width, t }. Only
 * NL80211_RADAR_DETECTED counts as radar (not CAC started / finished /
 * aborted, nor NOP finished). wake(ev) runs on radar. -> the listener, or
 * null (nl80211.error() says why).
 */
export function listen(queue, wake) {
	return nl80211.listener((ev) => {
		const m = ev?.msg;
		let e = null;

		if (!m?.dev) return;

		if (ev.cmd == CMD_RADAR_DETECT && m.radar_event === RADAR_DETECTED)
			e = { type: 'radar', ifname: m.dev, freq: m.wiphy_freq, width: ai.nl_width(m.channel_width), t: time() };
		else if (ev.cmd == CMD_CH_SWITCH_NOTIFY)
			e = { type: 'csa', ifname: m.dev, freq: m.wiphy_freq, width: ai.nl_width(m.channel_width), t: time() };

		if (!e) return;

		push(queue, e);

		if (length(queue) > QUEUE_MAX)
			splice(queue, 0, length(queue) - QUEUE_MAX);

		if (e.type == 'radar')
			wake?.(e);
	}, [ CMD_RADAR_DETECT, CMD_CH_SWITCH_NOTIFY ]);
}

/*
 * The env for cortex.chanai.engine. opts: { ubus (connection), run: dir,
 * persist: file, events: [] (queue the daemon fills), log: fn,
 * sysfs: /sys/class/ieee80211 }.
 */
export function create(opts) {
	const ubus = opts.ubus;
	const run = opts.run ?? RUN;
	const persist = opts.persist ?? PERSIST;
	const queue = opts.events ?? [];
	const sysfs = opts.sysfs;

	fs.mkdir(run);
	fs.mkdir(`${run}/req`);

	function call(obj, method, args) {
		ubus.error();

		const r = ubus.call(obj, method, args ?? {});
		const e = ubus.error();

		return { reply: r, error: e };
	}

	function iface(ifname) {
		const r = nl80211.request(NL.NL80211_CMD_GET_INTERFACE, 0, { dev: ifname });

		return type(r) == 'object' ? r : null;
	}

	return {
		now: () => time(),
		localtime: (t) => localtime(t),
		tz_offset: () => { const t = time(); return timegm(localtime(t)) - t; },
		seed: seed,
		/* notices go to syslog at notice level; stderr (logged by procd as errors) only without the log module */
		log: opts.log ?? ((m) => {
			if (syslog_mod) syslog_mod.syslog(syslog_mod.LOG_NOTICE, '%s', m);
			else warn(`cortex-chanai: ${m}\n`);
		}),

		config: function() {
			const c = cursor();
			const out = { settings: c.get_all(CONF, 'settings') ?? {}, radios: {} };

			c.foreach(CONF, 'radio', (s) => { out.radios[s['.name']] = s; });

			return out;
		},

		/* every wireless radio, up or not */
		radios: function() {
			const st = call('network.wireless', 'status').reply ?? {};
			const c = cursor();
			const out = [];

			for (let name, d in st) {
				const ifnames = [];
				let sta = false;

				for (let i in d.interfaces ?? []) {
					const ifn = i.ifname ?? i.config?.ifname;

					if (ifn && (i.config?.mode ?? 'ap') == 'ap') push(ifnames, ifn);
					/* a station (a WiFi uplink) sets the radio's channel */
					if (i.config?.mode == 'sta' && !i.config?.disabled) sta = true;
				}

				const up = !!d.up && !d.disabled && length(ifnames) > 0;
				const dev = c.get_all('wireless', name) ?? {};
				let phy = null;

				if (up) {
					const hs = call(`hostapd.${ifnames[0]}`, 'get_status').reply;

					phy = hs?.phy;
				}

				/* off: the phy is still there, found from the device path */
				phy ??= phy_by_config({ path: dev.path ?? d.config?.path, macaddr: dev.macaddr ?? d.config?.macaddr,
					phy: dev.phy ?? d.config?.phy }, sysfs);

				push(out, {
					name: name, up: up, band: d.config?.band ?? dev.band, ifnames: ifnames, phy: phy, sta: sta,
					uci_channel: c.get('wireless', name, 'channel') ?? d.config?.channel,
					htmode: c.get('wireless', name, 'htmode') ?? d.config?.htmode,
					country: c.get('wireless', name, 'country') ?? d.config?.country,
					plan: ai.plan_from_uci(dev)
				});
			}

			return out;
		},

		/* the wiphy needs no interface: a radio that is off is found by
		 * its phy name (radios() resolves it from the device path) */
		phy: function(r) {
			const it = r.up && length(r.ifnames ?? []) ? iface(r.ifnames[0]) : null;
			const by_idx = it?.wiphy != null;

			if (!by_idx && !r.phy) return null;

			let w = null;

			for (let p in nl80211.request(NL.NL80211_CMD_GET_WIPHY, NL.NLM_F_DUMP, { split_wiphy_dump: true }) ?? [])
				if (by_idx ? p?.wiphy == it.wiphy : p?.wiphy_name == r.phy) w = p;

			if (!w) return null;

			const freqs = [];

			for (let b in w.wiphy_bands ?? [])
				for (let f in b?.freqs ?? [])
					push(freqs, {
						freq: f.freq, disabled: !!f.disabled, no_ir: !!f.no_ir, radar: !!f.radar,
						no_ht40_minus: !!f.no_ht40_minus, no_ht40_plus: !!f.no_ht40_plus,
						no_80mhz: !!f.no_80mhz, no_160mhz: !!f.no_160mhz, dfs_state: f.dfs_state
					});

			let reg = nl80211.request(NL.NL80211_CMD_GET_REG, 0, { wiphy: w.wiphy });

			if (type(reg) != 'object' || reg.reg_alpha2 == null)
				reg = nl80211.request(NL.NL80211_CMD_GET_REG, 0, {});

			return {
				band: it?.wiphy_freq ? ai.band_of(it.wiphy_freq) : (r.band ?? ai.band_of(freqs[0]?.freq ?? 0)),
				wiphy: w.wiphy, name: w.wiphy_name,
				freqs: freqs, radar_widths: ai.radar_widths(w.interface_combinations),
				dfs_region: +(reg?.dfs_region ?? 0), country: reg?.reg_alpha2,
				/* mac80211 refuses a scan on a beaconing AP without it */
				ap_scan: w.feature_flags != null ? !!(+w.feature_flags & FEATURE_AP_SCAN) : null
			};
		},

		iface_state: function(r) {
			const it = iface(r.ifnames[0]);

			if (!it?.wiphy_freq) return null;

			const hs = call(`hostapd.${r.ifnames[0]}`, 'get_status').reply;
			const stations = {};

			for (let ifn in r.ifnames)
				for (let s in nl80211.request(NL.NL80211_CMD_GET_STATION, NL.NLM_F_DUMP, { dev: ifn }) ?? [])
					if (s?.mac)
						stations[`${ifn}/${s.mac}`] = { rx: +(s.sta_info?.rx_bytes64 ?? 0), tx: +(s.sta_info?.tx_bytes64 ?? 0) };

			return {
				status: hs?.status, freq: it.wiphy_freq, width: ai.nl_width(it.channel_width),
				center_freq1: it.center_freq1, beacon_int: hs?.beacon_interval ?? 100,
				stations: stations
			};
		},

		survey: function(r) {
			const out = [];

			for (let e in nl80211.request(NL.NL80211_CMD_GET_SURVEY, NL.NLM_F_DUMP, { dev: r.ifnames[0] }) ?? []) {
				const s = e?.survey_info;

				if (!s?.frequency) continue;

				push(out, {
					freq: s.frequency, in_use: !!s.in_use, time: s.time, busy: s.busy,
					tx: s.time_tx, rx: s.time_rx, bss_rx: s.time_bss_rx, noise: s.noise
				});
			}

			return out;
		},

		/* off-channel: the engine calls this only in a run */
		scan: function(r, freqs) {
			const dev = r.ifnames[0];
			const done = [ NL.NL80211_CMD_NEW_SCAN_RESULTS, NL.NL80211_CMD_SCAN_ABORTED ];

			while (nl80211.waitfor(done, 0))
				;
			nl80211.error();

			nl80211.request(NL.NL80211_CMD_TRIGGER_SCAN, 0, {
				dev: dev, scan_flags: SCAN_FLAG_AP, scan_ssids: [ '' ], scan_frequencies: freqs
			});

			const err = nl80211.error();

			/* EOPNOTSUPP ("Operation not supported"): mac80211 does not
			 * scan from this beaconing AP (no NL80211_FEATURE_AP_SCAN) */
			if (err) return { ok: false, error: `scan refused: ${err}`, unsupported: !!match(err, /not supported/i) };

			const c = clock(true);
			const end = c[0] + 15;
			let res = null;

			while (clock(true)[0] < end) {
				res = nl80211.waitfor(done, 1000);

				if (res && res.msg?.dev == dev) break;

				res = null;
			}

			if (!res) return { ok: false, error: 'scan timed out' };
			if (res.cmd == NL.NL80211_CMD_SCAN_ABORTED) return { ok: false, error: 'scan aborted' };

			const bss = [];

			for (let e in nl80211.request(NL.NL80211_CMD_GET_SCAN, NL.NLM_F_DUMP, { dev: dev }) ?? []) {
				const b = ai.parse_bss(e);

				if (b) push(bss, b);
			}

			return { ok: true, bss: bss };
		},

		calls: function() {
			if (!fs.access(ASTERISK_BIN, 'x'))
				return ai.parse_calls(null);

			const p = fs.popen(`${ASTERISK_BIN} -rx 'core show channels count' 2>&1`);
			const out = p ? p.read('all') : '';

			p?.close();

			return ai.parse_calls(out ?? '');
		},

		csa: function(r, args) {
			if (!args.phy) return { ok: false, error: 'no phy for this radio' };

			const res = call('hostapd', 'switch_channel', args);

			return res.error ? { ok: false, error: res.error } : { ok: true };
		},

		remember: function(r, ch) {
			const c = cursor();
			const cur = c.get('wireless', r.name, 'channel');

			if (cur == null || !match(cur, /^[0-9]+$/))
				return { ok: false, skipped: 'channel is auto' };
			if (+cur == +ch)
				return { ok: false, skipped: 'already set' };

			c.set('wireless', r.name, 'channel', '' + ch);

			return c.commit('wireless') ? { ok: true } : { ok: false, error: 'uci commit failed' };
		},

		persist_history: function(events) {
			fs.mkdir(replace(persist, /\/[^\/]*$/, ''));

			return write_atomic(persist, join('\n', map(events, (e) => sprintf('%J', e))) + '\n');
		},

		events: function() {
			const out = [ ...queue ];

			splice(queue, 0);

			return out;
		},

		/* queued requests, oldest first; one older than REQ_MAX_AGE (a
		 * leftover from before a daemon restart) is dropped, never run */
		requests: function() {
			const out = [];
			const now = time();

			for (let f in fs.lsdir(`${run}/req`) ?? []) {
				if (!match(f, /\.json$/)) continue;

				const p = `${run}/req/${f}`;
				const r = read_json(p);
				const t = +(r?.t ?? fs.stat(p)?.mtime ?? 0);

				fs.unlink(p);

				if (type(r) != 'object') continue;

				if (now - t > ai.REQ_MAX_AGE || t > now + 60) {
					warn(`cortex-chanai: dropped a stale ${r.cmd ?? '?'} request (${r.id ?? f})\n`);
					continue;
				}

				push(out, r);
			}

			return sort(out, (a, b) => (a.t ?? 0) - (b.t ?? 0));
		},

		write_status: (o) => {
			const ok = write_atomic(`${run}/status.json`, sprintf('%J', o));

			news('chanai');
			return ok;
		},
		write_history: (h) => write_atomic(`${run}/history.json`, sprintf('%J', h)),
		write_state: (s) => write_atomic(`${run}/state.json`, sprintf('%J', s))
	};
}
