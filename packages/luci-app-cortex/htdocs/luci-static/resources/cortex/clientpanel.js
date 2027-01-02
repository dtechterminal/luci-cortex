'use strict';
'require baseclass';
'require fs';
'require cortex.dom as dom';
'require cortex.data as data';
'require cortex.ui as cui';
'require cortex.chart as chart';
'require cortex.clientlist as cl';
'require cortex.logwords as logwords';
'require cortex.e as E';

/*
 * The side panel of a client, for every page that has clients (Clients,
 * Topology). A page loads it when somebody opens the first one; the address
 * (#client=<MAC>) says whose it is. Licensed to the public under the Apache
 * License 2.0.
 */

const { ONLINE, OFFLINE, BLOCKED, EXP_TIP, channelOf, expTone, viaCell } = cl;
const CLASS_NAME = data.CLASS_NAME;

/* the last 3 minutes of a client's live rates */
const LIVE = 180000;

/* the router knows them from the last frames of each direction only */
const WAY_TIP = _('As of the last frames each way. It changes with the signal and with what the device is doing.');

/* host: { snap(), changed(snap): a newer one, find(mac) -> client or nothing, draw(),
 * picked(mac or null): mark it on the page, observe(mac): the Observability tab,
 * base() -> the page's own #address } */
class ClientPanel {
	constructor(host) {
		this.host = host;
		this.panel = new cui.Panel({ onclose: () => this.closed() });
	}

	get snap() { return this.host.snap(); }
	set snap(s) { this.host.changed(s); }
	draw() { this.host.draw(); }

	/* somebody chose it: Back closes it again */
	select(mac) {
		const hash = `#client=${mac}`;

		if (this.panel.isOpen)
			history.replaceState(history.state, '', hash);
		else
			history.pushState({ ...history.state, cortexClientPanel: true }, '', hash);
		this.open(mac);
	}

	open(mac, refresh) {
		const c = this.host.find(mac);

		if (!c) {
			this.panel.close();
			return;
		}

		this.mac = mac;
		this.host.picked(mac);
		this.panel.open(c.display, [
			{ id: 'overview', icon: 'binoculars', label: _('Overview'), render: () => this.overview(c) },
			{ id: 'insights', icon: 'chart-column', label: _('Insights'), render: () => this.insights(c) },
			{ id: 'settings', icon: 'settings', label: _('Settings'), render: () => this.settings(c) }
		], refresh ? this.panel.active : 'overview');
	}

	/* newer data; the Settings tab holds inputs, which stay as they are */
	refresh() {
		if (this.panel.isOpen && this.mac && this.panel.active != 'settings')
			this.open(this.mac, true);
	}

	rates() {
		this.drawRates?.();
		this.drawPlot?.();
	}

	closed() {
		this.plot = this.drawPlot = this.drawRates = this.mac = null;
		this.host.picked(null);
		if (history.state?.cortexClientPanel)
			history.back();
		else if (location.hash.startsWith('#client='))
			history.replaceState(history.state, '', location.pathname + location.search + this.host.base());
	}

	/*
	 * Overview: the picture with model, address and channel or port, Open
	 * Observability (the tab, with this client chosen), signal, standard and live
	 * rates over their last minutes, then one list of everything known.
	 */
	overview(c) {
		const w = c.wireless;
		const addrs = (list) => list?.length ? E('span', { 'class': 'u-addrs' }, list.map((a) => E('span', {}, [ a ]))) : null;
		const picture = cui.client(c, 64, 'cx-icon u-glyph u-dimg-l');
		const canEdit = this.snap.identify && !c.gateway && !c.away && c.mac != '00:00:00:00:00:00';
		const model = c.model || c.dev?.name || CLASS_NAME[c.ident?.class] || (c.kind == 'router' ? _('Router') : c.vendor);
		const fact = (title, value) => value ? E('div', {}, [ E('span', {}, [ title ]), E('span', {}, [ value ]) ]) : '';
		const via = viaCell(c);
		/* what the two directions of the link use now */
		const { down, up } = c.ways ?? {};
		const differ = (k) => down?.[k] != null && up?.[k] != null && down[k] !== up[k];
		const way = (k, name) => {
			const [ d, u ] = [ down, up ].map((w) => w?.[k] == null ? null : name ? name(w[k]) : w[k]), text = data.eachWay(d, u);

			return text ? E('span', { 'data-tip': WAY_TIP }, [ text ]) : null;
		};

		via?.querySelector('.cx-icon')?.remove();

		return [
			cui.section(null, [
				cui.ident({
					glyph: canEdit ? E('button', {
						'type': 'button', 'class': 'u-icon-edit', 'aria-label': _('Change Icon'),
						'data-tip': _('Change Icon'), 'click': (ev) => this.iconPicker(c, ev.currentTarget)
					}, [ picture, E('span', { 'class': 'u-icon-edit-badge' }, [ data.icon('pencil') ]) ]) : picture,
					off: !c.online, cls: 'u-pid-c',
					sub: model, title: c.mac.toLowerCase(),
					link: !c.online ? [ E('span', { 'class': 'u-muted' }, [ c.blocked ? BLOCKED : OFFLINE ]) ] :
						w ? [ E('span', {}, [ _('Ch.'), ' ', channelOf(c) ]) ] : [ c.via, c.tech ? E('span', { 'class': 'u-ok' }, [ `, ${c.tech}` ]) : '' ],
					action: cui.cardAction('eye', _('Open Observability'), () => this.host.observe(c.mac))
				}),
				c.online ? E('div', { 'class': 'u-pfacts' }, [
					fact(_('Signal'), w && c.signal != null ? E('span', { 'class': expTone(c.experience) }, [ _('%d dBm').format(c.signal) ]) : null),
					fact(w ? _('WiFi Standard') : _('Link Speed'), w ? c.tech?.split(',')[0] : c.tech),
					c.activity == null ? '' : fact(_('Live Throughput'), this.liveRate(c))
				]) : '',
				c.online && c.activity != null ? this.livePlot(c) : '',
				...cui.kv([
					[ _('Connection'), via ? E('span', { 'class': 'u-pvia' }, [ via, w ? E('a', { 'href': L.url('admin/settings/wifi') }, [ w.iface.ssid || '?' ]) : '' ]) : null ],
					[ _('IP Address'), addrs(c.ipaddrs) ],
					[ _('IPv6 Address'), addrs(c.ip6addrs) ],
					[ _('Network'), c.network ],
					[ _('Experience'), c.experience ? E('span', { 'class': expTone(c.experience), 'data-tip': EXP_TIP }, [ c.experience ]) : null ],
					[ _('24h Usage'), data.usageCell(c.day) ],
					[ _('Total Usage'), c.rx_bytes != null ? data.fmtBytes(c.rx_bytes + c.tx_bytes) : null ],
					[ _('Uptime'), c.uptime ? data.fmtDuration(c.uptime, { long: true }) : null ],
					[ _('TX Retries'), data.fmtShare(c.retries) ],
					[ _('Streams'), way('streams') ],
					[ _('Standard in Use'), differ('gen') ? way('gen', data.genName) : null ],
					[ _('Width in Use'), differ('mhz') ? way('mhz', (n) => _('%d MHz').format(n)) : null ],
					[ _('Noise'), w?.sta.noise ? _('%d dBm').format(w.sta.noise) : null ],
					[ _('Rx Rate'), w ? data.fmtRate(c.rxrate) : null ],
					[ _('Tx Rate'), w ? data.fmtRate(c.txrate) : null ],
					[ _('Hostname'), c.hostname || c.ident?.fqdn ],
					[ _('Vendor'), c.vendor ],
					[ _('Model'), c.model || c.dev?.name ],
					[ _('OS'), c.os ],
					[ _('DHCP Lease'), c.lease ? (c.lease.expires > 0 ? _('Expires in %s').format(data.fmtDuration(c.lease.expires)) : _('Does not expire')) : null ]
				])
			])
		];
	}

	/* the client as the newest answer has it */
	newest(c) {
		return this.snap.clients.find((x) => x.mac == c.mac) || c;
	}

	/* download and upload, new with every message: drawRates() */
	liveRate(c) {
		const node = E('span', { 'class': 'u-prate' });

		this.drawRates = () => {
			const now = this.newest(c), known = now.how == null || now.activity > 0 || now.activity == null || now.how < 3;

			if (node.isConnected || !node.hasChildNodes())
				dom.content(node, known ? [ data.clientRate(now, 'down', 'u-down', '↓') || '-', ' ', data.clientRate(now, 'up', 'u-up', '↑') || '-' ] : data.clientRate(now, 'activity'));
		};
		this.drawRates();

		return node;
	}

	/* The rates while this page shows, over the last minutes. The same node for
	   as long as the panel shows this client, so a refresh leaves it alone. */
	livePlot(c) {
		if (this.plot?.mac == c.mac)
			return this.plot.chart.node;

		const rows = [], ch = chart.create({ title: _('Live Throughput'), height: 126, curve: 'linear', min: 1000, grid: { cols: 3, rows: 5 }, fmt: (v) => data.fmtRate(v),
			series: chart.UPDOWN });

		ch.node.classList.add('u-plive');
		this.plot = { mac: c.mac, chart: ch };
		this.drawPlot = () => {
			const now = this.newest(c), t = Date.now();

			if (this.plot?.mac != c.mac || rows.length && t - rows[rows.length - 1][0] < 900)
				return;
			rows.push([ t, now.down, now.up ]);
			while (rows[0][0] < t - LIVE) rows.shift();

			/* one place per second; a rate stays until the next one */
			const n = LIVE / 1000, times = Array.from({ length: n + 1 }, (x, i) => t - (n - i) * 1000), v = [ [], [] ];
			let k = -1;

			times.forEach((at) => {
				while (k + 1 < rows.length && rows[k + 1][0] <= at) k++;
				v[0].push(k < 0 ? null : rows[k][1]);
				v[1].push(k < 0 ? null : rows[k][2]);
			});
			ch.update({ times, values: v, labels: [] });
		};
		this.drawPlot();

		return ch.node;
	}

	/* per-client traffic history (cortex.clientid, 1 h / 24 h in RAM), kept per client */
	history(c) {
		this.charts ??= {};

		let node = this.charts[c.mac];

		if (node) {
			node.resume();
			return node;
		}

		node = this.charts[c.mac] = chart.card({
			title: _('Traffic Activity'), key: 'client', poll: 60, height: 160, ranges: [ '1h', '1d' ],
			series: chart.UPDOWN,
			fmt: (v) => data.fmtRate(v),
			empty: [ _('Needs More Data'), _('The bandwidth monitor (nlbwmon) only counts traffic that goes through this router.') ],
			load: (range) => chart.client(c.mac, range).then((h) => {
				/* a week and a month: with a USB drive that keeps them */
				node.ranges([ '1h', '1d', ...h.longer ]);

				return h.data;
			})
		});

		return node;
	}

	/*
	 * Insights (CL05), in the 10.6 order: the connection experience with
	 * live rates, Traffic Activity (history with its ranges) and
	 * Connection Logs (system log lines that name this client).
	 */
	insights(c) {
		const w = c.wireless;
		const logs = E('div', {}, [ E('span', { 'class': 'u-muted' }, [ _('Loading…') ]) ]), [ strip, perf, time ] = [ 0, 0, 0 ].map(() => E('div', { 'class': 'u-contents' }));
		let air = null, redraw = null;

		if (w)
			L.require('cortex.air').then((m) => {
				air = (this.airs ??= {})[c.mac] ??= m.of(c.mac, () => this.snap);
				air.onload = () => { redraw?.(); dom.content(time, air.h ? cui.section(_('Session Time'), [ air.radios ], { extra: E('span', { 'class': 'u-muted' }, [ _('Last 24 hours') ]) }) : ''); };
				air.onload();
				air.card.resume();
				dom.content(strip, air.strip);
				dom.content(perf, cui.section(null, [ air.card ], { cls: 'u-psec-chart' }));
			});

		L.resolveDefault(fs.exec_direct('/sbin/logread'), '').then((text) => {
			const mac = c.mac.toLowerCase();
			const list = logwords.tell(String(text || '').split('\n').filter((l) => l.toLowerCase().includes(mac)).map((l) => cui.parseLog(l)).filter(Boolean), this.snap).reverse().filter((e, i, a) => !i || e.text != a[i - 1].text).slice(0, 20);

			/* with the signal at that time */
			const draw = () => dom.content(logs, list.length ? E('ul', { 'class': 'u-pevs' }, list.map((e) => E('li', { 'class': e.tone }, [ E('div', {}, [ e.text ]), E('small', {}, [ [ e.air && air?.at(e.t) != null ? _('%d dBm').format(air.at(e.t)) : null, data.fmtDateTime(e.t / 1000) ].filter(Boolean).join(' · ') ]) ])))
				: cui.note(_('Nothing about this client in the current system log.')));

			draw();
			redraw = draw;
		});

		return [
			cui.section(w ? _('WiFi Experience') : _('Wired Experience'), [
				strip, E('div', { 'class': 'u-prow' }, [ this.liveRate(c), c.uptime ? data.fmtDuration(c.uptime, { long: true }) : '' ])
			], { extra: c.experience ? E('span', { 'class': `u-pword ${expTone(c.experience)}`, 'data-tip': EXP_TIP }, [ c.experience ]) : '' }),
			perf,
			cui.section(null, [ this.history(c) ], { cls: 'u-psec-chart' }),
			time,
			c.rx_bytes == null ? '' : cui.section(_('Period Totals'), [
				E('div', { 'class': 'u-pair' }, [
					E('div', {}, [ E('span', { 'class': 'u-muted' }, [ _('Download') ]), E('strong', { 'class': 'u-down' }, [ data.fmtBytes(c.rx_bytes) ]) ]),
					E('div', {}, [ E('span', { 'class': 'u-muted' }, [ _('Upload') ]), E('strong', { 'class': 'u-up' }, [ data.fmtBytes(c.tx_bytes) ]) ])
				]),
				...cui.kv([
					[ _('Connections'), c.conns != null ? String(c.conns) : null ],
					[ _('Period'), _('Current bandwidth monitor period') ]
				])
			]),
			cui.section(_('Connectivity Logs'), [ logs, E('a', { 'class': 'u-pmore', 'href': L.url('admin/status/logs/events') }, [ _('Full log') ]) ], { id: 'client.logs' }),
			cui.section(null, [ E('a', { 'class': 'u-pmore', 'href': L.url('admin/insights') }, [ _('Flows') ]) ])
		];
	}

	/* the icon picker and the Settings tab come when somebody asks for them */
	more() {
		return this.parts ??= L.require('cortex.clientset').then((m) => Object.assign(this, m.parts));
	}

	iconPicker(c, trigger) {
		this.more().then(() => this.iconPicker(c, trigger));
	}

	settings(c) {
		const box = E('div', {}, [ cui.section(null, [ E('span', { 'class': 'u-muted' }, [ _('Loading…') ]) ]) ]);

		this.more().then(() => dom.content(box, this.settings(c)));

		return [ box ];
	}
}

return baseclass.extend({ ClientPanel });
