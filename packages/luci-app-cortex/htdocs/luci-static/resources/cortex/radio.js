'use strict';
'require baseclass';
'require uci';
'require rpc';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.chanai as chanai';
'require cortex.e as E';

/*
 * The per-radio rows of a device's Settings tab (Devices › router ›
 * Settings › Radios), as UniFi lays them out per band: Channel Width
 * chips, Channel, Transmit Power (Auto / High / Medium / Low / Custom /
 * Disabled) and Minimum RSSI. The same limits as the WiFi radio editor:
 * widths from iwinfo, 160 MHz and DFS channels only when Channel AI's phy
 * readout says the radio can use them (cortex/chanai.js), so no choice
 * here can break the radio rules. Licensed to the public under the
 * Apache License 2.0.
 */

/* "VHT80" -> "80" */
const widthOf = (htmode) => (/(\d+)$/.exec(htmode || '') || [])[1];
const on = (v) => v == '1' || v === true;

/* hostapd rejects association below this (rssi_reject_assoc_rssi); the
   UniFi default when the box is ticked */
const RSSI_DEF = -80;

/* what each radio may send and what it does, in dBm. The router works it out
   (cortex.wifipower): High is the most the radio may use on its channel, Medium
   and Low a step below that. -> { far, radios: { <name>: { max, top, now,
   choice, levels, saved, uncalibrated, ... } } } */
const callPower = rpc.declare({ object: 'cortex.wifi', method: 'status', expect: { '': {} } });
const CHOICES = [ [ 'high', _('High') ], [ 'medium', _('Medium') ], [ 'low', _('Low') ] ];

/* the htmode family a radio is configured in: VHT when iwinfo lists it, else HT */
function famOf(modes) {
	return [ 'VHT', 'HT' ].filter((p) => modes.some((m) => new RegExp(`^${p}\\d+$`).test(m)))[0] || 'HT';
}

/*
 * The widths a radio can be set to, as htmode suffixes in order: iwinfo's
 * htmodes of the radio's family, 160 only when w160 (the phy check passed),
 * and the configured width (htmode) always, so saving never changes it
 * silently. -> [ '20', '40', '80' ]
 */
function widths(modes, htmode, w160) {
	const fam = famOf(modes);
	const cur = widthOf(htmode);
	const out = modes.filter((m) => new RegExp(`^${fam}\\d+$`).test(m)).map((m) => m.slice(fam.length))
		.filter((w) => +w <= 80 || (w == '160' && w160) || w == cur);

	if (cur && out.indexOf(cur) < 0) out.push(cur);

	return out.sort((a, b) => a - b);
}

/* what a radio's power is set to: 'off', 'auto', 'high', 'medium', 'low', or
   'custom' for a number. A number that an older version saved for High, Medium
   or Low cannot be told from one that a person typed, so it shows as a number. */
function presetOf(d) {
	if (on(d.disabled)) return 'off';
	if (d.txpower != null && d.txpower !== '') return 'custom';

	return CHOICES.some(([ k ]) => k == d.txpower_choice) ? d.txpower_choice : 'auto';
}

/* the two options of a choice, or of a number in dBm */
function powerOf(v) {
	const dbm = /^\d+$/.test(v || '');

	return { txpower: dbm ? String(v) : null, txpower_choice: !dbm && CHOICES.some(([ k ]) => k == v) ? v : null };
}

/* "High (27 dBm)" */
const withDbm = (label, dbm) => dbm == null ? label : _('%s (%d dBm)').format(label, dbm);

/* is this number far below what Auto gives? */
const isFar = (power, p, dbm) => p?.max != null && +dbm > 0 && +dbm <= p.max - power.far;

/* what is wrong with a radio's power, in plain words, or null */
function trouble(d, power) {
	const p = power?.radios?.[d['.name']];
	const band = data.BAND[d.band] || d['.name'];

	if (!p || on(d.disabled)) return null;
	if (p.uncalibrated)
		return _('%s WiFi is very weak: it can use only %d dBm, because this router\'s own WiFi calibration was not found. The power setting cannot change that. Please send a problem report.').format(band, p.max ?? p.top ?? 3);
	if (isFar(power, p, d.txpower))
		return _('%s WiFi is set to %d dBm. Auto would give %d dBm, which reaches further.').format(band, d.txpower, p.max);
	if (p.max != null && p.top != null && p.max <= p.top - power.far)
		return _('%s WiFi may use at most %d dBm on channel %d in this country. Other channels allow up to %d dBm.').format(band, p.max, p.channel, p.top);

	return null;
}

return baseclass.extend({
	BAND: data.BAND,
	widthOf: widthOf,
	famOf: famOf,
	widths: widths,
	presetOf: presetOf,
	powerOf: powerOf,
	trouble: trouble,

	/* -> Promise of the power of every radio; {} when the router did not say */
	power: () => L.resolveDefault(callPower(), {}).then((r) => r || {}),

	/* the choices of a radio's power: [ value, label ], Auto as '' */
	powerChoices(power, name) {
		const p = power?.radios?.[name];

		return [ [ '', withDbm(_('Auto'), p?.max) ] ].concat(CHOICES.map(([ k, t ]) => [ k, withDbm(t, p?.levels?.[k]) ]));
	},

	/* what Auto gives, beside a number: rows of form f while number(v) is one */
	beside(f, power, name, number, cls) {
		const p = power?.radios?.[name];

		if (p?.max == null) return;
		f.text('', _('Auto gives %d dBm here.').format(p.max), { cls, show: (v) => +number(v) > 0 && !isFar(power, p, number(v)) });
		f.text('', E('span', { 'class': 'u-warn' }, [ _('Auto gives %d dBm here. This number is far below that, so WiFi does not reach as far.').format(p.max) ]),
			{ cls, show: (v) => isFar(power, p, number(v)) });
	},

	/* every wifi-device with its band (wireless must be loaded) */
	devices(rinfo) {
		return uci.sections('wireless', 'wifi-device').map((d) => Object.assign({}, d, { band: data.bandOf(d, rinfo) }));
	},

	/* -> Promise of { name: { freqs, powers, power } } for every radio */
	load(devs) {
		return Promise.all([ this.power() ].concat(devs.map((d) => Promise.all([ set.freqs(d['.name']), set.powers(d['.name']) ]))))
			.then(([ power, ...r ]) => devs.reduce((o, d, i) => (o[d['.name']] = { freqs: r[i][0] || [], powers: r[i][1] || [], power }, o), {}));
	},

	/*
	 * Adds one radio's rows to form f under a band heading; keys are
	 * prefixed with the radio name. -> a save(values) function that stages
	 * the changes (set.put leaves unchanged options alone).
	 * ctx: { rinfo (getWirelessDevices), ai (chanai.status()), lists ({ freqs, powers, power }) }
	 */
	rows(f, d, ctx) {
		const name = d['.name'];
		const k = (x) => `${name}.${x}`;
		const iw = ctx.rinfo?.[name]?.iwinfo || {};
		const modes = iw.htmodes || [ 'HT20' ];
		const fam = famOf(modes);
		const ai = chanai.radio(ctx.ai, name);
		const caps = chanai.caps(ai, iw, d.band, !!ctx.ai);
		const dfsOk = (w) => chanai.dfsOk(ai, w);
		const fl = (ctx.lists?.freqs || []).filter((c) => c.channel && !c.restricted);
		const powers = (ctx.lists?.powers || []).filter((p) => p.dbm != null);
		const curW = widthOf(d.htmode);
		const isDfs = (c) => d.band == '5g' && chanai.isDfs(ai, c.channel, c.mhz);

		/* widths: the radio's own family, 160 only when the phy check allows it */
		const ws = widths(modes, d.htmode, caps?.w160.available);

		/* channels: DFS ones only with usable radar detection, and where 160 MHz
		   is offered only at that width; the saved one stays */
		const chans = [ [ 'auto', _('Auto') ] ].concat(fl.filter((c) => dfsOk(160) || dfsOk(curW) || !isDfs(c)).map((c) => [ String(c.channel), String(c.channel) ]));
		if (d.channel && d.channel != 'auto' && !chans.some((c) => c[0] == String(d.channel)))
			chans.push([ String(d.channel), String(d.channel) ]);

		const preset = presetOf(d);
		const power = ctx.lists?.power;
		const own = power?.radios?.[name];
		const wrong = trouble(d, power);
		const fits = (v, all) => {
			const w = all[k('width')] ?? curW, c = fl.find((x) => String(x.channel) == v);

			if (all[k('tx')] == 'off' || !c || (v == String(d.channel) && w == curW)) return null;
			if (isDfs(c) && !dfsOk(w)) return _('Channel %s is a DFS channel, which is used only at 160 MHz. Pick 160 MHz, or another channel.').format(v);
			return w == '160' && (c.flags || []).indexOf('no_160mhz') >= 0 ? _('Channel %s has no 160 MHz block. Pick another channel, or 80 MHz.').format(v) : null;
		};
		const rssi = d.rssi_reject_assoc_rssi;

		f.head(data.BAND[d.band] || name, { cls: 'u-rad-band' });
		if (ws.length > 1)
			f.chips(k('width'), _('Channel Width'), curW || ws[0], ws.map((w) => [ w, w ]), { cls: 'u-rad-w', show: (v) => v[k('tx')] != 'off' });
		f.select(k('channel'), _('Channel'), d.channel || 'auto', chans, { cls: ws.length > 1 ? 'u-rad-ch' : null, show: (v) => v[k('tx')] != 'off', validate: fits });
		if (caps?.w160.available)
			f.text('', set.info(chanai.NOTE_160), { show: (v) => v[k('tx')] != 'off' && v[k('width')] == '160' });
		f.chips(k('tx'), _('Transmit Power'), preset, [
			[ 'auto', _('Auto') ], ...CHOICES, [ 'custom', _('Custom') ], [ 'off', _('Disabled') ]
		], {
			cls: 'u-rad-tx',
			help: [ _('Auto and High use the most the radio may use on its channel. Medium and Low stay below that, also when the channel or the country changes.'),
				own?.levels ? _('Now: High %d, Medium %d, Low %d dBm.').format(own.levels.high, own.levels.medium, own.levels.low) : null ].filter(Boolean).join(' '), helpPopover: true
		});
		f.input(k('dbm'), '', preset == 'custom' ? (d.txpower || '') : String(own?.max ?? ''), {
			type: 'number', cls: 'u-rad-dbm', placeholder: 'dBm',
			show: (v) => v[k('tx')] == 'custom',
			validate: (v, all) => {
				if (all[k('tx')] != 'custom') return null;
				if (!/^\d+$/.test(v)) return _('Enter the power in dBm.');
				const max = Math.max(own?.top ?? 0, ...powers.map((p) => +p.dbm)) || 30;
				return +v >= 1 && +v <= max ? null : _('Enter 1-%d dBm.').format(max);
			}
		});
		this.beside(f, power, name, (v) => v[k('tx')] == 'custom' ? v[k('dbm')] : null);
		/* the number's own warning is the row above */
		if (wrong && preset != 'custom')
			f.text('', E('span', { 'class': 'u-warn' }, [ wrong ]), { show: (v) => v[k('tx')] != 'off' });
		f.check(k('rssi'), '', rssi != null && rssi !== '', E('span', { 'data-tip': _('Devices with a weaker signal than this are refused, so they join a closer access point instead.') }, [ _('Minimum RSSI') ]), {
			show: (v) => v[k('tx')] != 'off'
		});
		f.input(k('rssiv'), '', rssi || String(RSSI_DEF), {
			type: 'number', cls: 'u-rad-dbm', placeholder: 'dBm',
			show: (v) => v[k('tx')] != 'off' && v[k('rssi')],
			validate: (v, all) => !all[k('rssi')] || all[k('tx')] == 'off' || (/^-\d+$/.test(v) && +v >= -94 && +v <= -40) ? null : _('Enter -94 to -40 dBm.')
		});

		return (v) => {
			const put = (o, val) => set.put('wireless', name, o, val);
			const tx = v[k('tx')];

			put('disabled', tx == 'off' ? '1' : (d.disabled == '0' ? '0' : null));
			if (tx == 'off')
				return;

			if (v[k('width')] != null)
				put('htmode', v[k('width')] == curW ? d.htmode : `${fam}${v[k('width')]}`);
			put('channel', v[k('channel')]);
			const p = powerOf(tx == 'custom' ? v[k('dbm')] : tx);
			put('txpower', p.txpower);
			put('txpower_choice', p.txpower_choice);
			put('rssi_reject_assoc_rssi', v[k('rssi')] ? v[k('rssiv')] : null);
		};
	}
});
