// rpcd ucode plugin: object "cortex.hw", read-only status for the Cortex
// settings pages (Internet › Fibre and Flow Offloading, Phone).
//
//   gpon        -> { ri: { partition, readable, checksum, vendor_id, model,
//                          part_number, hardware, ics, variant, serial_masked },
//                    pon: { supported } }
//     supported: the fibre netdev (pon0) exists, i.e. the ONU driver runs
//   gpon_serial -> { serial }      the GPON serial number, on request only
//   fxs         -> { installed, enabled, boot, mode, dt: {...}, reset_gpios,
//                    firmware: [names], firmware_missing: [required names
//                    not in the DXS firmware directory; release images ship
//                    none], modules: { name: loaded } (load order), devices,
//                    bound: { csi, slic, pcm, dxs },
//                    last: { mode, result, time, rom, fw, line } | null,
//                    asterisk }
//     the FXS facts (firmware directory and list, modules, state file,
//     line devices) come from g2425g-fxs's fxs.env on the router;
//     bound: which FXS drivers have bound their DT node (the SLIC bridge
//            binds only when its bring-up stage passed);
//     last:  the last manual "/etc/init.d/g2425g-fxs load|start": stage,
//            result (passed | failed | insmod-failed), unix time, DXS ROM
//            and running firmware versions ("HW 0x.. FW 0x..") and the
//            last bridge log line. null when nothing was loaded since boot.
//   offload     -> { software, hardware, hardware_driver,
//                    flows: { total, software, hardware } }
//     software: the kernel has the nftables flowtable (kmod-nft-offload);
//     hardware: the frame engine's PPE is up (econet_eth loaded with
//               en75_ppe=1), so a flowtable with "flags offload" can bind
//               flows in hardware; hardware_driver: the driver has a PPE at
//               all (the en75_ppe parameter exists);
//     flows:    conntrack entries now, and how many are [OFFLOAD] (software
//               flowtable) or [HW_OFFLOAD] (PPE).
//
//   radios      -> { phys: { phy0: [ { mhz, tx, rx } ] } }
//     what the WiFi drivers say (nl80211, what "iw phy" prints): for each
//     band of a phy the frequency of its first channel and the streams it
//     sends and receives with, by the newest standard of the band and no more
//     than the antennas in use. A band whose driver names none is left out.
//
// Everything else here only reads files: /proc/mtd, the first 256 bytes of the
// "ri" flash partition, /proc/device-tree, /proc/modules, /lib/firmware,
// /sys/bus/*/drivers, /sys/module, /proc/net/nf_conntrack, /var/run and UCI. Nothing touches GPIOs, I2C, registers or /dev/mem. The ri record also
// holds the PLOAM password and other per-unit secrets; only the fields named
// below leave this file, and the optics calibration ("bosa") is never read.
// Field layout: gpon/tools/ri_parse.py and notes/research/gpon.md §4.
'use strict';

import { readfile, open, lsdir, access, stat } from 'fs';
import { cursor } from 'uci';

const RI = {
	vendor_id: [ 0x02, 4 ],		// MfrID: GPON vendor ID, serial bytes 0..3
	hardware: [ 0x08, 12 ],		// HardwareVersion
	ics: [ 0x14, 2 ],
	model: [ 0x30, 8 ],		// Mnemonic, continued in Mnemonic2
	part_number: [ 0x64, 12 ],
	variant: [ 0x6e, 2 ]
};
const RI_MODEL2 = [ 0x4a, 4 ];		// Mnemonic2
const RI_VSSN = [ 0x58, 4 ];		// G984Serial: serial bytes 4..7

const DT = '/proc/device-tree';
/* The FXS stack's facts, from the firmware (g2425g-fxs installs fxs.env and
 * the blob list it names). FXS_OLD: the same facts for firmware from before
 * fxs.env, the one copy this feed keeps (it ships separately). */
const FXS_ENV = '/usr/share/g2425g-fxs/fxs.env';
const FXS_OLD = {
	FW_DIR: '/lib/firmware/airoha-voice',
	FW_LIST: '/usr/share/g2425g-fxs/firmware.list',
	FW_NAMES: 'DXS_FW.bin DXS_BBD_IBB12.bin',
	MODULES: 'en75xx-lec en75xx-pcm en75xx-voice en75xx-isi-spi drv_tapi_dxs en75xx-slic-dxs',
	STATE_FILE: '/var/run/g2425g-fxs.state',
	STATE_KEYS: 'mode result time rom fw last',
	LINE_DEV: '/dev/en75xx-fxs'
};
/* g2425g-gpon's shell include: GPON_NETDEV (pon0 on firmware without it) */
const GPON_SH = '/lib/g2425g/gpon.sh';
/* the Asterisk binary g2425g-voice installs (voice.uc ASTERISK_BIN; an
 * rpcd plugin cannot require() that ES module, and the phone service
 * need not be installed) */
const ASTERISK_BIN = '/usr/sbin/asterisk';
const FXS_DT = { pcm: 'pcm@1fbd0000', csi: 'spi@1fbd1000', dxs: 'dxs-fxs' };
/* driver directory and the device name prefix it binds, per stage */
const FXS_BIND = {
	pcm: [ '/sys/bus/platform/drivers/en75xx-pcm', '1fbd0000.pcm' ],
	csi: [ '/sys/bus/platform/drivers/en75xx-isi-spi', '1fbd1000.spi' ],
	slic: [ '/sys/bus/spi/drivers/duslicxs', 'spi' ],
	dxs: [ '/sys/bus/platform/drivers/en75xx-dxs-fxs', 'dxs-fxs' ]
};
const PPE_PARAM = '/sys/module/econet_eth/parameters/en75_ppe';
const CT_MAX_LINES = 65536;	/* nf_conntrack_max on a 256 MB box is 16384 */

/* a shell NAME=value file -> { NAME: value } (double quotes dropped) */
function env_file(path) {
	const o = {};

	for (let l in split(readfile(path) ?? '', '\n')) {
		const m = match(l, /^([A-Z][A-Z0-9_]*)=(.*)$/);

		if (m)
			o[m[1]] = replace(m[2], /^"(.*)"$/, '$1');
	}

	return o;
}

function words(s) {
	return filter(split(trim(s ?? ''), /[ \t\r\n]+/), (n) => n != '');
}

function mtd_dev(name) {
	for (let l in split(readfile('/proc/mtd') ?? '', '\n')) {
		const m = match(l, /^(mtd[0-9]+): [0-9a-f]+ [0-9a-f]+ "([^"]*)"/);

		if (m && m[2] == name)
			return m[1];
	}

	return null;
}

/* printable ASCII up to the first NUL/0xff */
function ascii(buf, f) {
	let s = '';

	for (let i = f[0]; i < f[0] + f[1]; i++) {
		const c = ord(buf, i);

		if (c == 0 || c == 0xff) break;
		if (c >= 0x20 && c < 0x7f) s += chr(c);
	}

	return trim(s) || null;
}

function hex(buf, f) {
	let s = '';

	for (let i = f[0]; i < f[0] + f[1]; i++)
		s += sprintf('%02X', ord(buf, i));

	return s;
}

function blank(buf, f) {
	for (let i = f[0]; i < f[0] + f[1]; i++)
		if (ord(buf, i) != 0 && ord(buf, i) != 0xff)
			return false;

	return true;
}

/* Checksum@0x7c = -(sum of bytes 0x00..0x7b) & 0xffff, little endian */
function checksum_ok(buf) {
	let sum = 0;

	for (let i = 0; i < 0x7c; i++)
		sum += ord(buf, i);

	return ((0x10000 - (sum & 0xffff)) & 0xffff) == (ord(buf, 0x7c) | (ord(buf, 0x7d) << 8));
}

function read_ri() {
	const dev = mtd_dev('ri');

	if (!dev)
		return { dev: null };

	const fh = open(`/dev/${dev}`, 'r');
	const buf = fh ? fh.read(0x100) : null;

	fh?.close();

	return { dev, buf: (buf && length(buf) == 0x100) ? buf : null };
}

function dt_status(path) {
	if (!access(`${DT}/${path}`))
		return 'absent';

	const s = readfile(`${DT}/${path}/status`);

	/* a device-tree string ends in NUL; newer ucode refuses /\0/ */
	return s == null ? 'okay' : rtrim(s, '\x00');
}

/* the most streams of a band, dir: 'tx' or 'rx'; 0: the driver names none.
 * HE (WiFi 6, which WiFi 7 has too), else VHT (WiFi 5), else HT (WiFi 4) */
function streams(b, dir) {
	let n = 0;
	const most = (set) => { for (let x in set ?? []) n = max(n, x?.streams ?? 0); };

	for (let t in b.iftype_data ?? [])
		for (let bw in t?.he_cap_mcs_set ?? [])
			most(bw?.[`${dir}_mcs_set`]);
	if (!n)
		most(b.vht_mcs_set?.[`${dir}_mcs_set`]);

	const ht = b.ht_mcs_set;

	if (!n && ht) {
		/* 802.11n numbers its rates on: 8 for each stream, up to 31 */
		for (let i in ht.rx_mcs_indexes ?? [])
			if (i < 32) n = max(n, int(i / 8) + 1);
		if (dir == 'tx' && ht.tx_mcs_set_defined && !ht.tx_rx_mcs_set_equal)
			n = ht.tx_max_spatial_streams ?? n;
	}

	return n;
}

/* no more streams than antennas in use (a mask); no mask: not limited */
function within(n, mask) {
	let c = 0;

	for (let m = +(mask ?? 0); m > 0; m >>= 1)
		c += m & 1;

	return c ? min(n, c) : n;
}

const methods = {
	gpon: {
		call: function() {
			const r = read_ri();
			const ri = { partition: r.dev, readable: !!r.buf };

			if (r.buf) {
				ri.checksum = checksum_ok(r.buf);

				for (let k, f in RI)
					ri[k] = ascii(r.buf, f);

				if (ri.model)
					ri.model += ascii(r.buf, RI_MODEL2) ?? '';

				ri.serial_masked = blank(r.buf, RI_VSSN) ? null : `${ri.vendor_id ?? '????'}••••••••`;
			}

			/* no GPON driver in this firmware: no PON netdev */
			const pon = { supported: access(`/sys/class/net/${env_file(GPON_SH).GPON_NETDEV ?? 'pon0'}`) ? true : false };

			return { ri, pon };
		}
	},

	gpon_serial: {
		call: function() {
			const r = read_ri();

			if (!r.buf || blank(r.buf, RI_VSSN))
				return { serial: null };

			return { serial: `${ascii(r.buf, RI.vendor_id) ?? ''}${hex(r.buf, RI_VSSN)}` };
		}
	},

	fxs: {
		call: function() {
			const installed = !!(access('/etc/init.d/g2425g-fxs') && access('/etc/config/g2425g-fxs'));
			const env = env_file(FXS_ENV);
			const fx = length(env) ? env : FXS_OLD;
			const out = { installed, enabled: false, boot: false, mode: null, dt: {}, reset_gpios: false, firmware: [], firmware_missing: [], modules: {}, devices: [], bound: {}, last: null };

			if (installed) {
				const c = cursor();

				c.load('g2425g-fxs');
				out.enabled = c.get('g2425g-fxs', 'main', 'enabled') == '1';
				out.mode = c.get('g2425g-fxs', 'main', 'mode') ?? 'identify';
				out.boot = length(filter(lsdir('/etc/rc.d') ?? [], (n) => match(n, /^S[0-9]+g2425g-fxs$/))) > 0;
			}

			for (let k, p in FXS_DT)
				out.dt[k] = dt_status(p);

			out.reset_gpios = access(`${DT}/${FXS_DT.csi}/slic@0/reset-gpios`) ? true : false;
			out.firmware = sort(filter(lsdir(fx.FW_DIR) ?? [], (n) => !match(n, /^\./)));
			/* the owner extracts these from the stock image (README, Phone
			 * port); an empty file counts as missing, as in cortex.voice */
			const fw_list = words(readfile(fx.FW_LIST));
			out.firmware_missing = filter(length(fw_list) ? fw_list : words(FXS_OLD.FW_NAMES),
				(n) => !((stat(`${fx.FW_DIR}/${n}`)?.size ?? 0) > 0));

			const loaded = {};

			for (let l in split(readfile('/proc/modules') ?? '', '\n')) {
				const m = match(l, /^([^ ]+) /);
				if (m) loaded[m[1]] = true;
			}

			for (let n in words(fx.MODULES))
				out.modules[n] = !!loaded[replace(n, /-/g, '_')];

			for (let k, b in FXS_BIND)
				out.bound[k] = length(filter(lsdir(b[0]) ?? [], (n) => index(n, b[1]) == 0)) > 0;

			/* the last load (g2425g-fxs: STATE_KEYS as KEY=value lines);
			 * "last" (the bridge's last log line) is sent as "line" */
			const st = readfile(fx.STATE_FILE);
			const keys = words(fx.STATE_KEYS);

			if (st) {
				out.last = {};

				for (let l in split(st, '\n')) {
					const m = match(l, /^([a-z_]+)=(.*)$/);

					if (m && m[1] in keys)
						out.last[m[1] == 'last' ? 'line' : m[1]] = (m[1] == 'time') ? +m[2] : (m[2] || null);
				}
			}

			out.asterisk = !!access(ASTERISK_BIN);

			/* the line devices: LINE_DEV<n> */
			const dev = fx.LINE_DEV ?? FXS_OLD.LINE_DEV;
			const pre = substr(dev, rindex(dev, '/') + 1);

			out.devices = sort(filter(lsdir(substr(dev, 0, rindex(dev, '/'))) ?? [], (n) => index(n, pre) == 0));

			return out;
		}
	},

	radios: {
		call: function() {
			const phys = {};
			let nl;

			try { nl = require('nl80211'); }
			catch (e) { return { phys }; }

			/* a split dump: the module joins the parts of a phy */
			for (let w in nl.request(nl.const.NL80211_CMD_GET_WIPHY, nl.const.NLM_F_DUMP, { split_wiphy_dump: true }) || []) {
				if (!w?.wiphy_name) continue;

				for (let b in w.wiphy_bands ?? []) {
					/* a band the chip has not got */
					if (!b) continue;

					const mhz = b.freqs?.[0]?.freq, rx = streams(b, 'rx'), tx = streams(b, 'tx');

					if (mhz && rx && tx)
						push(phys[w.wiphy_name] ??= [], { mhz, tx: within(tx, w.wiphy_antenna_tx), rx: within(rx, w.wiphy_antenna_rx) });
				}
			}

			return { phys };
		}
	},

	offload: {
		call: function() {
			const ppe = trim(readfile(PPE_PARAM) ?? '');
			const out = {
				software: !!(access('/sys/module/nf_flow_table') || access('/sys/module/nft_flow_offload')),
				hardware: ppe == 'Y' || ppe == '1',
				hardware_driver: ppe != '',
				flows: { total: +trim(readfile('/proc/sys/net/netfilter/nf_conntrack_count') ?? '0') || 0, software: 0, hardware: 0 }
			};
			const ct = open('/proc/net/nf_conntrack', 'r');

			if (ct) {
				let n = 0, l;

				while (n++ < CT_MAX_LINES && length(l = ct.read('line'))) {
					if (index(l, '[HW_OFFLOAD]') >= 0)
						out.flows.hardware++;
					else if (index(l, '[OFFLOAD]') >= 0)
						out.flows.software++;
				}

				ct.close();
			}

			return out;
		}
	}
};

// nothing here has to outlive a call: rpcd may free this plugin while idle
global.rpcd_idle_unload = true;

return { 'cortex.hw': methods };
