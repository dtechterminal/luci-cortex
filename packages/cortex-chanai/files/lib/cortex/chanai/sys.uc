// cortex.chanai.sys: the engine's view of the router.
//
// Everything is read in-process: nl80211 (survey, stations, wiphy, regdb,
// scan) and ubus (network.wireless, hostapd). The only fork is the
// asterisk call count, and only when a run or a move is about to start,
// never per sample. The only things it changes:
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
import * as ai from 'cortex.chanai';

export const RUN = '/var/run/cortex-chanai';
export const PERSIST = '/etc/cortex/chanai-history.jsonl';
export const CONF = 'cortex-chanai';

const NL = nl80211.const;
const SCAN_FLAG_AP = 1 << 2;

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

export function seed() {
	for (let d in [ 'eth0', 'br-lan', 'lan1' ]) {
		const m = trim(fs.readfile(`/sys/class/net/${d}/address`) ?? '');

		if (m != '' && m != '00:00:00:00:00:00') return m;
	}

	return null;
}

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
 * The env for cortex.chanai.engine. opts: { ubus (connection), run: dir,
 * persist: file, events: [] (queue the daemon fills), log: fn }.
 */
export function create(opts) {
	const ubus = opts.ubus;
	const run = opts.run ?? RUN;
	const persist = opts.persist ?? PERSIST;
	const queue = opts.events ?? [];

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
		seed: seed,
		log: opts.log ?? ((m) => warn(`cortex-chanai: ${m}\n`)),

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

				for (let i in d.interfaces ?? []) {
					const ifn = i.ifname ?? i.config?.ifname;

					if (ifn && (i.config?.mode ?? 'ap') == 'ap') push(ifnames, ifn);
				}

				const up = !!d.up && !d.disabled && length(ifnames) > 0;
				let phy = null;

				if (up) {
					const hs = call(`hostapd.${ifnames[0]}`, 'get_status').reply;

					phy = hs?.phy;
				}

				push(out, {
					name: name, up: up, band: d.config?.band, ifnames: ifnames, phy: phy,
					uci_channel: c.get('wireless', name, 'channel') ?? d.config?.channel,
					htmode: c.get('wireless', name, 'htmode') ?? d.config?.htmode,
					plan: ai.plan_from_uci(c.get_all('wireless', name))
				});
			}

			return out;
		},

		phy: function(r) {
			const it = iface(r.ifnames[0]);

			if (!it?.wiphy && it?.wiphy !== 0) return null;

			let w = null;

			for (let p in nl80211.request(NL.NL80211_CMD_GET_WIPHY, NL.NLM_F_DUMP, { split_wiphy_dump: true }) ?? [])
				if (p?.wiphy == it.wiphy) w = p;

			if (!w) return null;

			const freqs = [];

			for (let b in w.wiphy_bands ?? [])
				for (let f in b?.freqs ?? [])
					push(freqs, {
						freq: f.freq, disabled: !!f.disabled, no_ir: !!f.no_ir, radar: !!f.radar,
						no_ht40_minus: !!f.no_ht40_minus, no_ht40_plus: !!f.no_ht40_plus,
						no_80mhz: !!f.no_80mhz, no_160mhz: !!f.no_160mhz, dfs_state: f.dfs_state
					});

			let reg = nl80211.request(NL.NL80211_CMD_GET_REG, 0, { wiphy: it.wiphy });

			if (type(reg) != 'object' || reg.reg_alpha2 == null)
				reg = nl80211.request(NL.NL80211_CMD_GET_REG, 0, {});

			return {
				band: ai.band_of(it.wiphy_freq ?? freqs[0]?.freq ?? 0), wiphy: it.wiphy, name: w.wiphy_name,
				freqs: freqs, radar_widths: ai.radar_widths(w.interface_combinations),
				dfs_region: +(reg?.dfs_region ?? 0), country: reg?.reg_alpha2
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

			if (err) return { ok: false, error: `scan refused: ${err}` };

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
			if (!fs.access('/usr/sbin/asterisk', 'x'))
				return ai.parse_calls(null);

			const p = fs.popen(`/usr/sbin/asterisk -rx 'core show channels count' 2>&1`);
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

		requests: function() {
			const out = [];

			for (let f in fs.lsdir(`${run}/req`) ?? []) {
				if (!match(f, /\.json$/)) continue;

				const p = `${run}/req/${f}`;
				const r = read_json(p);

				fs.unlink(p);

				if (type(r) == 'object') push(out, r);
			}

			return sort(out, (a, b) => (a.t ?? 0) - (b.t ?? 0));
		},

		write_status: (o) => write_atomic(`${run}/status.json`, sprintf('%J', o)),
		write_history: (h) => write_atomic(`${run}/history.json`, sprintf('%J', h)),
		write_state: (s) => write_atomic(`${run}/state.json`, sprintf('%J', s))
	};
}
