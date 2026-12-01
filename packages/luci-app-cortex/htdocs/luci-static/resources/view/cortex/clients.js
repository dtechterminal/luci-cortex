'use strict';
'require view';
'require dom';
'require uci';
'require ui';
'require cortex.data as data';
'require cortex.ui as cui';
'require rpc';
'require cortex.chart as chart';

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

const CLASS_NAME = {
	phone: _('Phone'), tablet: _('Tablet'), laptop: _('Laptop'), desktop: _('Desktop'), tv: _('TV'), streaming: _('Streaming'),
	speaker: _('Speaker'), console: _('Game Console'), printer: _('Printer'), camera: _('Camera'), iot: _('Smart Home'),
	watch: _('Watch'), server: _('Server'), network: _('Network Device')
};

const callHistory = rpc.declare({ object: 'cortex.clientid', method: 'history', params: [ 'mac', 'range' ] });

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
			{ key: 'display', title: _('Name'), fixed: true, phone: true, action: true, cls: 'u-c-name u-c-client-name', render: (c) => this.nameCell(c) },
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
			onclick: (c) => this.selectClient(c.mac),
			noData: [ _('No clients yet'), _('Devices appear here once they talk to the router.') ]
		});

		this.groupsBox = E('div');
		this.note = E('p', { 'class': 'u-tbl-note' });
		this.panel = new cui.Panel({ onclose: () => this.closed() });
		const search = cui.search(_('Search'), (q) => { this.query = q; this.draw(); });

		const phonebar = cui.side([
			search,
			this.groupsBox,
			cui.links([
				[ _('Clear Filters'), () => {
					search.querySelector('input').value = '';
					this.query = '';
					this.filters = {};
					this.draw();
				} ],
				[ _('Customize Columns'), () => this.table.customize() ]
			])
		]);

		const root = E('div', { 'class': 'u-list' }, [
			phonebar,
			this.table.node,
			E('div', { 'class': 'u-tbl-bar' }, [ this.table.foot, this.note ])
		]);

		this.draw();

		const syncPanel = () => {
			const mac = /(?:^#|&)client=([0-9A-Fa-f:]{17})(?:&|$)/.exec(location.hash)?.[1];
			if (mac)
				this.open(mac.toUpperCase());
			else
				this.panel.close();
		};
		window.addEventListener('hashchange', syncPanel);
		window.setTimeout(syncPanel, 0);

		data.poll(() => data.load().then((s) => {
			this.snap = s;
			this.draw();

			/* The Settings tab holds inputs; do not redraw under the user. */
			if (this.panel.isOpen && this.table.selected && this.panel.active != 'settings')
				this.open(this.table.selected, true);
		}), 10);

		return root;
	},

	all() {
		return this.showLL ? this.snap.clients.concat(this.snap.llonly || []) : this.snap.clients;
	},

	nameCell(c) {
		const detail = [ c.gateway ? _('Gateway') : '', c.llonly ? _('IPv6 link-local only') : '' ].filter(Boolean).join(' · ');
		return E('span', { 'class': 'u-name', 'title': detail || null }, [
			cui.glyph(c.kind),
			E('span', { 'class': 'u-name-t' }, [
				E('span', {}, [ c.display ]),
				E('span', { 'class': 'u-sub' }, [ [ c.via, c.ip ].filter(Boolean).join(' · ') ])
			])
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

		this.table.update(rows, q || Object.keys(this.filters).length);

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

	selectClient(mac) {
		const hash = `#client=${mac}`;
		if (this.panel.isOpen)
			history.replaceState(history.state, '', hash);
		else
			history.pushState({ ...history.state, cortexClientPanel: true }, '', hash);
		this.open(mac);
	},

	open(mac, refresh) {
		const c = this.snap.clients.concat(this.snap.llonly || []).find((client) => client.mac == mac);

		if (!c) {
			this.panel.close();
			return;
		}

		this.table.select(mac);

		this.panel.open(c.display, [
			{ id: 'overview', icon: 'info', label: _('Overview'), render: () => this.overview(c) },
			{ id: 'insights', icon: 'chart-column', label: _('Insights'), render: () => this.insights(c) },
			{ id: 'settings', icon: 'settings', label: _('Settings'), render: () => this.settings(c) }
		], refresh ? this.panel.active : 'overview');
	},

	closed() {
		this.table.select(null);
		if (history.state?.cortexClientPanel)
			history.back();
		else if (location.hash.startsWith('#client='))
			history.replaceState(history.state, '', location.pathname + location.search);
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
				[ _('Hostname'), c.hostname || c.ident?.fqdn ],
				[ _('Manufacturer'), c.vendor ],
				[ _('Model'), c.model ],
				[ _('Operating System'), c.os ],
				[ _('Experience'), c.experience ? E('span', { 'class': expTone(c.experience), 'data-tip': EXP_TIP }, [ c.experience ]) : null ],
				[ _('Signal'), w ? `${w.sta.signal} dBm${w.sta.noise ? ` (${_('noise')} ${w.sta.noise} dBm)` : ''}` : null ],
				[ _('Channel'), w ? [ w.iface.radio.band, w.iface.radio.channel ].filter(Boolean).join(' · ') : null ],
				[ _('Rate ↓/↑'), w ? `${data.fmtRate(c.rxrate)} / ${data.fmtRate(c.txrate)}` : null ],
				[ _('Uptime'), c.uptime ? data.fmtDuration(c.uptime) : null ],
				[ _('DHCP Lease'), c.lease ? (c.lease.expires > 0 ? `${_('expires in')} ${data.fmtDuration(c.lease.expires)}` : _('static / unlimited')) : null ]
			]))
		];
	},

	/* per-client traffic history (cortex.clientid, 1 h / 24 h in RAM), kept per client */
	history(c) {
		this.charts ??= {};

		let node = this.charts[c.mac];

		if (node) {
			node.resume();
			return node;
		}

		node = this.charts[c.mac] = chart.card({
			title: _('Traffic'), key: 'client', poll: 60, height: 160, ranges: [ '1h', '1d' ],
			series: [ { label: _('Download'), cls: 'down', arrow: '↓' }, { label: _('Upload'), cls: 'up', arrow: '↑' } ],
			fmt: (v) => data.fmtRate(v),
			empty: [ _('Needs More Data'), _('Sampled once a minute from the bandwidth monitor (nlbwmon), which only counts traffic routed through this router.') ],
			load: (range) => L.resolveDefault(callHistory(c.mac, range), null).then((h) => {
				if (!h || h.start == null || !Array.isArray(h.rx))
					return null;

				const n = h.rx.length;
				const span = (i) => (i == n - 1 && h.span > 0 && h.span < h.step) ? h.span : h.step;
				const rate = (a) => a.map((v, i) => v == null ? null : v * 8 / span(i));

				return {
					times: h.rx.map((v, i) => (h.start + i * h.step + span(i)) * 1000),
					values: [ rate(h.rx), rate(h.tx) ]
				};
			})
		});

		return node;
	},

	insights(c) {
		if (c.rx_bytes == null && !c.mac)
			return cui.card([ cui.empty('chart-column', _('No traffic data'),
				_('Per-client traffic comes from the bandwidth monitor (nlbwmon). It only counts traffic that leaves the local network.')) ]);

		return [
			cui.card([ this.history(c) ]),
			c.rx_bytes == null ? '' : cui.card([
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

	/*
	 * Client actions. Fixed IP and block are staged as ordinary UCI changes
	 * (dhcp host / firewall rule) and take effect through LuCI's Unsaved
	 * Changes -> Save & Apply, with its rollback; disconnect is immediate.
	 */
	settings(c) {
		const box = E('div', { 'class': 'u-acts' }, [ E('span', { 'class': 'u-muted' }, [ _('Loading…') ]) ]);

		Promise.all([ uci.load('dhcp'), uci.load('firewall') ]).then(() => dom.content(box, this.actions(c)), (e) =>
			dom.content(box, E('span', { 'class': 'u-bad' }, [ e.message ])));

		return [
			cui.card(this.identity(c)),
			cui.card([ box ]),
			cui.card([ E('a', { 'class': 'btn u-wide', 'href': L.url('admin/network/dhcp') }, [ _('DHCP Settings') ]) ])
		];
	},

	/* Name and icon (cortex-clientid alias), saved straight away. */
	identity(c) {
		if (!this.snap.identify)
			return [ E('div', { 'class': 'u-card-t' }, [ _('Name & Icon') ]),
				E('p', { 'class': 'u-muted' }, [ _('Install the cortex-clientid package to name devices and choose their icons.') ]) ];

		const alias = c.ident?.name_source == 'alias';
		const msg = this.idMsg || [ '', '' ];
		const status = E('div', { 'class': `u-acts-msg ${msg[1]}` }, [ msg[0] ]);
		let pick = alias ? (c.ident?.icon || c.ident?.class) : null;
		const nameIn = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'maxlength': 64, 'value': alias ? c.name : '',
			'placeholder': c.display, 'aria-label': _('Name') });
		const grid = E('div', { 'class': 'u-icons', 'role': 'radiogroup', 'aria-label': _('Icon') }, data.classes.map((k) => E('button', {
			'type': 'button', 'role': 'radio', 'data-k': k, 'data-tip': CLASS_NAME[k], 'aria-label': CLASS_NAME[k], 'aria-checked': String(pick ? k == pick : data.classGlyph(k) == c.kind),
			'click': (ev) => {
				pick = k;
				grid.querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b === ev.currentTarget)));
			}
		}, [ cui.glyph(data.classGlyph(k)) ])));

		this.idMsg = null;

		const done = (text) => () => {
			this.idMsg = [ text, 'u-ok' ];

			return data.load().then((s) => { this.snap = s; this.draw(); this.open(c.mac, true); });
		};
		const fail = (e) => { dom.content(status, e.message || String(e)); status.className = 'u-acts-msg u-bad'; };

		return [
			E('div', { 'class': 'u-card-t' }, [ _('Name & Icon') ]),
			E('div', { 'class': 'u-acts-row' }, [ nameIn ]),
			grid,
			E('div', { 'class': 'u-acts-row u-mt8' }, [
				E('button', { 'class': 'btn cbi-button-positive', 'click': () =>
					data.setAlias(c.mac, nameIn.value, pick).then(done(_('Saved.')), fail) }, [ _('Save') ]),
				alias ? E('button', { 'class': 'btn', 'click': () =>
					data.setAlias(c.mac, '', null).then(done(_('Detected name and icon restored.')), fail) }, [ _('Use detected') ]) : ''
			]),
			status
		];
	},

	actions(c) {
		const hasMac = (sec, key) => L.toArray(sec[key]).join(' ').toUpperCase().split(/\s+/).indexOf(c.mac) >= 0;
		const host = uci.sections('dhcp', 'host').filter((h) => hasMac(h, 'mac'))[0];
		const rule = uci.sections('firewall', 'rule').filter((r) => hasMac(r, 'src_mac') && /^(REJECT|DROP)$/.test(r.target) && r.enabled != '0')[0];
		const synthetic = c.mac == '00:00:00:00:00:00';
		const ipIn = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'value': host?.ip || c.ip || '', 'placeholder': '192.168.1.100', 'aria-label': _('Fixed IP Address') });
		const msg = this.actMsg || [ '', '' ];
		const status = E('div', { 'class': `u-acts-msg ${msg[1]}` }, [ msg[0] ]);

		this.actMsg = null;

		/* Redraw the tab so it reflects the staged state, keeping the message. */
		const stage = (what) => uci.save().then(() => ui.changes.init()).then(() => {
			this.actMsg = [ `${what} ${_('Review and apply it under Unsaved Changes.')}`, 'u-ok' ];
			this.panel.draw();
		}, (e) => { dom.content(status, e.message); status.className = 'u-acts-msg u-bad'; });

		const saveIp = () => {
			const ip = ipIn.value.trim();

			if (!/^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(ip)) {
				dom.content(status, _('Enter a valid IPv4 address.'));
				status.className = 'u-acts-msg u-bad';
				return;
			}

			const taken = uci.sections('dhcp', 'host').filter((h) => h.ip == ip && h !== host)[0];

			if (taken) {
				dom.content(status, _('%s is already reserved for another device.').format(ip));
				status.className = 'u-acts-msg u-bad';
				return;
			}

			const sid = host ? host['.name'] : uci.add('dhcp', 'host');

			if (!host) {
				const name = String(c.hostname || c.name || '').replace(/[^A-Za-z0-9-]/g, '-').replace(/^-+|-+$/g, '');

				if (name) uci.set('dhcp', sid, 'name', name);
				uci.set('dhcp', sid, 'mac', c.mac);
			}

			uci.set('dhcp', sid, 'ip', ip);

			return stage(_('Fixed IP %s staged.').format(ip));
		};

		const block = () => ui.showModal(_('Block %s?').format(c.display), [
			E('p', {}, [ _('Adds a firewall rule that rejects traffic this device sends through the router (MAC %s).').format(c.mac) ]),
			E('p', { 'class': 'u-muted' }, [ _('If this is the device you are using, you will lose access once the change is applied.') ]),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]), ' ',
				E('button', { 'class': 'btn cbi-button-negative important', 'click': () => {
					const sid = uci.add('firewall', 'rule');

					uci.set('firewall', sid, 'name', `Block ${String(c.display).slice(0, 40)}`);
					uci.set('firewall', sid, 'src', '*');
					uci.set('firewall', sid, 'src_mac', c.mac);
					uci.set('firewall', sid, 'dest', '*');
					uci.set('firewall', sid, 'target', 'REJECT');
					ui.hideModal();

					return stage(_('Block rule staged.'));
				} }, [ _('Block') ])
			])
		]);

		const kick = () => ui.showModal(_('Disconnect %s?').format(c.display), [
			E('p', {}, [ _('The device is disconnected from %s now. It may reconnect straight away.').format(c.wireless.iface.ssid || c.wireless.iface.ifname) ]),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]), ' ',
				E('button', { 'class': 'btn cbi-button-negative important', 'click': () => {
					ui.hideModal();

					return data.kick(c.wireless.iface.ifname, c.mac).then(() => {
						dom.content(status, _('Disconnected.'));
						status.className = 'u-acts-msg u-ok';
					}, (e) => { dom.content(status, e.message); status.className = 'u-acts-msg u-bad'; });
				} }, [ _('Disconnect') ])
			])
		]);

		const protectedWhy = c.gateway ? _('This is the upstream gateway.') : synthetic ? _('Not a real device.') : null;

		return [
			E('div', { 'class': 'u-card-t' }, [ _('Fixed IP Address') ]),
			host ? E('p', { 'class': 'u-muted' }, [ _('Reserved: %s').format(host.ip || '-') ]) : '',
			E('div', { 'class': 'u-acts-row' }, [
				ipIn,
				E('button', { 'class': 'btn', 'disabled': protectedWhy ? '' : null, 'click': saveIp }, [ host ? _('Update') : _('Reserve') ])
			]),
			host ? E('button', { 'class': 'u-link', 'click': () => { uci.remove('dhcp', host['.name']); return stage(_('Reservation removal staged.')); } }, [ _('Remove reservation') ]) : '',
			E('div', { 'class': 'u-card-t u-mt' }, [ _('Access') ]),
			rule ?
				E('div', { 'class': 'u-acts-row' }, [ E('span', { 'class': 'u-bad' }, [ _('Blocked') ]),
					E('button', { 'class': 'btn', 'click': () => { uci.remove('firewall', rule['.name']); return stage(_('Unblock staged.')); } }, [ _('Unblock') ]) ]) :
				E('button', { 'class': 'btn u-wide u-danger', 'disabled': protectedWhy ? '' : null, 'data-tip': protectedWhy, 'click': block }, [ _('Block') ]),
			E('button', { 'class': 'btn u-wide u-mt8', 'disabled': c.wireless && !protectedWhy ? null : '', 'click': kick,
				'data-tip': c.wireless ? protectedWhy : _('Only Wi-Fi clients can be disconnected.') }, [ _('Disconnect') ]),
			status
		];
	}
});
