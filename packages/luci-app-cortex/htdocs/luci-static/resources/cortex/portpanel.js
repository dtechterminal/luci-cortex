'use strict';
'require baseclass';
'require cortex.dom as dom';
'require cortex.data as data';
'require cortex.ui as cui';
'require cortex.chart as chart';
'require cortex.vlanui as vui';
'require cortex.pastlog as pastlog';
'require cortex.wans as wans';
'require cortex.e as E';

/*
 * The side panel of a port: its networks (Settings), and what it does and did
 * (Stats). Ports loads it when somebody opens a port. Licensed to the public
 * under the Apache License 2.0.
 */

/* host: { know() -> { snap, isp, isps }, port(dev), rate(dev) -> [ down, up ] in bit/s,
   connection(port) -> node, level(score) -> [ , word, class ], errors(port), moved(dev, tab), closed(), saved() } */
class PortPanel {
	constructor(host) {
		Object.assign(this, { host, forms: {}, charts: {}, logs: {} });
		this.panel = new cui.Panel({
			onclose: () => { this.dev = null; host.closed(); },
			ontab: (tab) => { host.moved(this.dev, tab); this.title(tab); }
		});
	}

	get isOpen() { return this.panel.isOpen; }
	close() { this.panel.close(); }

	title(tab) {
		const p = this.host.port(this.dev);

		if (p) this.panel.title.textContent = (tab == 'settings' ? _('%s Settings') : _('%s Stats')).format(p.label);
	}

	open(dev, tab, refresh) {
		const p = this.host.port(dev);

		if (!p)
			return this.close();

		this.dev = dev;
		this.panel.open(p.label, [
			{ id: 'settings', icon: 'settings', label: _('Settings'), render: () => this.settings(this.host.port(dev) ?? p) },
			{ id: 'overview', icon: 'chart-column', label: _('Stats'), render: () => this.stats(this.host.port(dev) ?? p) }
		], refresh ? this.panel.active : tab == 'overview' ? 'overview' : 'settings');
		this.title(this.panel.active);
	}

	/* newer data; the Settings tab holds inputs, which stay as they are */
	refresh() {
		if (this.isOpen && this.panel.active != 'settings')
			this.open(this.dev, null, true);
	}

	/* -- Settings: what can be set about a port of this router is its networks -- */

	settings(p) {
		const inter = wans.at(p, this.host.know().snap);

		return [
			cui.section(null, cui.kv([
				[ _('Name'), p.label ],
				[ _('Port State'), p.up ? _('Active') : _('Not Connected') ],
				[ _('Operation'), p.role == 'wan' ? _('Internet') : _('Switching') ]
			])),
			inter ? cui.section(_('Internet'), [
				cui.note(_('This port brings in %s. It is set under Internet.').format(wans.name(inter, this.host.know()))),
				E('a', { 'class': 'btn u-pact', 'href': L.url('admin/settings/internet') }, [ _('Internet Settings') ])
			]) : this.forms[p.device] ??= cui.section(null, [ vui.portForm({ port: p.device, snap: this.host.know().snap, saved: () => this.host.saved() }) ]),
			cui.section(_('Advanced'), [ cui.note(_('Interface and device options for this port are in Advanced (LuCI).')),
				E('div', { 'class': 'u-actions u-pshown' }, [
					E('a', { 'class': 'btn u-pact', 'href': L.url('admin/network/network') }, [ _('Interfaces') ]),
					E('a', { 'class': 'btn u-pact', 'href': `${L.url('admin/network/network')}#devices` }, [ _('Devices') ])
				]) ])
		];
	}

	/* -- Stats -- */

	stats(p) {
		const s = this.host.know().snap, st = p.stats || {}, r = this.host.rate(p.device), macs = p.clients.map((c) => c.mac);
		const log = this.logs[p.device] ??= new pastlog.PastLog(), more = E('div', { 'class': 'u-contents' }), two = (a, b) => `${a ?? 0} / ${b ?? 0}`;
		const duplex = { full: _('Full Duplex'), half: _('Half Duplex') }[p.duplex] ?? p.duplex;

		log.show((e) => log.port(e, s, p.device) ?? (macs.length ? log.client(e, s, macs) : null), _('Nothing happened on this port since the log begins.'));

		/* what only the driver says */
		if (!p.fibre)
			data.devStatus(p.device).then((ds) => ds && dom.content(more, cui.kv([
				[ _('Auto Negotiation'), ds.autoneg == null ? null : ds.autoneg ? _('On') : _('Off') ],
				[ _('Flow Control'), data.pausing(ds) == null ? null : data.pausing(ds) ? _('On') : _('Off') ]
			])));

		return [
			cui.section(null, [
				...cui.kv([
					[ _('Status'), p.up ? _('Active') : _('Not Connected') ],
					[ _('Connection'), this.host.connection(p) ],
					[ _('Native VLAN'), p.vlan?.native ],
					[ _('Tagged VLANs'), p.vlan?.tagged ],
					[ _('Speed'), p.up && p.speed ? E('span', { 'class': 'u-ok' }, [ data.linkSpeed(p.speed) ]) : null ],
					[ _('Duplex'), p.up ? duplex : null ],
					[ _('Connected Since'), p.up && p.sound?.up ? data.fmtDateTime(p.sound.up) : null ]
				]),
				more,
				...cui.kv([
					[ _('Download'), r && p.up ? E('span', { 'class': 'u-down' }, [ '↓ ', data.fmtRate(r[0]) ]) : '-' ],
					[ _('Upload'), r && p.up ? E('span', { 'class': 'u-up' }, [ '↑ ', data.fmtRate(r[1]) ]) : '-' ]
				])
			]),
			p.clients.length > 1 ? cui.section(_('Connected'), p.clients.map((c) => E('a', { 'class': 'u-kv u-row-link', 'href': data.clientUrl(c.mac) }, [
				E('span', { 'class': 'u-name' }, [ cui.client(c, 16), c.display ]), E('span', {}, [ c.ip || c.mac ]) ])), { id: 'port.clients' }) : '',
			this.sound(p),
			this.history(p),
			cui.section(_('Activity Log'), [ log.node ], { id: 'port.log' }),
			cui.section(_('Counters'), cui.kv([
				[ _('Download'), data.fmtBytes(p.role == 'wan' ? st.rx_bytes : st.tx_bytes) ],
				[ _('Upload'), data.fmtBytes(p.role == 'wan' ? st.tx_bytes : st.rx_bytes) ],
				[ _('Packets Sent / Received'), two(st.tx_packets, st.rx_packets) ],
				[ _('Errors Sent / Received'), two(st.tx_errors, p.sound?.total ?? st.rx_errors) ],
				[ _('Drops Sent / Received'), two(st.tx_dropped, st.rx_dropped) ]
			]), { id: 'port.stats', open: false })
		];
	}

	/* its last 24 hours: 0 is a link as it should be */
	sound(p) {
		const s = p.sound, word = (n) => { const l = this.host.level(n); return E('span', { 'class': l[2] }, [ l[1] ]); };
		const how = (n, one, many) => n == 1 ? one : many.format(data.fmtCount(n));

		return !s ? '' : cui.section(_('24h Anomaly Score'), [
			...cui.kv([ [ _('Cable'), word(s.cable) ], [ _('Link Stability'), word(s.link) ] ]),
			cui.note([ how(s.errors, _('1 damaged packet arrived'), _('%s damaged packets arrived')), how(s.downs, _('the link went down once'), _('the link went down %s times')) ].join(', ') +
				`${_(' since %s.').format(data.fmtDateTime(s.since))} ${s.cable >= 40 ? _('Try another cable or port.') : s.link >= 20 ? _('A computer that goes to sleep does this too. If it does not sleep, try another cable or port.') : ''}`)
		], { extra: E('span', { 'class': this.host.level(s.score)[2] }, [ ` ${s.score}` ]) });
	}

	/* its traffic (collectd), kept across refreshes */
	history(p) {
		const host = this.host.know().snap?.board?.hostname, wan = p.role == 'wan';

		if (!host)
			return '';
		if (this.charts[p.device])
			this.charts[p.device].resume();

		return cui.section(null, [ this.charts[p.device] ??= chart.card({
			title: _('Throughput'), key: 'port', poll: 60, height: 160,
			series: chart.UPDOWN,
			fmt: (v) => data.fmtRate(v),
			empty: [ _('Needs More Data'), _('The statistics service looks at each port once a minute. A power cut clears what it has.') ],
			load: (range) => chart.rrd(data.rrdPath(host, p.device), range).then((d) => {
				if (!d) return null;

				/* a LAN port transmits what its client downloads */
				const [ rx, tx ] = [ 0, 1 ].map((i) => (d.cols[i] || []).map((v) => v == null ? null : v * 8));

				return { times: d.times, values: wan ? [ rx, tx ] : [ tx, rx ] };
			})
		}) ], { cls: 'u-psec-chart' });
	}
}

return baseclass.extend({ PortPanel });
