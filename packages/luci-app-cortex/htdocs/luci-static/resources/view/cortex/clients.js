'use strict';
'require view';
'require poll';
'require dom';
'require ui';
'require cortex.data as data';

/*
 * Cortex client list: every host the router knows about (neighbour table,
 * DHCP leases, Wi-Fi association lists), with a filter bar and a details
 * panel. Licensed to the public under the Apache License 2.0.
 */

const COLS = [
	{ key: 'display', title: _('Name') },
	{ key: 'via', title: _('Connection'), cls: 'hide-xs' },
	{ key: 'ip', title: _('IP address'), cls: 'cx-mono hide-xs' },
	{ key: 'mac', title: _('MAC address'), cls: 'cx-mono hide-sm' },
	{ key: 'signal', title: _('Signal'), cls: 'hide-sm' },
	{ key: 'rxrate', title: _('Rate ↓/↑'), cls: 'hide-sm' },
	{ key: 'rxbytes', title: _('Data ↓/↑'), cls: 'hide-sm' },
	{ key: 'uptime', title: _('Connected'), cls: 'hide-sm' }
];

function addrList(addrs) {
	if (!addrs.length)
		return null;

	return E('span', { 'class': 'cx-addrs' }, addrs.map((a) => E('span', {}, [
		a, /^fe80:/i.test(a) ? E('span', { 'class': 'cx-muted' }, [ ` (${_('link-local')})` ]) : ''
	])));
}

function ipKey(ip) {
	const m = String(ip || '').match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);

	return m ? ((+m[1] << 24) >>> 0) + (+m[2] << 16) + (+m[3] << 8) + (+m[4]) : String(ip || '');
}

return view.extend({
	load() {
		data.useStyles();

		return data.load();
	},

	render(snap) {
		this.snap = snap;
		this.filter = 'all';
		this.query = '';
		this.sort = { key: null, dir: 1 };
		this.selected = null;
		this.showLL = false;

		this.count = E('span', { 'class': 'cx-count' });
		this.body = E('div', { 'class': 'cx-card cx-table-card' });
		this.note = E('p', { 'class': 'cx-note' });
		this.drawer = E('aside', { 'class': 'cx-drawer', 'aria-hidden': 'true' });
		this.scrim = E('div', { 'class': 'cx-drawer-scrim', 'click': () => this.close() });

		const search = E('input', {
			'type': 'search',
			'class': 'cx-search',
			'placeholder': _('Search name, IP or MAC'),
			'input': (ev) => { this.query = ev.target.value.trim().toLowerCase(); this.draw(); }
		});

		const seg = E('div', { 'class': 'cx-seg', 'role': 'tablist' }, [
			[ 'all', _('All') ], [ 'wired', _('Wired') ], [ 'wifi', _('Wi-Fi') ], [ 'offline', _('Offline') ]
		].map(([ k, t ]) => E('button', {
			'type': 'button',
			'class': k == 'all' ? 'active' : '',
			'data-k': k,
			'click': (ev) => {
				this.filter = k;
				seg.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === ev.currentTarget));
				this.draw();
			}
		}, [ t ])));

		document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') this.close(); });

		this.draw();

		poll.add(() => data.load().then((s) => {
			this.snap = s;
			this.draw();

			if (this.selected)
				this.open(this.selected, true);
		}), 10);

		return E('div', { 'class': 'cx-app cx-clients' }, [
			E('div', { 'class': 'cx-page-head' }, [
				E('h2', { 'class': 'cx-page-title' }, [ _('Clients'), this.count ]),
				E('div', { 'class': 'cx-toolbar' }, [ seg, search ])
			]),
			this.body,
			this.note,
			this.scrim,
			this.drawer
		]);
	},

	all() {
		return this.showLL ? this.snap.clients.concat(this.snap.llonly || []) : this.snap.clients;
	},

	rows() {
		const q = this.query;
		let list = this.all().filter((c) => {
			switch (this.filter) {
			case 'wired': if (!c.online || c.wireless) return false; break;
			case 'wifi': if (!c.wireless) return false; break;
			case 'offline': if (c.online) return false; break;
			default: if (!c.online) return false;
			}

			return !q || [ c.display, c.name, c.ip, c.mac, c.via ].concat(c.ipaddrs, c.ip6addrs)
				.some((v) => v && String(v).toLowerCase().indexOf(q) >= 0);
		});

		if (this.sort.key) {
			const k = this.sort.key, d = this.sort.dir;
			const val = (c) => (k == 'ip') ? ipKey(c.ip) : (c[k] ?? '');

			list = list.slice().sort((a, b) => {
				const x = val(a), y = val(b);

				return d * ((typeof x == 'number' && typeof y == 'number') ? x - y :
					String(x).localeCompare(String(y), undefined, { numeric: true }));
			});
		}

		return list;
	},

	draw() {
		const list = this.rows();
		const online = this.snap.clients.filter((c) => c.online).length;

		dom.content(this.count, [ String(online) ]);

		const ll = (this.snap.llonly || []).length;

		dom.content(this.note, ll ? [
			this.showLL
				? _('Showing %d neighbour(s) known only by an IPv6 link-local address.').format(ll)
				: _('%d neighbour(s) known only by an IPv6 link-local address (no IPv4, lease or name) are not counted as devices.').format(ll),
			' ',
			E('button', { 'class': 'cx-link-btn', 'type': 'button', 'click': () => { this.showLL = !this.showLL; this.draw(); } },
				[ this.showLL ? _('Hide') : _('Show') ])
		] : []);

		if (!list.length) {
			dom.content(this.body, E('div', { 'class': 'cx-empty' }, [
				data.icon('users', 'cx-icon cx-empty-icon'),
				E('p', {}, [ this.query ? _('No clients match the search.') :
					this.filter == 'wifi' ? _('No wireless clients are associated.') :
					this.filter == 'offline' ? _('No offline clients with an active lease.') :
					_('No clients seen yet.') ])
			]));

			return;
		}

		const head = E('tr', {}, COLS.map((c) => E('th', {
			'class': `${(c.cls || '').replace('cx-mono', '')} sortable ${this.sort.key == c.key ? (this.sort.dir > 0 ? 'asc' : 'desc') : ''}`,
			'click': () => {
				this.sort = { key: c.key, dir: (this.sort.key == c.key) ? -this.sort.dir : 1 };
				this.draw();
			}
		}, [ c.title ])));

		dom.content(this.body, E('table', { 'class': 'cx-table cx-table-click' }, [
			E('thead', {}, head),
			E('tbody', {}, list.map((c) => E('tr', {
				'class': (this.selected == c.mac) ? 'selected' : '',
				'click': () => this.open(c.mac)
			}, [
				E('td', {}, [ E('span', { 'class': 'cx-client' }, [
					E('span', { 'class': `cx-avatar ${c.wireless ? 'w' : ''} ${c.online ? '' : 'off'}` }, [ data.icon(c.kind) ]),
					E('span', { 'class': 'cx-client-name' }, [
						E('span', {}, [ c.display ]),
						c.gateway ? E('span', { 'class': 'cx-pill info' }, [ _('Gateway') ]) : '',
						c.llonly ? E('span', { 'class': 'cx-pill idle' }, [ _('IPv6 link-local only') ]) : '',
						E('span', { 'class': 'cx-client-sub' }, [ [ c.via, c.ip ].filter(Boolean).join(' · ') ])
					])
				]) ]),
				E('td', { 'class': 'hide-xs' }, [ E('span', { 'class': 'cx-via' }, [ data.icon(c.wireless ? 'wifi' : 'cable'), c.via ]) ]),
				E('td', { 'class': 'cx-mono hide-xs' }, [ c.ip || '—' ]),
				E('td', { 'class': 'cx-mono hide-sm' }, [ c.mac ]),
				E('td', { 'class': 'hide-sm' }, [ c.wireless ? E('span', { 'class': 'cx-sig' }, [ data.signalBars(c.signal), `${c.signal} dBm` ]) : this.dash() ]),
				E('td', { 'class': 'hide-sm' }, [ c.wireless ? `${data.fmtRate(c.rxrate)} / ${data.fmtRate(c.txrate)}` : this.dash() ]),
				E('td', { 'class': 'hide-sm' }, [ c.wireless ? `${data.fmtBytes(c.rxbytes)} / ${data.fmtBytes(c.txbytes)}` : this.dash() ]),
				E('td', { 'class': 'hide-sm' }, [ c.uptime ? data.fmtDuration(c.uptime) :
					(c.lease && c.lease.expires > 0) ? E('span', { 'class': 'cx-muted', 'title': _('DHCP lease expires in') }, [ data.fmtDuration(c.lease.expires) ]) : this.dash() ])
			])))
		]));
	},

	dash() {
		return E('span', { 'class': 'cx-muted' }, [ '—' ]);
	},

	open(mac, refresh) {
		const c = this.all().filter((x) => x.mac == mac)[0];

		if (!c) {
			this.close();
			return;
		}

		this.selected = mac;

		const w = c.wireless;
		const rows = [
			[ _('Status'), c.online ? E('span', { 'class': 'cx-pill ok' }, [ _('Online') ]) : E('span', { 'class': 'cx-pill idle' }, [ _('Offline') ]) ],
			[ _('Hostname'), c.name ],
			[ _('IPv4 address'), addrList(c.ipaddrs) ],
			[ _('IPv6 address'), addrList(c.ip6addrs) ],
			[ _('MAC address'), c.mac ],
			[ _('Connection'), w ? _('Wireless') : _('Wired') ],
			[ w ? _('Network') : _('Port'), w ? (w.iface.ssid || w.iface.ifname) : (c.port ? `${c.via} (${c.port})` : null) ],
			[ _('Band'), w ? [ w.iface.radio.band, w.iface.radio.channel ? `${_('Channel')} ${w.iface.radio.channel}` : null ].filter(Boolean).join(' · ') : null ],
			[ _('Signal'), w ? `${w.sta.signal} dBm${w.sta.noise ? ` (${_('noise')} ${w.sta.noise} dBm)` : ''}` : null ],
			[ _('Rate ↓/↑'), w ? `${data.fmtRate(c.rxrate)} / ${data.fmtRate(c.txrate)}` : null ],
			[ _('Data ↓/↑'), w ? `${data.fmtBytes(c.rxbytes)} / ${data.fmtBytes(c.txbytes)}` : null ],
			[ _('Connected for'), w ? data.fmtDuration(w.sta.connected_time) : null ],
			[ _('DHCP lease'), c.lease ? (c.lease.expires > 0 ? `${_('expires in')} ${data.fmtDuration(c.lease.expires)}` : _('static / unlimited')) : null ]
		].filter((r) => r[1] != null && r[1] !== '');

		const actions = [
			E('a', { 'class': 'btn cbi-button', 'href': L.url('admin/network/dhcp') }, [ _('DHCP settings') ])
		];

		if (w && w.iface.ifname)
			actions.unshift(E('button', {
				'class': 'btn cbi-button cbi-button-negative',
				'click': ui.createHandlerFn(this, () => data.kick(w.iface.ifname, c.mac).then(() => {
					ui.addTimeLimitedNotification(null, E('p', {}, [ _('Disconnect request sent.') ]), 4000, 'info');
				}).catch((e) => ui.addNotification(null, E('p', {}, [ e.message ]), 'error')))
			}, [ _('Reconnect') ]));

		dom.content(this.drawer, [
			E('div', { 'class': 'cx-drawer-head' }, [
				E('span', { 'class': `cx-avatar lg ${w ? 'w' : ''} ${c.online ? '' : 'off'}` }, [ data.icon(c.kind) ]),
				E('div', { 'class': 'cx-drawer-title' }, [
					E('h3', {}, [ c.display ]),
					E('div', { 'class': 'cx-muted' }, [ c.via ])
				]),
				E('button', { 'class': 'cx-icon-btn', 'aria-label': _('Close'), 'click': () => this.close() }, [ data.icon('x') ])
			]),
			E('div', { 'class': 'cx-drawer-body' }, [
				E('h4', { 'class': 'cx-drawer-sec' }, [ _('Overview') ]),
				E('dl', { 'class': 'cx-kv' }, rows.map((r) => [ E('dt', {}, [ r[0] ]), E('dd', {}, [ r[1] ]) ]).flat()),
				E('div', { 'class': 'cx-drawer-actions' }, actions)
			])
		]);

		if (!refresh) {
			document.body.classList.add('cx-drawer-open');
			this.drawer.setAttribute('aria-hidden', 'false');
			this.draw();
		}
	},

	close() {
		if (!this.selected)
			return;

		this.selected = null;
		document.body.classList.remove('cx-drawer-open');
		this.drawer.setAttribute('aria-hidden', 'true');
		this.draw();
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
