'use strict';
'require view';
'require poll';
'require dom';
'require cortex.data as data';
'require cortex.ui as cui';

/*
 * Cortex client list: one row per MAC address the router knows about
 * (neighbour table, DHCP leases, Wi-Fi association lists), a filter panel
 * and a properties panel. Licensed to the public under the Apache License 2.0.
 */

const EXP_TIP = _('Estimate, not a measurement: wired clients are rated by their port link, Wi-Fi clients by signal strength.');

function ipKey(ip) {
	const m = String(ip || '').match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);

	return m ? ((+m[1] << 24) >>> 0) + (+m[2] << 16) + (+m[3] << 8) + (+m[4]) : String(ip || '');
}

function expTone(e) {
	return e == _('Excellent') || e == _('Good') ? 'u-ok' : e == _('Fair') ? 'u-warn' : e ? 'u-bad' : '';
}

function rate(v, cls, arrow) {
	return (v == null) ? null : E('span', { 'class': cls }, [ arrow ? E('span', { 'class': 'u-arrow' }, [ arrow ]) : '', data.fmtRate(v) ]);
}

/* Filter groups: [ id, title, value(client) ] */
const GROUPS = [
	[ 'status', _('Status'), (c) => c.online ? _('Online') : _('Offline') ],
	[ 'conn', _('Connection'), (c) => c.wireless ? _('WiFi') : _('Wired') ],
	[ 'net', _('Networks'), (c) => c.network ],
	[ 'port', _('Ports'), (c) => c.port ? c.via : null ],
	[ 'vendor', _('Vendors'), (c) => c.vendor ],
	[ 'speed', _('Link Speeds'), (c) => c.wireless ? null : c.tech ]
];

return view.extend({
	load() {
		return Promise.all([ data.useStyles(), data.load() ]).then((r) => r[1]);
	},

	render(snap) {
		this.snap = snap;
		this.query = '';
		this.filters = {};
		this.showLL = false;

		this.table = new cui.Table([
			{ key: 'online', title: '', cls: 'u-c-dot', fixed: true, phone: true, render: (c) => cui.dot(c.online ? 'ok' : '') },
			{ key: 'display', title: _('Name'), fixed: true, phone: true, cls: 'u-c-name', render: (c) => this.nameCell(c) },
			{ key: 'vendor', title: _('Vendor') },
			{ key: 'via', title: _('Connection') },
			{ key: 'network', title: _('Network') },
			{ key: 'ssid', title: _('WiFi'), value: (c) => c.wireless ? c.wireless.iface.ssid : null },
			{ key: 'experience', title: _('Experience'), tip: EXP_TIP, render: (c) => c.experience ? E('span', { 'class': expTone(c.experience) }, [ c.experience ]) : null },
			{ key: 'tech', title: _('Technology'), render: (c) => c.tech ? E('span', { 'class': c.wireless ? '' : 'u-ok' }, [ c.tech ]) : null },
			{ key: 'channel', title: _('Channel'), hidden: true, value: (c) => c.wireless ? c.wireless.iface.radio.channel : null },
			{ key: 'ip', title: _('IP Address'), value: (c) => ipKey(c.ip), render: (c) => c.ip || null },
			{ key: 'mac', title: _('MAC Address'), hidden: true, cls: 'u-mono' },
			{ key: 'activity', title: _('Activity'), phone: true, render: (c) => rate(c.activity, '') },
			{ key: 'down', title: _('Download'), render: (c) => rate(c.down, 'u-down', '↓') },
			{ key: 'up', title: _('Upload'), render: (c) => rate(c.up, 'u-up', '↑') },
			{ key: 'usage', title: _('Data Usage'), hidden: true, value: (c) => (c.rx_bytes != null) ? c.rx_bytes + c.tx_bytes : null, render: (c) => (c.rx_bytes != null) ? data.fmtBytes(c.rx_bytes + c.tx_bytes) : null },
			{ key: 'uptime', title: _('Uptime'), hidden: true, render: (c) => c.uptime ? data.fmtDuration(c.uptime) : null }
		], {
			id: 'clients',
			rowKey: 'mac',
			noun: _('Client Devices'),
			onclick: (c) => this.open(c.mac),
			empty: () => cui.empty('monitor-smartphone',
				this.query || Object.keys(this.filters).length ? _('No clients match the filters') : _('No clients yet'),
				this.query || Object.keys(this.filters).length ? null : _('Devices appear here once they talk to the router.'))
		});

		this.groupsBox = E('div');
		this.note = E('p', { 'class': 'u-tbl-note' });
		this.panel = new cui.Panel({ onclose: () => this.closed() });

		const phonebar = cui.side([
			cui.search(_('Search'), (q) => { this.query = q; this.draw(); }),
			this.groupsBox,
			cui.links([
				[ _('Clear Filters'), () => { this.filters = {}; this.draw(); }, false ],
				[ _('Customize Columns'), () => this.table.customize() ]
			])
		]);

		const root = E('div', { 'class': 'u-list' }, [
			phonebar,
			this.table.node,
			E('div', { 'class': 'u-tbl-bar' }, [ this.table.foot, this.note ])
		]);

		this.draw();

		const m = /client=([0-9A-Fa-f:]{17})/.exec(location.hash);

		if (m)
			window.setTimeout(() => this.open(m[1].toUpperCase()), 0);

		poll.add(() => data.load().then((s) => {
			this.snap = s;
			this.draw();

			if (this.panel.isOpen && this.table.selected)
				this.open(this.table.selected, true);
		}), 10);

		return root;
	},

	all() {
		return this.showLL ? this.snap.clients.concat(this.snap.llonly || []) : this.snap.clients;
	},

	nameCell(c) {
		return E('span', { 'class': 'u-name' }, [
			cui.glyph(c.kind),
			E('span', { 'class': 'u-name-t' }, [
				E('span', {}, [ c.display ]),
				E('span', { 'class': 'u-sub' }, [ [ c.via, c.ip ].filter(Boolean).join(' · ') ])
			]),
			c.gateway ? E('span', { 'class': 'u-chip info' }, [ _('Gateway') ]) : '',
			c.llonly ? E('span', { 'class': 'u-chip' }, [ _('IPv6 link-local only') ]) : ''
		]);
	},

	draw() {
		const all = this.all();
		const q = this.query;

		/* Group counts are taken over the search result, so they add up. */
		const searched = all.filter((c) => !q || [ c.display, c.name, c.ip, c.mac, c.via, c.vendor, c.network ]
			.concat(c.ipaddrs || [], c.ip6addrs || []).some((v) => v && String(v).toLowerCase().indexOf(q) >= 0));

		const rows = searched.filter((c) => GROUPS.every(([ id, , fn ]) => {
			const f = this.filters[id];

			return !f || !f.length || f.indexOf(fn(c)) >= 0;
		}));

		dom.content(this.groupsBox, GROUPS.map(([ id, title, fn ]) => {
			const counts = {};

			searched.forEach((c) => {
				const v = fn(c);
				if (v != null) counts[v] = (counts[v] || 0) + 1;
			});

			const keys = Object.keys(counts).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

			if (!keys.length)
				return '';

			return cui.group(`clients.${id}`, title, keys.map((k) => cui.check(k, counts[k], (this.filters[id] || []).indexOf(k) >= 0, (on) => {
				const f = (this.filters[id] || []).filter((x) => x != k);

				if (on) f.push(k);
				if (f.length) this.filters[id] = f; else delete this.filters[id];

				this.draw();
			})));
		}));

		this.table.update(rows);

		const ll = (this.snap.llonly || []).length;

		dom.content(this.note, ll ? [
			this.showLL
				? _('Showing %d neighbour(s) known only by an IPv6 link-local address.').format(ll)
				: _('%d neighbour(s) known only by an IPv6 link-local address (no IPv4, lease or name) are not counted as devices.').format(ll),
			' ',
			E('button', { 'class': 'u-link', 'type': 'button', 'click': () => { this.showLL = !this.showLL; this.draw(); } },
				[ this.showLL ? _('Hide') : _('Show') ])
		] : []);
	},

	open(mac, refresh) {
		const c = this.all().filter((x) => x.mac == mac)[0];

		if (!c) {
			this.panel.close();
			return;
		}

		this.table.select(mac);

		if (!refresh)
			history.replaceState(null, '', `#client=${mac}`);

		this.panel.open(c.display, [
			{ id: 'overview', icon: 'info', label: _('Overview'), render: () => this.overview(c) },
			{ id: 'insights', icon: 'chart-column', label: _('Insights'), render: () => this.insights(c) },
			{ id: 'settings', icon: 'settings', label: _('Settings'), render: () => this.settings(c) }
		], refresh ? this.panel.active : 'overview');
	},

	closed() {
		this.table.select(null);
		history.replaceState(null, '', location.pathname + location.search);
	},

	overview(c) {
		const w = c.wireless;
		const addrs = (list) => list && list.length ? E('span', { 'class': 'u-addrs' }, list.map((a) => E('span', {}, [ a ]))) : null;

		return [
			cui.card([
				E('div', { 'class': 'u-ident' }, [
					E('span', { 'class': `u-tile${c.online ? '' : ' off'}` }, [ cui.glyph(c.kind) ]),
					E('div', {}, [
						E('strong', {}, [ c.display ]),
						E('span', { 'class': 'u-muted u-mono' }, [ c.mac ]),
						E('span', {}, [
							c.via ? E('a', { 'href': w ? L.url('admin/network/wireless') : L.url('admin/ports') }, [ c.via ]) : '',
							c.tech ? E('span', { 'class': 'u-ok' }, [ ' ', c.tech ]) : ''
						])
					])
				])
			]),
			cui.card(cui.kv([
				[ _('Status'), E('span', {}, [ cui.dot(c.online ? 'ok' : ''), ' ', c.online ? _('Online') : _('Offline') ]) ],
				[ _('IP Address'), addrs(c.ipaddrs) ],
				[ _('IPv6 Address'), addrs(c.ip6addrs) ],
				[ _('Network'), c.network ],
				[ _('Hostname'), c.name ],
				[ _('Manufacturer'), c.vendor ],
				[ _('Experience'), c.experience ? E('span', { 'class': expTone(c.experience), 'data-tip': EXP_TIP }, [ c.experience ]) : null ],
				[ _('Signal'), w ? `${w.sta.signal} dBm${w.sta.noise ? ` (${_('noise')} ${w.sta.noise} dBm)` : ''}` : null ],
				[ _('Channel'), w ? [ w.iface.radio.band, w.iface.radio.channel ].filter(Boolean).join(' · ') : null ],
				[ _('Rate ↓/↑'), w ? `${data.fmtRate(c.rxrate)} / ${data.fmtRate(c.txrate)}` : null ],
				[ _('Uptime'), c.uptime ? data.fmtDuration(c.uptime) : null ],
				[ _('DHCP Lease'), c.lease ? (c.lease.expires > 0 ? `${_('expires in')} ${data.fmtDuration(c.lease.expires)}` : _('static / unlimited')) : null ]
			]))
		];
	},

	insights(c) {
		if (c.rx_bytes == null)
			return cui.card([ cui.empty('chart-column', _('No traffic data'),
				_('Per-client traffic comes from the bandwidth monitor (nlbwmon). It only counts traffic that leaves the local network.')) ]);

		return [
			cui.card([
				E('div', { 'class': 'u-pair' }, [
					E('div', {}, [ E('span', { 'class': 'u-muted' }, [ _('Download') ]), E('strong', { 'class': 'u-down' }, [ data.fmtBytes(c.rx_bytes) ]) ]),
					E('div', {}, [ E('span', { 'class': 'u-muted' }, [ _('Upload') ]), E('strong', { 'class': 'u-up' }, [ data.fmtBytes(c.tx_bytes) ]) ])
				])
			]),
			cui.card(cui.kv([
				[ _('Current Download'), c.down != null ? data.fmtRate(c.down) : null ],
				[ _('Current Upload'), c.up != null ? data.fmtRate(c.up) : null ],
				[ _('Connections'), c.conns != null ? String(c.conns) : null ],
				[ _('Period'), _('Current bandwidth monitor period') ]
			]))
		];
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null,

	settings(c) {
		return cui.card([
			E('a', { 'class': 'btn u-wide', 'href': L.url('admin/network/dhcp') }, [ _('DHCP Settings') ])
		]);
	}
});
