'use strict';
'require view';
'require rpc';
'require cortex.dom as dom';
'require cortex.data as data';
'require cortex.ui as cui';
'require cortex.clientlist as cl';
'require cortex.hw as hw';
'require cortex.wans as wans';
'require cortex.e as E';

/*
 * Cortex radios: each WiFi radio of this router with its channel, power,
 * clients and how well it does. A radio opens the Settings tab of the router's
 * panel (cortex/devicepanel.js). Licensed to the public under the Apache
 * License 2.0.
 */

const callMeans = rpc.declare({ object: 'cortex.clientid', method: 'radio', params: [ 'ap' ], expect: { radios: [] } });

const ON = _('On'), OFF = _('Off');
const AGAIN = 60000;		/* Channel AI's measurements, ms */
const share = (v) => v == null ? null : E('span', { 'class': `u-${data.shareTone(v)}` }, [ data.fmtShare(v) ]);
const MIMO = [ 1, 2, 3, 4 ].map((n) => data.fmtMimo(n, n));
const mean = (l) => l.length ? l.reduce((a, b) => a + b, 0) / l.length : null;

return view.extend({
	load() {
		return Promise.all([ data.useStyles(), data.load(false, { bandwidth: false }) ]).then((r) => r[1]);
	},

	render(snap) {
		this.snap = snap;
		this.used = {};

		this.table = new cui.Table([
			{ key: 'on', title: '', cls: 'u-c-dot', fixed: true, phone: true, render: (r) => cui.dot(r.on ? 'ok' : '', r.on ? ON : OFF) },
			{ key: 'name', w: 176, title: _('Name'), fixed: true, phone: true, action: true, cls: 'u-c-name', render: (r) => E('span', { 'class': 'u-dname' }, [ cui.glyph('gateway'),
				E('span', { 'class': 'u-name-t' }, [ E('span', {}, [ r.name ]), E('span', { 'class': 'u-sub' }, [ r.band ]) ]) ]) },
			{ key: 'band', w: 113, title: _('Band') },
			{ key: 'channel', w: 103, title: _('Channel') },
			{ key: 'width', w: 117, title: _('Ch. Width'), value: (r) => +r.width || null, render: (r) => r.width ? _('%s MHz').format(r.width) : null },
			{ key: 'power', w: 117, title: _('Tx Power'), render: (r) => r.power == null ? null : E('span', { 'class': r.weak ? 'u-warn' : null, 'data-tip': r.weak }, [ `${r.power} dBm` ]) },
			{ key: 'clients', w: 103, title: _('Clients') },
			{ key: 'signal', w: 129, title: _('Avg. Signal'), render: (r) => r.signal == null ? null : E('span', { 'class': `u-${data.signalLevel(r.signal).tone}` }, [ `${Math.round(r.signal)} dBm` ]) },
			{ key: 'usage', w: 117, title: _('Past 24h'), value: (r) => r.usage?.bytes, render: (r) => data.usageCell(r.usage) },
			{ key: 'ext', w: 140, title: _('Avg. Interference'), tip: _('How much of the time other networks keep the channel busy, over the last 24 hours or as long as Channel AI measures.'), render: (r) => share(r.ext) },
			{ key: 'air', w: 129, title: _('Avg. Airtime'), tip: _('How much of the time the channel is busy, with what this router sends and receives, over the last 24 hours or as long as Channel AI measures.'), render: (r) => share(r.air) },
			{ key: 'retries', w: 133, title: _('Avg. TX Retries'), tip: _('Frames sent again, over the last 24 hours.'), render: (r) => share(r.retries) },
			{ key: 'uplink', w: 95, title: _('Uplink') },
			{ key: 'model', w: 130, title: _('Model') },
			{ key: 'mimo', w: 75, title: _('MIMO'), tip: _('How many streams the radio sends and receives at a time.') },
			{ key: 'gen', w: 125, title: _('WiFi Generation'), tip: _('The newest standard that the radio can do and that is switched on.') },
			{ key: 'ssids', w: 200, title: _('WiFi Broadcasts'), hidden: true },
			{ key: 'noise', title: _('Noise'), hidden: true, render: (r) => r.noise == null ? null : `${Math.round(r.noise)} dBm` },
			{ key: 'modes', title: _('Standards'), hidden: true }
		], { id: 'radios', rowKey: 'id', noun: _('Radios'), sort: { key: 'band', dir: 1 }, onclick: (r) => this.open(r.id),
			noData: [ _('No WiFi radios'), _('This router has no WiFi radios.') ] });

		this.filters = new cl.Filters('radios', [
			{ id: 'band', title: _('Band'), of: (r) => r.band },
			{ id: 'ssid', title: _('WiFi Broadcasts'), of: (r) => r.names },
			{ id: 'mimo', title: _('MIMO'), of: (r) => r.mimo, fixed: MIMO },
			{ id: 'gen', title: _('WiFi Generation'), of: (r) => r.gen },
			{ id: 'status', title: _('Status'), of: (r) => r.on ? ON : OFF, fixed: [ ON, OFF ] }
		], {}, () => this.draw());
		this.groupsBox = E('div');
		this.linkBox = E('div', { 'class': 'u-contents' });
		this.views = E('div');

		const root = E('div', { 'class': 'u-list' }, [ cui.side([ this.views, this.groupsBox, this.linkBox ]), this.table.node, E('div', { 'class': 'u-tbl-bar' }, [ this.table.foot ]) ]);

		this.draw();
		data.follow(() => data.load(true, { bandwidth: false }).then((s) => {
			this.snap = s;
			this.draw();
			this.panel?.refresh();
			this.measured();
		}), 5, { rest: 30 });
		this.measured();
		hw.radios().then((p) => { this.phys = p; this.draw(); });
		this.usage();
		data.poll(() => this.usage(), 300);

		return root;
	},

	/* what Channel AI measured, and its tab, where it is installed */
	measured() {
		if (Date.now() - (this.asked || 0) < AGAIN)
			return;
		this.asked = Date.now();
		L.resolveDefault(callMeans(''), []).then((l) => { this.means = l; this.draw(); });
		L.require('cortex.chanai').then((ai) => {
			if (!this.ai)
				ai.available().then((yes) => yes && dom.content(this.views, cui.cap([
					{ id: 'radios', label: _('Radios'), icon: 'radio-tower' }, { id: 'ai', label: _('Channel AI'), icon: 'sparkles' }
				], 'radios', (id) => { if (id == 'ai') location.href = L.url('admin/settings/wifi/chanai'); })));
			this.ai = ai;

			return ai.status().then((st) => { this.st = st; this.draw(); });
		});
		/* a radio that is far weaker than it could be says so */
		L.require('cortex.radio').then((m) => m.power().then((power) => {
			this.weak = (d) => m.trouble(d, power);
			this.draw();
		}));
	},

	/* what went over each radio in 24 hours (collectd) */
	usage() {
		const host = this.snap.board?.hostname;

		return !host ? Promise.resolve() : L.require('cortex.chart').then((chart) => Promise.all(this.snap.radios.map((r) =>
			Promise.all(r.ifaces.filter((w) => w.ifname).map((w) => chart.day(host, w.ifname))).then((l) => {
				const some = l.filter(Boolean);

				this.used[r.name] = some.length ? { bytes: some.reduce((n, u) => n + u.bytes, 0), tip: some[0].tip } : null;
			})))).then(() => this.draw());
	},

	list() {
		const s = this.snap, up = wans.main(s), uplink = up ? wans.name(up, { snap: s }) : null;
		/* before it sent the mean of a day: Channel AI's minutes of the last hour: [ time, others, noise, devices, airtime ] */
		const hour = (ai, i) => mean((ai?.samples || []).map((x) => x[i]).filter((v) => v != null));

		return s.radios.map((r) => {
			const mine = s.clients.filter((c) => c.online && c.wireless?.iface.radio.name == r.name), on = r.up && !r.disabled, ai = on ? this.ai?.radio(this.st, r.name) : null;
			const names = [ ...new Set(r.ifaces.map((w) => w.ssid).filter(Boolean)) ], of = (f) => mean(mine.map(f).filter((v) => v != null));

			return { id: r.name, on, name: s.board?.hostname || '?', band: r.band, channel: r.channel == 'auto' ? _('Auto') : r.channel, width: data.widthOf(r.htmode), power: on ? r.txpower : null, weak: on ? this.weak?.({ '.name': r.name, band: r.bandId, txpower: r.setPower }) : null,
				clients: on ? mine.length : null, signal: of((c) => c.signal), retries: on ? this.means?.find((m) => r.ifaces.some((w) => m.aps.includes(w.ifname)))?.retries ?? of((c) => c.retries) : null, ext: ai?.day?.ext ?? hour(ai, 1) ?? ai?.ext_busy, air: ai?.day?.air ?? hour(ai, 4), uplink, mimo: hw.mimo(r, this.phys), gen: data.genName(data.radioGen(r)), noise: ai?.noise,
				usage: this.used[r.name], names, ssids: names.join(', '), modes: r.hwmodes, model: s.board?.model };
		});
	},

	draw() {
		const all = this.list();

		dom.content(this.groupsBox, this.filters.nodes(all));
		dom.content(this.linkBox, cui.links([
			[ _('Clear Filters'), () => { this.filters.picked = {}; this.draw(); }, !this.filters.any ],
			[ _('WiFi Settings'), () => location.href = L.url('admin/settings/wifi') ],
			[ _('Channel Plan'), () => location.href = `${L.url('admin/settings/wifi')}#plan` ],
			[ _('Customize Columns'), () => this.table.customize() ]
		]));
		this.table.update(this.filters.pass(all), this.filters.any);
	},

	open(id) {
		return (this.coming ??= L.require('cortex.devicepanel').then((m) => this.panel = new m.DevicePanel({
			know: () => this, online: () => true, closed: () => this.table.select(null), radio: () => this.chosen
		}))).then((p) => { this.chosen = id; this.table.select(id); p.open('settings'); });
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
