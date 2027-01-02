'use strict';
'require baseclass';
'require fs';
'require cortex.dom as dom';
'require cortex.data as data';
'require cortex.ui as cui';
'require cortex.clientlist as cl';
'require cortex.logwords as logwords';
'require cortex.wans as wans';
'require cortex.e as E';

/*
 * The side panel of this router, for the pages that show it as a device
 * (Devices, Topology). A page loads it when somebody opens it; its Settings tab
 * and the charts come when they are asked for. Licensed to the public under the
 * Apache License 2.0.
 */

const FIRST = 10;		/* connected devices on show before Show All */
const EVENTS = 20;		/* events in the history */
const MACS = /([0-9a-f]{2}(?::[0-9a-f]{2}){5})/i;

const pct = (used, all) => all ? `${(used / all * 100).toFixed(1)}%` : null;
const state = (p) => p.up ? data.linkSpeed(p.speed) || _('Connected') : _('Disconnected');
const counted = (packets, bytes) => bytes == null ? null : packets == null ? data.fmtBytes(bytes) : `${Number(packets).toLocaleString()} / ${data.fmtBytes(bytes)}`;

/* host: { know() -> { snap, isp, isps } (cortex/wans.js), online(), closed() } */
class DevicePanel {
	constructor(host) {
		this.host = host;
		this.panel = new cui.Panel({ onclose: () => { this.rows = null; host.closed(); } });
	}

	get snap() { return this.host.know().snap; }

	open(refresh) {
		this.panel.open(this.snap.board?.hostname || '?', [
			{ id: 'overview', icon: 'binoculars', label: _('Overview'), render: () => this.overview() },
			{ id: 'insights', icon: 'chart-column', label: _('Insights'), render: () => this.insights() },
			{ id: 'settings', icon: 'settings', label: _('Settings'), render: () => this.settings() }
		], refresh ? this.panel.active : 'overview');
		this.count();
	}

	close() { this.panel.close(); }
	get isOpen() { return this.panel.isOpen; }

	/* newer data; the Settings tab holds inputs, which stay as they are */
	refresh() {
		if (this.panel.isOpen && this.panel.active != 'settings')
			this.open(true);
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
		const gw = s.clients.find((c) => c.gateway), up = list.find((w) => w.passed) ?? list.find((w) => wans.isUplink(w, s)) ?? list[0];
		const to = gw && !up?.passed ? E('a', { 'href': `${L.url('admin/clients')}#client=${gw.mac}` }, [ gw.display ]) : up ? E('a', { 'href': L.url('admin/settings/internet') }, [ wans.name(up, k) ]) : '-';
		const lan = s.lan, br = lan ? s.devices[lan.l3_device || lan.device] : null;
		const ll = (br?.ip6addrs || []).map((a) => a.address ?? a).find((a) => data.isLinkLocal(a));

		return [
			cui.section(null, [
				cui.ident({ glyph: cui.glyph('gateway'), off: !this.host.online(), title: b.model || b.hostname || '?', sub: null, link: [ _('Connected To'), ' ', to ] }),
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
				[ _('Memory Usage'), pct(m.total - (m.available ?? m.free), m.total) ],
				[ _('Load Average'), (info.load || []).map((l) => (l / 65536).toFixed(2)).join(' / ') ]
			])),
			this.wan(list, up),
			cui.section(_('Radios'), s.radios.length ? cui.kv(s.radios.map((r) => [
				r.band, r.disabled ? E('span', { 'class': 'u-muted' }, [ _('Disabled') ]) : data.chanText(r.channel, null, data.widthOf(r.htmode)) || '-'
			])) : [ cui.note(s.late ? '…' : _('This router has no WiFi radios.')) ], { id: 'device.radios' })
		];
	}

	/* its sockets, with the colour of their speed, and what the colours mean */
	ports() {
		const s = this.snap, wan = (p) => p.role == 'wan' || p.device == s.uplink?.port, fibre = wans.connections(s).find((w) => /^pon\d/.test(w.device || w.passed?.pon || ''));
		const tile = (tone, label, icon, href) => E(href ? 'a' : 'span', { 'class': `u-port ${tone}`, 'href': href || null, 'role': href ? null : 'img', 'aria-label': label, 'data-tip': label }, [ icon ? data.icon(icon) : '' ]);
		const tones = [ [ 'fe', data.linkSpeed(100) ], [ 'ge', data.linkSpeed(1000) ], [ 'mg', _('Multi-gigabit') ], [ 'connected', _('Connected') ] ];
		const seen = new Set([ 'ge', ...s.ports.map((p) => data.portTone(p)) ]);

		return [
			E('div', { 'class': 'u-pmap', 'role': 'group', 'aria-label': _('Port map') }, [
				...s.ports.map((p) => tile(data.portTone(p), `${p.label}: ${state(p)}`, wan(p) ? 'globe' : null, `${L.url('admin/ports')}#port=${encodeURIComponent(p.device)}`)),
				fibre ? tile(fibre.up ? 'ge' : 'down', `${_('Fibre')}: ${fibre.up ? _('Connected') : _('Disconnected')}`, 'globe', L.url('admin/settings/internet')) : ''
			]),
			E('div', { 'class': 'u-legend' }, [
				...tones.filter(([ t ]) => seen.has(t)).map(([ t, l ]) => E('span', {}, [ E('i', { 'class': `u-port ${t}` }), l ])),
				E('span', {}, [ E('i', { 'class': 'u-port down' }), _('Disconnected') ]),
				E('span', {}, [ data.icon('globe'), _('Internet') ])
			])
		];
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
					E('td', {}, [ E('a', { 'class': 'u-name', 'href': `${L.url('admin/clients')}#client=${c.mac}` }, [ cui.client(c, 20), E('span', {}, [ c.display ]) ]) ]),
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
				...cui.kv([ [ _('Load Average'), (i.load || []).map((l) => (l / 65536).toFixed(2)).join(' / ') ], [ _('Uptime'), data.fmtDuration(i.uptime, { long: true }) ] ])
			], { id: 'device.stats' }),
			...this.wifi()
		];
	}

	/* what the system log of this start says: of the ports, or of who came and went */
	history() {
		const box = this.past ??= E('div', { 'class': 'u-plist' }, [ E('span', { 'class': 'u-muted' }, [ _('Loading…') ]) ]), s = this.snap;
		const more = () => E('a', { 'href': L.url('admin/status/logs/events') }, [ _('See All') ]);
		const draw = () => {
			const of = (e) => {
				const l = logwords.link(e), p = l && s.ports.find((x) => x.device == l.dev);

				if (this.hist == 'clients') {
					const mac = MACS.exec(e.msg)?.[1].toUpperCase(), c = mac && s.clients.find((x) => x.mac == mac), t = mac && logwords.tone(e) ? logwords.say(e, s) : null;

					return t ? { who: c ? c.display : mac.toLowerCase(), href: c ? `${L.url('admin/clients')}#client=${mac}` : null, text: t, tone: logwords.tone(e) } : null;
				}

				return p ? { who: p.label, href: `${L.url('admin/ports')}#port=${encodeURIComponent(p.device)}`, text: l.up ? _('Connected') : _('Disconnected'), tone: l.up ? 'up' : 'down' } : null;
			};
			const list = this.log.map((e) => { const v = of(e); return v && { ...v, t: e.t }; }).filter(Boolean).reverse().slice(0, EVENTS);

			dom.content(box, list.length ? E('ul', { 'class': 'u-plines' }, list.map((e) => E('li', {}, [
				E('div', {}, [ e.href ? E('a', { 'href': e.href }, [ e.who ]) : e.who, ': ', e.text ]), E('small', {}, [ data.fmtDateTime(e.t / 1000) ]) ])).concat(E('li', { 'class': 'u-muted' }, [
				list.length == 1 ? _('Showing 1 record.') : _('Showing %d records.').format(list.length), ' ', more() ])))
				: cui.note(this.hist == 'clients' ? _('Nobody came or went since the log begins.') : _('No port went up or down since the log begins.'), more()));
		};

		this.hist ??= 'device';
		if (!this.log || Date.now() - this.read > 30000) {
			this.read = Date.now();
			L.resolveDefault(fs.exec_direct('/sbin/logread'), '').then((text) => { this.log = String(text || '').split('\n').map((l) => cui.parseLog(l)).filter(Boolean); draw(); });
		}

		return cui.section(_('History'), [
			cui.cap([ { id: 'device', label: _('Device') }, { id: 'clients', label: _('Clients') } ], this.hist, (v) => { this.hist = v; if (this.log) draw(); }, 'u-cap-line'),
			box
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
					series: [ { label: _('Download'), cls: 'down', arrow: '↓' }, { label: _('Upload'), cls: 'up', arrow: '↑' } ],
					fmt: (v) => data.fmtRate(v),
					/* an access point transmits what its clients download */
					load: (range) => chart.rrd(data.rrdPath(host, w.ifname), range).then((d) => d && {
						times: d.times, values: [ 1, 0 ].map((k) => (d.cols[k] || []).map((v) => v == null ? null : v * 8)) })
				});

				box.appendChild(cui.card([ node ], 'u-cx-wcard'));
			});
		});

		return [ box ];
	}

	settings() {
		const box = E('div', {}, [ cui.section(null, [ E('span', { 'class': 'u-muted' }, [ _('Loading…') ]) ]) ]);

		L.require('cortex.deviceset').then((m) => dom.content(box, (this.form ??= new m.DeviceSettings({ redraw: () => this.panel.draw() })).render()));

		return [ box ];
	}
}

return baseclass.extend({ DevicePanel });
