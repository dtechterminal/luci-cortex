// cortex.wifipower: the transmit power of the radios, one home for its facts.
//
//   STEPS     High, Medium and Low as dB below the most that the radio may use
//             on its channel today. They are saved as the choice
//             (wireless.<radio>.txpower_choice), never as the number they give
//             today: the most changes with the country, the channel and the
//             calibration. A number in wireless.<radio>.txpower is one that a
//             person typed, and wins.
//   FAR_DB    a typed number this far below Auto gets a warning
//   UNCALIBRATED_DBM
//             a 5 GHz radio that may use no more than this on any channel has
//             no calibration: every country allows 14 dBm or more somewhere,
//             and mt76 gives 3 dBm for an empty one
//   status()  what the pages and the problem report show (cortex.wifi status)
//   keep()    one look of cortex-txpower: sets Medium and Low again where the
//             radio runs at another level
//
// These are the numbers that the driver asks for. The MT7663 (5 GHz of the Nokia
// G-2425G, H660GM-A and RH821) does not use them with today's mt76 and sends with its
// calibrated power: DTTOS-wrt-main notes/research/wifi.md, "How strong 5 GHz is".
//
// All of it from nl80211 and UCI. Only keep() sets anything, and only a level
// below what the driver would use by itself.
// Licensed to the public under the Apache License 2.0.
'use strict';

import * as nl80211 from 'nl80211';
import { cursor } from 'uci';
import { phy_by_config } from 'cortex.common';

export const STEPS = { high: 0, medium: 6, low: 12 };
export const FAR_DB = 6;
export const UNCALIBRATED_DBM = 5;

const NL = nl80211.const;
const TX_POWER_AUTOMATIC = 0, TX_POWER_FIXED = 2;	/* enum nl80211_tx_power_setting */

const on = (v) => v == '1' || v === true;
const band_of = (mhz) => mhz < 3000 ? '2g' : mhz < 5925 ? '5g' : '6g';
const chan_of = (mhz) => mhz == 2484 ? 14 : mhz < 3000 ? (mhz - 2407) / 5 : mhz < 5925 ? (mhz - 5000) / 5 : (mhz - 5950) / 5;

/* the choice of a wifi-device, or null: a typed number wins */
export function choice_of(cfg) {
	return (cfg?.txpower == null || cfg.txpower == '') && exists(STEPS, cfg?.txpower_choice ?? '') ? cfg.txpower_choice : null;
}

/* does this wifi-device need cortex-txpower? High is what the driver does itself */
export function kept(cfg) {
	return !on(cfg?.disabled) && STEPS[choice_of(cfg) ?? 'high'] > 0;
}

/* whole dBm of a choice where the radio may use `max` */
export function level(max, choice) {
	return max == null ? null : max - STEPS[choice] > 1 ? max - STEPS[choice] : 1;
}

/* the most a radio may use: on the channel `mhz`, or on any of `band` (usable:
   that an access point may take without radar detection) */
function most(freqs, band, mhz, usable) {
	let m = null;

	for (let f in freqs) {
		if (f.disabled || f.max_tx_power == null || band_of(f.freq) != band || (mhz && f.freq != mhz)) continue;
		if (usable && (f.radar || f.no_ir)) continue;

		const v = int(f.max_tx_power / 100);

		if (m == null || v > m) m = v;
	}

	return m;
}

/* every wifi-device with its phy, as it is now */
function look(sysfs) {
	const wiphys = {}, aps = {}, out = [];

	for (let w in nl80211.request(NL.NL80211_CMD_GET_WIPHY, NL.NLM_F_DUMP, { split_wiphy_dump: true }) ?? []) {
		const e = wiphys[w.wiphy] ??= { index: w.wiphy, name: null, freqs: [] };

		e.name = w.wiphy_name ?? e.name;
		for (let b in w.wiphy_bands ?? [])
			for (let f in b?.freqs ?? [])
				push(e.freqs, f);
	}

	for (let i in nl80211.request(NL.NL80211_CMD_GET_INTERFACE, NL.NLM_F_DUMP) ?? [])
		if (i.wiphy_freq && !aps[i.wiphy])
			aps[i.wiphy] = { mhz: i.wiphy_freq, now: i.wiphy_tx_power_level == null ? null : i.wiphy_tx_power_level / 100.0 };

	cursor().foreach('wireless', 'wifi-device', (cfg) => {
		const name = phy_by_config(cfg, sysfs);
		const phy = filter(values(wiphys), (w) => w.name == name)[0];
		const ap = phy ? aps[phy.index] : null;

		if (!phy || !length(phy.freqs)) {
			push(out, { cfg, phy: null });
			return;
		}

		const band = ap ? band_of(ap.mhz) : cfg.band ?? band_of(phy.freqs[0].freq);
		const set = filter(phy.freqs, (f) => band_of(f.freq) == band && chan_of(f.freq) == +cfg.channel)[0]?.freq;
		const mhz = ap?.mhz ?? set;

		push(out, {
			cfg, band, phy: phy.index, now: ap?.now, up: !!ap,
			channel: mhz ? chan_of(mhz) : null,
			max: most(phy.freqs, band, mhz, !mhz),
			top: most(phy.freqs, band, null, true),
			any: most(phy.freqs, band)
		});
	});

	return out;
}

/*
 * -> { far, radios: { <name>: { band, country, up, channel, max, top, now,
 *      choice, levels: { high, medium, low }, saved, uncalibrated } } }, in dBm.
 * max: the most on its channel now, or on any when it is off and on Auto: what
 * Auto gives. top: on its best channel. now: what the driver reports. saved:
 * the typed number.
 */
export function status(sysfs) {
	const radios = {};

	for (let r in look(sysfs)) {
		const typed = r.cfg.txpower;

		radios[r.cfg['.name']] = {
			band: r.band, country: r.cfg.country, up: !!r.up, channel: r.channel,
			max: r.max, top: r.top, now: r.now,
			choice: choice_of(r.cfg),
			levels: r.max == null ? null : { high: r.max, medium: level(r.max, 'medium'), low: level(r.max, 'low') },
			saved: typed == null || typed == '' ? null : +typed,
			uncalibrated: r.band == '5g' && r.any != null && r.any <= UNCALIBRATED_DBM
		};
	}

	return { far: FAR_DB, radios };
}

function set_level(phy, dbm) {
	nl80211.request(NL.NL80211_CMD_SET_WIPHY, 0, dbm == null ?
		{ wiphy: phy, wiphy_tx_power_setting: TX_POWER_AUTOMATIC } :
		{ wiphy: phy, wiphy_tx_power_setting: TX_POWER_FIXED, wiphy_tx_power_level: dbm * 100 });

	const e = nl80211.error();

	if (e) warn(`WiFi power of phy ${phy}: ${e}\n`);

	return !e;
}

/*
 * done: { <radio>: dBm that was set }, kept by the caller between two looks.
 * A radio that started again runs at its full level; a new country or channel
 * changes the most.
 */
export function keep(done, sysfs) {
	for (let r in look(sysfs)) {
		const name = r.cfg['.name'];

		if (!kept(r.cfg) || !r.up || r.max == null) continue;

		const want = level(r.max, choice_of(r.cfg));

		if (done[name] == want && (r.now == null || r.now <= want)) continue;

		if (set_level(r.phy, want)) {
			if (done[name] != want)
				warn(`${name}: ${want} dBm (${r.cfg.txpower_choice}, of ${r.max} on channel ${r.channel})\n`);
			done[name] = want;
		}
	}
}

/* the end of cortex-txpower: a radio whose choice is gone goes back to the
   driver's own level. One with a typed number already has that from netifd. */
export function release(done, sysfs) {
	for (let r in look(sysfs))
		if (exists(done, r.cfg['.name']) && r.phy != null && !kept(r.cfg) && (r.cfg.txpower == null || r.cfg.txpower == ''))
			set_level(r.phy, null);
}
