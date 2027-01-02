'use strict';
'require baseclass';
'require cortex.dom as dom';
'require rpc';
'require cortex.data as data';
'require cortex.chart as chart';
'require cortex.e as E';

/*
 * How well a WiFi client was connected in the last 24 hours: the collector
 * (cortex.clientid.air) notes its signal, how often the router had to send
 * again and which radio it was on. Loaded when a page shows it.
 *   const a = air.of(mac, () => snapshot)
 *   a.strip (good and bad times), a.card (signal and retries), a.radios (how
 *   long on which one), a.at(ms) (the signal then, in dBm, or null), a.onload
 * Licensed to the public under the Apache License 2.0.
 */

const call = rpc.declare({ object: 'cortex.clientid', method: 'air', params: [ 'mac' ] });

/* a signal on a scale of 0 to 100, as the chart draws it: -100 dBm and less is 0, -50 and more 100 */
const share = (dbm) => Math.max(0, Math.min(100, 2 * (dbm + 100)));
const COLORS = [ 'var(--u-blue)', 'var(--u-down)', 'var(--u-up)', 'var(--u-orange)' ];

/* neighbours of one kind as one piece: [ [ kind, from, to ] ], in slots; null kinds are left out */
function pieces(list, kind) {
	const out = [];

	list.forEach((v, i) => {
		const k = kind(v), last = out[out.length - 1];

		if (k == null) return;
		if (last && last[0] == k && last[2] == i) last[2]++;
		else out.push([ k, i, i + 1 ]);
	});

	return out;
}

const clock = (t) => data.fmtDateTime(t / 1000, { format: data.TIMEOFDAY });

class Air {
	constructor(mac, snap) {
		this.snap = snap;
		this.strip = E('div', { 'class': 'u-air' });
		this.radios = E('div', { 'class': 'u-air-radios' });
		this.card = chart.card({
			title: _('Performance'), height: 160, ranges: [ '1d' ], poll: 60, fmt: (v) => `${Math.round(v)}%`, top: 100,
			series: [ { label: _('Signal Strength'), cls: 'up', fmt: (v, i) => _('%d dBm').format(this.h.signal[i]) }, { label: _('TX Retries'), cls: 'retry' } ],
			empty: [ _('Needs More Data'), _('The router notes the signal of its WiFi devices once a minute.') ],
			load: () => L.resolveDefault(call(mac), null).then((h) => this.take(h))
		});
		this.card.classList.add('u-air-card');
	}

	take(h) {
		if (h?.start == null)
			h = null;
		this.h = h;
		this.draw();
		this.onload?.();

		return h && { times: h.signal.map((v, i) => (h.start + i * h.step) * 1000), values: [ h.signal.map((v) => v == null ? null : share(v)), h.retries.map((v) => v == null ? null : v * 100) ] };
	}

	at(ms) {
		const h = this.h;

		return h ? h.signal[Math.floor((ms / 1000 - h.start) / h.step)] ?? null : null;
	}

	draw() {
		const h = this.h;

		this.strip.hidden = this.radios.hidden = !h;
		if (!h)
			return;

		const n = h.signal.length, when = (i) => (h.start + i * h.step) * 1000, now = when(n);

		dom.content(this.strip, [
			E('div', { 'class': 'u-air-bar' }, pieces(h.signal, (v) => data.signalLevel(v)?.tone).map(([ tone, a, b ]) => E('i', {
				'class': tone, 'style': `left:${a / n * 100}%;width:${(b - a) / n * 100}%`,
				'data-tip': `${[ ...new Set(h.signal.slice(a, b).map((v) => data.signalLevel(v).word)) ].join(', ')}\n${clock(when(a))} - ${clock(when(b))}` }))),
			E('div', { 'class': 'u-air-t' }, [ E('span', {}, [ clock(when(0)) ]), E('span', {}, [ clock((when(0) + now) / 2) ]), E('span', {}, [ _('Now') ]) ])
		]);

		/* minutes on each radio, the longest first */
		const faces = this.snap()?.wifaces || [], time = {};

		h.ap.forEach((i, k) => {
			if (i == null) return;
			const name = faces.find((w) => w.ifname == h.aps[i])?.radio?.band || _('Another radio');

			time[name] = (time[name] || 0) + h.minutes[k];
		});

		const list = Object.entries(time).sort((a, b) => b[1] - a[1]), all = list.reduce((a, [ , m ]) => a + m, 0);
		let from = 0;
		const arcs = list.map(([ , m ], i) => {
			const c = data.svgEl('circle', { 'cx': 48, 'cy': 48, 'r': 42, 'pathLength': 100, 'style': `stroke:${COLORS[i % COLORS.length]}`, 'stroke-dasharray': `${m / all * 100} 100`, 'stroke-dashoffset': -from });

			from += m / all * 100;
			return c;
		}), svg = data.svgEl('svg', { 'viewBox': '0 0 96 96', 'aria-hidden': 'true' });

		svg.append(...arcs);
		dom.content(this.radios, [
			E('div', { 'class': 'u-air-ring' }, [ svg, E('span', {}, [ list.length == 1 ? _('1 radio') : _('%d radios').format(list.length) ]) ]),
			E('div', { 'class': 'u-air-list' }, list.map(([ name, m ], i) => E('div', {}, [ E('i', { 'style': `background:${COLORS[i % COLORS.length]}` }), E('span', {}, [ name ]), E('span', {}, [ data.fmtDuration(m * 60) ]) ])))
		]);
	}
}

return baseclass.extend({ of: (mac, snap) => { data.loadCss('air'); return new Air(mac, snap); } });
