'use strict';
'require baseclass';
'require cortex.dom as dom';
'require cortex.data as data';
'require cortex.ui as cui';
'require cortex.clientlist as cl';
'require cortex.pastlog as pastlog';
'require cortex.wans as wans';
'require cortex.sockets as sockets';
'require cortex.hw as hw';
'require cortex.e as E';

/*
 * The side panel of this router, for the pages that show it as a device
 * (Devices, Topology). A page loads it when somebody opens it; its Settings tab
 * and the charts come when they are asked for. Licensed to the public under the
 * Apache License 2.0.
 */

const FIRST = 10;		/* connected devices on show before Show All */

const counted = (packets, bytes) => bytes == null ? null : packets == null ? data.fmtBytes(bytes) : `${Number(packets).toLocaleString()} / ${data.fmtBytes(bytes)}`;

/* host: { know() -> { snap, isp, isps } (cortex/wans.js), online(), closed(), radio(): the one that was
   opened, where a page lists radios } */
class DevicePanel {
	constructor(host) {
		this.host = host;
		this.panel = new cui.Panel({ onclose: () => { this.rows = null; host.closed(); } });
	}

	get snap() { return this.host.know().snap; }

	/* tab: which one opens first; refresh: newer data, and the tab stays */
	open(tab, refresh) {
		this.panel.open(this.snap.board?.hostname || '?', [
			{ id: 'overview', icon: 'binoculars', label: _('Overview'), render: () => this.overview() },
			{ id: 'insights', icon: 'chart-column', label: _('Insights'), render: () => this.insights() },
			{ id: 'settings', icon: 'settings', label: _('Settings'), render: () => this.settings() }
		], refresh ? this.panel.active : tab ?? 'overview');
		this.count();
	}

	close() { this.panel.close(); }
	get isOpen() { return this.panel.isOpen; }

	/* newer data; the Settings tab holds inputs, which stay as they are */
	refresh() {
		if (!this.panel.isOpen)
			return;
		if (this.panel.active != 'settings')
			this.open(null, true);
		Object.values(this.metrics || {}).forEach((m) => m.update());
	}

	/* the live rates of the connections, into the rows on show */
	count() {
		const devs = wans.connections(this.snap).map((w) => wans.wanDev(w)).filter(Boolean);

		if (!devs.length || this.counting)
			return;
		this.counting = true;
		data.liveCounters(devs, (d, rates) => {
			this.rates = rates ?? this.rates;
			if (this.rows?.node.isConnected && this.rates?.[this.rows.dev])
				this.rows.draw(this.rates[this.rows.dev]);
		});
	}

	/* -- Overview -- */

	overview() {
		const s = this.snap, b = s.board || {}, k = this.host.know(), list = wans.connections(s), info = s.info || {}, m = info.memory || {};
		const gw = s.clients.find((c) => c.gateway), up = wans.main(s);
		const to = gw && !up?.passed ? E('a', { 'href': data.clientUrl(gw.mac) }, [ gw.display ]) : up ? E('a', { 'href': L.url('admin/settings/internet') }, [ wans.name(up, k) ]) : '-';
		const lan = s.lan, br = lan ? s.devices[lan.l3_device || lan.device] : null;
		const ll = (br?.ip6addrs || []).map((a) => a.address ?? a).find((a) => data.isLinkLocal(a));

		return [
			cui.section(null, [
				cui.ident({ glyph: cui.glyph('gateway'), off: !this.host.online(), title: b.model || b.hostname || '?', sub: null, link: [ _('Connected To'), ' ', to ] }),
				this.radios(),
				...this.ports(),
				E('a', { 'class': 'btn u-pact', 'href': L.url('admin/ports') }, [ _('Port Manager') ])
			], { cls: 'u-dv-id' }),
			this.host.online() ? '' : cui.section(null, [ E('div', { 'class': 'u-pwarn' }, [ data.icon('triangle-alert'),
				E('span', {}, [ E('strong', {}, [ _('Device Unreachable.') ]), ' ', _('The last refresh did not get an answer from the router.') ]) ]) ]),
			this.connected(),
			cui.section(null, cui.kv([
				[ _('Model'), b.model ],
				[ _('IP Address'), lan?.['ipv4-address']?.[0]?.address ],
				[ _('IPv6 Link Local'), ll ],
				[ _('Network'), lan ? data.netLabel(lan.interface) : null ],
				[ _('MAC Address'), br?.mac?.toLowerCase() ],
				[ _('Device Version'), b.release?.description || b.release?.version ],
				[ _('Uptime'), data.fmtDuration(info.uptime, { long: true }) ],
				[ _('Memory Usage'), m.total ? data.fmtShare(1 - (m.available ?? m.free) / m.total) : null ],
				[ _('Load Average'), (info.load || []).map(data.fmtLoad).join(' / ') ]
			])),
			this.wan(list, up)
		];
	}

	ports() { return sockets.map(this.snap); }

	/* a line for each radio: channel, streams, WiFi generation, who is connected */
	radios() {
		const s = this.snap;

		if (!s.radios.length)
			return '';
		if (!this.phys)
			hw.radios().then((p) => { this.phys = p; this.refresh(); });

		return E('div', { 'class': 'u-prad' }, s.radios.map((r) => {
			const on = r.up && !r.disabled, n = s.clients.filter((c) => c.online && c.wireless?.iface.radio === r).length;

			return E('div', {}, [
				E('span', { 'class': 'u-prad-ch' }, [ on && r.channel != 'auto' ? E('strong', {}, [ _('Ch. %s').format(r.channel) ]) : '',
					` (${[ r.band, on && data.widthOf(r.htmode) ? _('%s MHz').format(data.widthOf(r.htmode)) : null ].filter(Boolean).join(', ')})` ]),
				E('span', {}, [ hw.mimo(r, this.phys) ?? '' ]),
				E('span', {}, [ data.genName(data.radioGen(r)) ?? '' ]),
				on ? E('a', { 'href': L.url('admin/clients'), 'data-tip': _('Clients') }, [ data.icon('monitor-smartphone'), E('span', {}, [ n ]) ]) : E('span', { 'class': 'u-muted' }, [ _('Off') ])
			]);
		}));
	}

	/* who is connected, by port */
	connected() {
		const on = this.snap.clients.filter((c) => c.online && (c.via || this.snap.late)).sort((a, b) => (a.wireless ? 1 : 0) - (b.wireless ? 1 : 0) || String(a.via).localeCompare(String(b.via), undefined, { numeric: true }) || a.display.localeCompare(b.display));
		const list = this.all ? on : on.slice(0, FIRST);

		if (!on.length)
			return '';

		return cui.section(null, [
			E('table', { 'class': 'u-ptbl' }, [
				E('thead', {}, [ E('tr', {}, [ _('Name'), _('Network'), _('Port') ].map((t) => E('th', {}, [ t ]))) ]),
				E('tbody', {}, list.map((c) => E('tr', {}, [
					E('td', {}, [ E('a', { 'class': 'u-name', 'href': data.clientUrl(c.mac) }, [ cui.client(c, 20), E('span', {}, [ c.display ]) ]) ]),
					E('td', {}, [ c.network || '-' ]),
					E('td', {}, [ cl.viaCell(c) ?? '…' ])
				])))
			]),
			on.length > list.length ? E('div', { 'class': 'u-pshown' }, [ _('Showing %d out of %d devices.').format(list.length, on.length), ' ',
				E('button', { 'type': 'button', 'class': 'u-link', 'click': () => { this.all = true; this.refresh(); } }, [ _('Show All') ]) ]) : ''
		], { cls: 'u-pconn' });
	}

	/* each Internet connection, one at a time */
	wan(list, first) {
		if (!list.length)
			return '';

		const k = this.host.know(), s = this.snap, box = E('div'), pick = list.find((w) => w.interface == this.tab) ?? first;
		const draw = (w) => {
			const dev = wans.wanDev(w), st = s.devices[dev]?.stats || {}, port = s.ports.find((p) => p.device == dev), dns = w['dns-server'] || [];
			const rate = (cls) => E('span', { 'class': cls }, [ '-' ]), down = rate('u-down'), upl = rate('u-up');

			this.rows = { dev, node: box, draw: (r) => [ [ down, '↓ ', 0 ], [ upl, '↑ ', 1 ] ].forEach(([ n, a, i ]) => n.textContent = a + data.fmtRate(r[i])) };
			dom.content(box, cui.kv([
				[ _('Status'), E('span', { 'class': w.up ? 'u-ok' : 'u-bad' }, [ w.passed ? w.up ? _('Passed on to %s').format(data.portLabel(w.passed.port ?? w.passed.lan?.[0])) : _('Disconnected') : w.up ? _('Connected') : _('Disconnected') ]) ],
				[ _('IP Address'), (w['ipv4-address'] || []).map((a) => a.address).join(', ') ],
				[ _('IPv6 Address'), (w['ipv6-address'] || []).map((a) => a.address).join(', ') ],
				[ _('MAC Address'), s.devices[w.device]?.mac?.toLowerCase() ],
				[ _('Experience'), port?.up ? E('span', { 'class': 'u-ok' }, [ data.linkSpeed(port.speed) ]) : null ],
				[ _('ISP'), wans.isp(w, k)?.name ],
				...dns.map((d, i) => [ _('DNS Server %d').format(i + 1), d ]),
				[ _('Down Pkts / Bytes'), counted(st.rx_packets, st.rx_bytes) ],
				[ _('Up Pkts / Bytes'), counted(st.tx_packets, st.tx_bytes) ],
				[ _('Down Activity'), down ],
				[ _('Up Activity'), upl ]
			]));
			if (this.rates?.[dev]) this.rows.draw(this.rates[dev]);
		};

		draw(pick);

		return cui.section(_('WAN'), [
			list.length > 1 ? cui.cap(list.map((w) => ({ id: w.interface, label: wans.short(w, k) })), pick.interface, (id) => { this.tab = id; draw(list.find((w) => w.interface == id)); }, 'u-cap-line') : '',
			box
		], { id: 'device.wan' });
	}

	/* -- Insights -- */

	insights() {
		const i = this.snap.info || {}, m = i.memory || {}, used = m.total ? m.total - (m.available ?? m.free) : 0;
		const meter = (label, n, all) => E('div', { 'class': 'u-meter' }, [
			E('div', { 'class': 'u-kv' }, [ E('span', {}, [ label ]), E('span', {}, [ all ? `${data.fmtBytes(n)} / ${data.fmtBytes(all)}` : '-' ]) ]),
			E('div', { 'class': 'u-bar' }, [ E('i', { 'style': `width:${Math.min(100, all ? n / all * 100 : 0).toFixed(1)}%` }) ])
		]);

		return [
			this.history(),
			cui.section(_('System Statistics'), [
				meter(_('Memory'), used, m.total),
				meter(_('Storage'), (i.root?.used || 0) * 1024, (i.root?.total || 0) * 1024),
				meter(_('Temporary'), (i.tmp?.used || 0) * 1024, (i.tmp?.total || 0) * 1024),
				...cui.kv([ [ _('Load Average'), (i.load || []).map(data.fmtLoad).join(' / ') ], [ _('Uptime'), data.fmtDuration(i.uptime, { long: true }) ] ])
			], { id: 'device.stats' }),
			...this.wifi()
		];
	}

	/* what the system log of this start says: of the ports, or of who came and went */
	history() {
		const s = this.snap, past = this.past ??= new pastlog.PastLog();

		this.hist ??= 'device';

		const draw = () => past.show((e) => this.hist == 'clients' ? past.client(e, s) : past.port(e, s),
			this.hist == 'clients' ? _('Nobody came or went since the log begins.') : _('No port went up or down since the log begins.'));

		draw();

		return cui.section(_('History'), [
			cui.cap([ { id: 'device', label: _('Device') }, { id: 'clients', label: _('Clients') } ], this.hist, (v) => { this.hist = v; draw(); }, 'u-cap-line'),
			past.node
		], { id: 'device.history' });
	}

	/* the traffic of each WiFi network (collectd), where there is any; kept across refreshes */
	wifi() {
		const s = this.snap, host = s.board?.hostname, ifs = s.radios.flatMap((r) => r.ifaces.filter((w) => w.ifname && !r.disabled).map((w) => [ r, w ]));

		if (!host || !ifs.length)
			return [];

		const box = this.charts ??= E('div', { 'class': 'u-contents' });

		L.require('cortex.chart').then((chart) => {
			this.nodes ??= {};
			ifs.forEach(([ r, w ]) => {
				if (this.nodes[w.ifname])
					return this.nodes[w.ifname].resume();

				const node = this.nodes[w.ifname] = chart.card({
					title: w.ssid || data.devName(w.ifname), sub: r.band, key: 'wifi', poll: 60, height: 140, hideEmpty: true,
					series: chart.UPDOWN,
					fmt: (v) => data.fmtRate(v),
					/* an access point transmits what its clients download */
					load: (range) => chart.rrd(data.rrdPath(host, w.ifname), range).then((d) => d && {
						times: d.times, values: [ 1, 0 ].map((k) => (d.cols[k] || []).map((v) => v == null ? null : v * 8)) })
				});

				box.appendChild(cui.card([ node ], 'u-cx-wcard'));
			});
		});

		return [ this.measures(s.radios.filter((r) => r.up && !r.disabled)), box ];
	}

	/* how busy each radio is and was; kept across refreshes */
	measures(radios) {
		const box = E('div', { 'class': 'u-contents' });

		L.require('cortex.radiostats').then((m) => dom.content(box, radios.map((r) => ((this.metrics ??= {})[r.name] ??= m.of(r, () => this.snap)).node)));

		return box;
	}

	settings() {
		const box = E('div', {}, [ cui.section(null, [ E('span', { 'class': 'u-muted' }, [ _('Loading…') ]) ]) ]);

		L.require('cortex.deviceset').then((m) => dom.content(box, (this.form ??= new m.DeviceSettings({ redraw: () => this.panel.draw() })).render()));

		const r = this.snap.radios.find((x) => x.name == this.host.radio?.() && x.up && !x.disabled);

		return [ r ? this.measures([ r ]) : '', box ];
	}
}

return baseclass.extend({ DevicePanel });
