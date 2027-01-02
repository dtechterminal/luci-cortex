'use strict';
'require baseclass';
'require cortex.dom as dom';
'require rpc';
'require cortex.data as data';
'require cortex.ui as cui';
'require cortex.chart as chart';
'require cortex.chanai as chanai';
'require cortex.e as E';

/*
 * Key Metrics of a WiFi radio, for the router's panel: how busy its channel is
 * now and was in the last 24 hours (Channel AI), its packets, those sent again
 * and its devices (cortex.clientid.air). Loaded when somebody opens a radio.
 *   const m = radiostats.of(radio, () => snapshot);  m.node; m.update()
 * Licensed to the public under the Apache License 2.0.
 */

const callAir = rpc.declare({ object: 'cortex.chanai', method: 'day', params: [ 'radio' ], expect: { '': {} } });
const callRadio = rpc.declare({ object: 'cortex.clientid', method: 'radio', params: [ 'ap' ], expect: { '': {} } });
const percent = (v) => `${Math.round(v)}%`, count = (v) => data.fmtCount(v);
const FRESH = 20000;		/* ms: the cards ask together, once */

/* where a device stands on the scale of signals, in dBm */
const STEPS = [ [ -90, 'bad' ], [ -75, 'warn' ], [ -60, 'mid' ], [ -45, 'ok' ], [ -30, 'ok' ] ];
const step = (dbm) => STEPS.reduce((best, s, i) => Math.abs(s[0] - dbm) < Math.abs(STEPS[best][0] - dbm) ? i : best, 0);

const line = (d, list) => ({ times: list.map((v, i) => (d.start + i * d.step) * 1000), values: [ list ] });
const times = (v, n) => (v || []).map((x) => x == null ? null : x * n);

class Radio {
	constructor(radio, snap) {
		Object.assign(this, { name: radio.name, snap });
		this.head = E('div');
		this.dist = E('div');

		const card = (title, series, load, o) => {
			const c = chart.card({ title, height: 120, ranges: [ '1d' ], poll: 60, series, load,
				empty: [ _('Needs More Data'), _('The router notes this once a minute.') ], ...o });

			c.classList.add('u-air-card');
			return c;
		};

		this.node = cui.section(_('%s Key Metrics').format(radio.band), [
			this.head,
			card(_('Airtime'), [ { label: _('All'), cls: 'up' }, { label: _('Other networks'), cls: 'other' }, { label: _('TX Retries'), cls: 'retry' } ],
				() => this.ask().then(([ a, r ]) => {
					const d = a?.start != null ? a : r?.start != null ? r : null;

					/* both count in the same slots, one may be a slot ahead */
					const fit = (x, list) => x?.start == null ? [] : d.air || d.clients ? (d[d.air ? 'air' : 'clients']).map((v, i) => list[i + (d.start - x.start) / d.step] ?? null) : [];

					return d && { times: line(d, d.air ?? d.clients).times, values: [ fit(a, times(a?.air, 100)), fit(a, times(a?.ext, 100)), fit(r, times(r?.retries, 100)) ] };
				}), { fmt: percent, top: 100 }),
			this.dist,
			card(_('Packets'), [ { label: _('Per second'), cls: 'down' } ], () => this.ask().then(([ , r ]) => r?.start != null ? line(r, r.packets) : null), { fmt: count }),
			card(_('Devices'), [ { label: _('Connected'), cls: 'up' } ], () => this.ask().then(([ , r ]) => r?.start != null ? line(r, r.clients) : null), { fmt: count })
		], { id: 'radio.metrics' });
		data.loadCss('air');
		this.update();
	}

	get radio() { return this.snap()?.radios.find((r) => r.name == this.name); }

	ask() {
		if (!this.asked || Date.now() - this.asked > FRESH) {
			const ap = this.radio?.ifaces.find((w) => w.ifname)?.ifname;

			this.asked = Date.now();
			this.answer = Promise.all([ L.resolveDefault(callAir(this.name), null), ap ? L.resolveDefault(callRadio(ap), null) : null ]);
			chanai.status().then((st) => { this.ai = chanai.radio(st, this.name); this.update(); });
		}
		return this.answer;
	}

	/* what is so now */
	update() {
		const r = this.radio, now = this.ai?.samples?.[this.ai.samples.length - 1]?.[4];

		if (!r)
			return;
		dom.content(this.head, [
			E('div', { 'class': 'u-kv' }, [ E('span', {}, [ _('Channel: %s').format(data.chanText(r.channel == 'auto' ? _('Auto') : r.channel, null, data.widthOf(r.htmode)) ?? '-') ]), E('span', {}, [ r.band ]) ]),
			now == null ? '' : E('div', { 'class': 'u-air' }, [ E('div', { 'class': 'u-air-bar' }, [ E('i', { 'class': data.shareTone(now), 'style': `left:0;width:${now * 100}%` }) ]),
				E('div', { 'class': 'u-air-t' }, [ E('span', {}, [ _('Airtime now: %s').format(data.fmtShare(now)) ]) ]) ])
		]);

		const n = STEPS.map(() => 0);

		this.snap().clients.forEach((c) => { if (c.online && c.signal < 0 && c.wireless?.iface.radio.name == this.name) n[step(c.signal)]++; });
		dom.content(this.dist, [
			E('div', { 'class': 'u-air-h' }, [ _('Signal of Connected Devices') ]),
			E('div', { 'class': 'u-air-steps' }, STEPS.map(([ dbm, cls ], i) => E('div', {}, [ E('b', { 'class': n[i] ? cls : '' }, [ n[i] ? String(n[i]) : '' ]), E('small', {}, [ String(dbm) ]) ])))
		]);
	}
}

return baseclass.extend({ of: (radio, snap) => new Radio(radio, snap) });
