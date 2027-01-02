'use strict';
'require view';
'require cortex.dom as dom';
'require uci';
'require cortex.data as data';
'require cortex.renew as renew';
'require cortex.set as set';
'require cortex.vlanui as vui';
'require cortex.wan as wan';
'require cortex.wanform as wanform';
'require cortex.hw as hw';
'require cortex.speedtest as speedtest';
'require cortex.latency as latency';
'require cortex.chart as chart';
'require cortex.multiwan as multiwan';
'require cortex.usbport as usbport';
'require cortex.wifiwan as wifiwan';
'require cortex.wifiwanui as wwui';
'require cortex.repeater as repeater';
'require cortex.repeaterui as rpui';
'require cortex.bridge as bridge';
'require cortex.bridgeui as brui';
'require cortex.passthroughui as ptui';
'require cortex.chanai as chanai';
'require cortex.ui as cui';
'require cortex.net as net';
'require cortex.modal as ui';
'require rpc';
'require cortex.e as E';

/*
 * Settings > Internet: WAN connections (DHCP, static, PPPoE) on a port of
 * this router, optionally VLAN-tagged, in the "wan" firewall zone, and the
 * fibre (GPON) port: its status and the ONT identity from flash
 * (read-only), an owner-typed ONU identity override
 * (/etc/config/g2425g-gpon, staged; never prefilled from the unit's own
 * identity), the fibre port as a WAN port choice, flow offloading (fw4 flow_offloading and
 * flow_offloading_hw) and the speed test schedule and history
 * (cortex/speedtest.js), and the WAN Mode (failover / load balance,
 * cortex/multiwan.js, saved at once), and WiFi as the Internet connection
 * (cortex/wifiwan.js, wifiwanui.js) with the notice for a WAN whose
 * addresses clash with a local network, and the WiFi repeater
 * (cortex/repeater.js, repeaterui.js), which is no WAN, and Bridge mode
 * (cortex/bridge.js, bridgeui.js): the fibre WAN joined to a LAN port for
 * a router behind it, shown as a row of its own in the WAN table and kept
 * out of the WAN lists (WAN Mode, ISP lookup, peak use), and Passthrough
 * (cortex/passthroughui.js): this router dials and the router behind has
 * the public address, shown the same way and switched by the router itself. Edits are staged as UCI changes.
 * Licensed to the public under the Apache License 2.0.
 */

/* the protocols the editor manages and their short names: cortex/set.js */
const TYPE = set.PROTO_LABEL;
const EDITABLE = set.EDITABLE_PROTO;

/* lets Internet IPv6 through an OpenWrt router in front, to this one only */
const callUpstream6 = rpc.declare({ object: 'cortex.wan', method: 'upstream6', params: [ 'action', 'host', 'user', 'password' ] });

/* the page's tabs, and where a link to one box (#speedtest) leads */
const TABS = [ { id: 'wan', label: _('Connections') }, { id: 'fibre', label: _('Fibre') }, { id: 'speed', label: _('Speed') }, { id: 'access', label: _('Access') } ];
const HASH = { fibre: [ 'fibre' ], speed: [ 'speed' ], access: [ 'access' ], offload: [ 'speed', 'u-offload' ], speedtest: [ 'speed', 'u-speedtest' ], latency: [ 'speed', 'u-latency' ] };

return view.extend({
	/* cortex/net.js: the forms start from the router's own answers */
	redraw: true,
	late: [ 'luci-rpc.getWirelessDevices', 'cortex.clientid.list' ],
	now: [ 'cortex.latency.status', 'cortex.multiwan.status' ],

	load() {
		/* one request for all; no wireless config on a router without radios */
		return Promise.all([ set.useStyles(), Promise.all([ uci.load([ 'network', 'firewall', 'system', 'dhcp' ]),
			set.loadOpt([ 'cortex-multiwan', 'wireless' ]), wanform.load() ]), set.ifaces(), set.ports(), data.load(), hw.gpon(), hw.gponStatus(),
			speedtest.schedule(), speedtest.history(20), hw.offload(), latency.status(), set.loadOpt([ set.GPON_ID_CONF, 'sqm', 'g2425g-fibre' ]).then((h) => h.indexOf(set.GPON_ID_CONF) >= 0 || null),
			data.isp(null), multiwan.status(), ptui.status(), usbport.status() ]);
	},

	render([ , , ifaces, ports, snap, gpon, gst, sched, hist, off, lat, gid, isp, mwan, pts, usb ]) {
		this.usb = usb;
		this.pts = pts;
		this.isp = isp;
		this.mwan = mwan;
		/* a link to a box opens the tab that has it */
		const [ tab, box ] = HASH[location.hash.slice(1)] || [ 'wan' ];

		this.tab = tab;

		this.off = off;
		this.lat = lat;
		this.sched = sched;
		this.hist = hist || [];
		this.gpon = gpon;
		this.gst = gst;
		this.gidConf = !!gid;
		this.live = {};
		ifaces.forEach((i) => this.live[i.interface] = i);
		renew.page(this, { on: 'net wans speed latency usb', draw: this.list, every: 30,
			feed: () => ({ wan: this.mwan && 'multiwan', fibre: this.gst && 'gpon' })[this.tab] || [],
			uci: [ 'network', 'firewall', 'system', 'dhcp', 'sqm', 'wireless', 'cortex-multiwan' ], load: this.ask });
		this.ports = ports.map((p) => p.device).filter(Boolean);
		this.snap = snap;
		net.again(() => data.load().then((s) => { this.snap = s; }));
		this.root = E('div', { 'class': 'u-set' });
		if (location.hash == '#new') this.edit(null);
		else if (location.hash == '#wifi') { this.list(); repeater.find() ? this.editWifi(repeater.find(), true) : this.editWifi(wifiwan.uplink()); }
		else this.list();

		if (box)
			requestAnimationFrame(() => document.getElementById(box)?.scrollIntoView());

		return this.root;
	},

	/* what the tab on show tells of the router, asked again */
	ask() {
		const t = this.tab, wan = t == 'wan';
		const or = (p, old) => L.resolveDefault(p, null).then((r) => r ?? old);

		return Promise.all([ set.ifaces(), or(data.load(true, { bandwidth: false }), this.snap), t == 'fibre' ? or(hw.gponStatus(), this.gst) : this.gst,
			wan || t == 'speed' ? or(latency.status(), this.lat) : this.lat, t == 'speed' ? or(speedtest.history(20), this.hist) : this.hist,
			t == 'speed' ? or(hw.offload(), this.off) : this.off, wan && this.mwan ? or(multiwan.status(), this.mwan) : this.mwan, wan ? or(ptui.status(), this.pts) : this.pts, wan ? or(usbport.status(), this.usb) : this.usb
		]).then(([ ifaces, snap, gst, lat, hist, off, mwan, pts, usb ]) => {
			Object.assign(this, { snap, gst, lat, hist, off, mwan, pts, usb, live: Object.fromEntries(ifaces.map((i) => [ i.interface, i ])) });
		});
	},

	/* WAN staging lives in cortex/wan.js (shared with the setup wizard) */
	wanZone: () => wan.wanZone(),
	wans() { const away = usbport.away(this.usb); return wan.wans().filter((s) => !away.includes(s['.name'])); },
	bridge: () => wan.bridge(),

	/*
	 * UniFi's Peak Util.: the highest 5-minute throughput of the last day
	 * (collectd's MAX archive of the WAN's device) against the line's
	 * capacity, download / upload. Capacity: the Smart Queues rates when a
	 * queue is on for this WAN, else the newest speed test that went out
	 * through it (older results without an interface count for the
	 * uplink); without either the cell shows the peak rate itself and says
	 * why. Filled in once the RRD is read.
	 */
	peakUtil(s) {
		const i = this.live[s['.name']];
		const host = this.snap?.board?.hostname;
		const dev = i?.l3_device || i?.device;

		if (!i?.up || !dev || !host)
			return null;

		const q = uci.sections('sqm', 'queue').filter((x) => x.enabled == '1' && [ dev, i.device, s['.name'] ].indexOf(x.interface) >= 0)[0];
		const mine = (r) => r.iface ? [ dev, i.device ].indexOf(r.iface) >= 0 : this.isUplink(s['.name']);
		const t = (this.hist || []).filter((r) => r.down > 0 && r.up > 0 && mine(r)).sort((a, b) => b.time - a.time)[0];
		/* Mbit/s */
		const cap = q && +q.download && +q.upload ? { down: +q.download / 1000, up: +q.upload / 1000, src: _('Smart Queues rates') }
			: t ? { down: +t.down, up: +t.up, src: _('speed test of %s').format(new Date(t.time * 1000).toLocaleString()) } : null;
		const cell = E('span', {}, [ '-' ]), old = (this.peaks ??= {})[dev];

		/* a day's peaks: read again every five minutes, however often the page is drawn */
		if (!old || Date.now() - old.at > 300000)
			this.peaks[dev] = { at: Date.now(), rrd: chart.rrd(data.rrdPath(host, dev), '1d', 'MAX') };
		this.peaks[dev].rrd.then((r) => {
			/* if_octets: rx, tx bytes/s; the WAN's rx is the download */
			const peak = (k) => Math.max(0, ...((r?.cols?.[k] || []).filter((v) => v != null))) * 8 / 1e6;
			const d = peak(0), u = peak(1);

			if (!r || (!d && !u))
				return cell.dataset.tip = _('No peak-rate history yet; it starts after a few minutes.');
			if (!cap) {
				cell.dataset.tip = _('Peak in the last day: ↓ %s, ↑ %s Mbit/s. Run a speed test through this WAN (or set Smart Queues rates) to see it against the line capacity.').format(d.toFixed(1), u.toFixed(1));
				return dom.content(cell, `${data.fmtMbit(d)} / ${data.fmtMbit(u)}`);
			}

			const pct = (v, c) => `${Math.round(v / c * 100)}%`;
			const hi = Math.max(d / cap.down, u / cap.up) >= 1;

			cell.className = hi ? 'u-dwarn' : '';
			cell.dataset.tip = _('Peak in the last day: ↓ %s, ↑ %s Mbit/s, against ↓ %s, ↑ %s Mbit/s (%s)').format(d.toFixed(1), u.toFixed(1), cap.down.toFixed(0), cap.up.toFixed(0), cap.src);
			dom.content(cell, `${pct(d, cap.down)} / ${pct(u, cap.up)}`);
		});

		return cell;
	},

	/* is interface n (or its DHCPv6 child) the router's default route */
	isUplink(n) {
		const cur = this.snap?.uplink?.iface?.interface;

		return !!cur && (n == cur || `${n}_6` == cur);
	},

	/*
	 * The ISP of a WAN row: the uplink's from cortex.isp status (the
	 * dashboard's), another WAN's looked up through its own device
	 * (cortex.isp wans, filled in when it answers), else that of a WAN on
	 * the same port (a provider's voice or IPTV VLAN next to its Internet
	 * one, which may not reach the Internet itself).
	 */
	ispOf(s, sibling) {
		const n = s['.name'];

		if (!this.live[n]?.up || !this.isp?.enabled)
			return null;
		if (this.isUplink(n) && this.isp.name)
			return this.isp;

		const w = [ n, `${n}_6`, `${n}6` ].map((x) => this.ispW?.[x]).filter((x) => x?.name)[0];

		if (w || sibling)
			return w || null;

		const port = wan.baseDev(s.device).split('.')[0];

		return port ? this.wans().filter((x) => x['.name'] != n && wan.baseDev(x.device).split('.')[0] == port)
			.map((x) => this.ispOf(x, true)).filter(Boolean)[0] || null : null;
	},

	ispCell(s) {
		if (!this.live[s['.name']]?.up || !this.isp?.enabled)
			return null;

		const cell = E('span', { 'class': 'u-isp' });
		const fill = () => {
			const isp = this.ispOf(s);

			if (!isp)
				return dom.content(cell, '-');

			const img = E('img', { 'class': 'u-isp-logo', 'alt': '', 'referrerpolicy': 'no-referrer', 'loading': 'lazy', 'width': 16, 'height': 16,
				'src': data.ispLogo(isp.asn) });

			img.addEventListener('error', () => img.remove());
			cell.dataset.tip = `AS${+isp.asn}`;
			dom.content(cell, [ isp.asn ? img : '', isp.name ]);
		};

		fill();
		/* the other WANs: asked once per page (every cell is filled at each
		 * answer); a lookup still running is asked again a little later */
		if (!this.isUplink(s['.name'])) {
			(this.ispFills ??= []).push(fill);
			if (!this.ispP) {
				const names = this.wans().map((x) => x['.name']).flatMap((x) => [ x, `${x}_6`, `${x}6` ]);
				const ask = () => data.ispWans(names).then((w) => {
					if (w) this.ispW = w;
					this.ispFills.forEach((f) => f());
					return w;
				});

				this.ispP = ask().then((w) => Object.values(w || {}).some((x) => x.pending) ? new Promise((ok) => setTimeout(ok, 12000)).then(ask) : null);
			}
		}

		return cell;
	},

	portName(dev) {
		return dev ? wanform.portLabel(dev) : '-';
	},

	/*
	 * IT01/IT02, the 10.6 page: the WAN table (its header and Create New
	 * stay when nothing is configured; the LAN-gateway disclosure sits
	 * below it), the port table with each port's WAN assignment, then Flow
	 * Control and Automatic Speed Test. The fibre, the speed boxes and the
	 * access from outside have tabs of their own.
	 */
	list() {
		const tab = this.tab;

		history.replaceState(null, '', location.pathname + (tab == 'wan' ? '' : `#${tab}`));
		dom.content(this.root, [
			cui.cap(TABS, tab, (t) => { this.tab = t; this.list(); this.refeed?.(); }, 'u-stabs'),
			...(tab == 'fibre' ? [ this.fibre(), this.ponIdentity() ] : tab == 'speed' ? this.speedTab() : tab == 'access' ? this.accessTab() : this.wanTab())
		]);
	},

	speedTab() {
		return [
			E('div', { 'id': 'u-offload' }, set.box(_('Flow Offloading'), 'cpu', this.offload(), [ [ _('Acceleration notes on GitHub'), `${hw.NOTES}hw-accel.md` ] ], 'internet-offload')),
			/* speed test (package cortex-speedtest): only when it is installed */
			this.sched ? E('div', { 'id': 'u-speedtest' }, set.box(_('Speed Test'), 'gauge',
				speedtest.settings(set, this.sched, this.hist, () => ui.changes.init()), null, 'internet-speedtest')) : '',
			/* internet latency targets (package cortex-latency): applied at once, no Save & Apply */
			this.lat ? E('div', { 'id': 'u-latency' }, set.box(_('Internet Latency'), 'activity',
				latency.settings(set, this.lat), [ [ _('Dashboard'), L.url('admin/dashboard') ] ], 'internet-latency')) : ''
		];
	},

	accessTab() {
		return [
			set.box(_('WAN Access'), 'globe', this.wanAccess(), null, 'internet-wan-access'),
			set.box(_('IPv6 Through the Router in Front'), 'shield', this.upstream6(), null, 'internet-upstream6'),
			set.links([ [ _('Interfaces (LuCI)'), L.url('admin/network/network') ], [ _('Diagnostics (LuCI)'), L.url('admin/network/diagnostics') ] ])
		];
	},

	wanTab() {
		const br = bridge.find();
		const isBr = (s) => !!br && s['.name'] == br.iface;
		/* Passthrough: the WAN's address belongs to the router behind */
		const pt = ptui.find();
		const isPt = (s) => !!pt && s['.name'] == pt.iface;
		const wans = this.wans();
		const gw = this.snap?.uplink;
		/* the uplink: the Internet Latency targets; another WAN: the
		 * failover probe's round trip through it (WAN Mode) */
		const lat = (s) => {
			const n = s['.name'];

			if (!this.live[n]?.up || isBr(s) || isPt(s))
				return null;
			if (this.isUplink(n)) {
				const t = this.lat?.targets?.filter((x) => x.enabled !== false && x.current != null)[0];

				return t ? `${Math.round(t.current)} ms` : null;
			}

			const m = (this.mwan?.wans || []).filter((w) => w.name == n && w.up && w.rtt != null)[0];

			return m ? `${Math.round(m.rtt)} ms` : null;
		};
		const cols = [
			[ _('ISP'), (s) => isBr(s) || isPt(s) ? null : this.ispCell(s) ],
			[ _('Name'), (s) => {
				const st = this.live[s['.name']];
				const el = set.status(st?.up, data.netLabel(s['.name']));
				const why = wan.downWhy(st);

				if (why) { el.append(E('span', { 'class': 'u-muted' }, [ ` · ${why[0]}` ])); el.dataset.tip = why[1]; }
				return el;
			} ],
			[ _('Interface'), (s) => isBr(s) ? _('Bridge') : TYPE[s.proto] || s.proto ],
			[ _('IPv4 Address'), (s) => isPt(s) ? this.pts?.address : (this.live[s['.name']]?.['ipv4-address'] || []).map((a) => a.address)[0] ],
			[ _('IPv6 Address'), (s) => {
				if (isBr(s)) return null;
				if (isPt(s)) return this.pts?.prefix;
				const n = s['.name'], ifs = [ this.live[`${n}6`], this.live[`${n}_6`], this.live[n] ].filter(Boolean);
				const a = ifs.flatMap((i) => i['ipv6-address'] || []).filter((x) => !data.isLinkLocal(x.address))[0];
				const p = ifs.flatMap((i) => i['ipv6-prefix'] || [])[0];

				return a ? a.address : p ? `${p.address}/${p.mask}` : (ifs.flatMap((i) => i['ipv6-address'] || [])[0] || {}).address;
			} ],
			[ _('Port'), (s) => {
				if (isBr(s)) return _('Bridge mode: %s').format(data.bridgeText(br));
				if (isPt(s)) return data.passthroughText(pt);
				const [ dev, vid ] = wan.baseDev(s.device).split('.');
				const u = wifiwan.uplink(s['.name']);

				return u ? `${_('WiFi')} · ${data.BAND[data.bandOf(uci.get('wireless', u.radio))] || ''}` :
					dev ? `${wanform.portLabel(dev)}${vid ? ` · VLAN ${vid}` : ''}` : null;
			} ],
			[ _('Uptime'), (s) => this.live[s['.name']]?.uptime ? data.fmtDuration(this.live[s['.name']].uptime) : null ],
			[ _('Peak Util.'), (s) => isBr(s) || isPt(s) ? null : this.peakUtil(s) ],
			[ _('Latency'), lat ]
		];
		const wanOf = (dev) => wans.filter((s) => wan.baseDev(s.device).split('.')[0] == dev).map((s) => data.netLabel(s['.name']))
			.concat(br && (br.lan || []).indexOf(dev) >= 0 ? [ _('Bridge mode (%s)').format(data.netLabel(br.iface)) ] : [])
			.concat(pt && (dev == pt.port || dev == pt.device.split('.')[0]) ? [ _('Passthrough (%s)').format(data.netLabel(pt.iface)) ] : []);
		const portRows = (this.snap?.ports || []);
		const fc = E('span', { 'class': 'u-it-fc', 'data-own': '' }, [ '…' ]);

		this.ispFills = [];

		/* Flow Control: Ethernet pause-frame negotiation, read from the WAN-capable ports */
		(this.pauses ??= Promise.all(portRows.map((p) => data.devStatus(p.device)))).then((all) => {
			const known = all.filter((d) => d?.['flow-control']);
			const on = known.filter((d) => d['flow-control'].autoneg).length;

			dom.content(fc, [ E('input', { 'type': 'checkbox', 'disabled': '', 'checked': known.length && on == known.length ? '' : null,
				'aria-label': _('Flow Control') }), ' ', E('span', { 'class': 'u-muted' }, [ known.length ?
				_('Pause frames are negotiated by the port hardware (%d of %d ports).').format(on, known.length) : _('Not reported by the ports.') ]) ]);
		});

		const rp = repeater.find();

		return [
			/* the WiFi repeater: not a WAN, so above the WAN list */
			rp ? rpui.box(rp, Object.values(this.live), () => this.editWifi(rp, true)) : rpui.pending(wifiwan.uplink(), Object.values(this.live)),
			/* Bridge mode: the fibre WAN passed to a LAN port, above the WAN list */
			br ? brui.box(br, this.snap) : '',
			/* Passthrough: this router dials, the router behind has the address */
			pt ? ptui.box(pt, this.pts, this.snap) : '',
			...wwui.clashBoxes(Object.values(this.live)),
			set.box(null, null, set.table(cols, wans.concat(br ? [ br.s ] : [], pt ? [ pt.s ] : []), (s) => isBr(s) ? brui.undo(br) : isPt(s) ? ptui.stop() : this.edit(s)), [ [ _('Create New'), () => this.edit(null) ],
				/* offered for a WAN on the fibre port */
				!br && !pt && bridge.candidate() ? [ _('Bridge Mode'), () => brui.turnOn(this.snap) ] : null,
				/* only when the router has it (package g2425g-passthrough) */
				!pt && ptui.candidate(this.pts) ? [ _('Passthrough'), () => ptui.turnOn(this.snap) ] : null ]),
			/* failover / load balance (package cortex-multiwan) */
			this.mwan ? E('div', { 'id': 'u-multiwan' }, set.box(_('WAN Mode'), 'split', multiwan.settings(set, this.mwan,
				() => multiwan.status().then((m) => { this.mwan = m; this.list(); }), usbport.away(this.usb)), null, 'internet-multiwan')) : '',
			E('div', { 'class': 'u-it-ports' }, [
				set.table([
					[ _('Port'), (p) => p.label ],
					[ _('WAN Assignment'), (p) => wanOf(p.device).join(', ') || null ],
					[ _('Speed'), (p) => p.up ? data.linkSpeed(p.speed) : null ],
					[ _('Connection'), (p) => p.up ? _('Connected') : _('Not Connected') ]
				], portRows),
				E('div', { 'class': 'u-frow' }, [ E('div', { 'class': 'u-flabel' }, [ _('Flow Control') ]), fc ]),
				E('div', { 'class': 'u-frow' }, [ E('div', { 'class': 'u-flabel' }, [ _('Automatic Speed Test') ]), E('span', { 'class': 'u-it-fc' }, [
					E('input', { 'type': 'checkbox', 'disabled': '', 'checked': this.sched?.enabled ? '' : null, 'aria-label': _('Automatic Speed Test') }), ' ',
					E('span', { 'class': 'u-muted' }, [ this.sched ? (this.sched.enabled ? _('Scheduled. Change it on the Speed tab.') : _('Off. Turn it on on the Speed tab.')) :
						_('The speed test is not installed.') ]) ]) ])
			]),
			wans.length || rp || br || pt ? '' : set.info([ _('No Internet connection is configured on this router.'),
				gw ? _('It reaches the Internet through %s on %s.').format(gw.gateway, data.netLabel(gw.iface.interface)) : '' ].filter(Boolean).join(' ')),
			set.info(_('Per-provider WAN SLA and utilization history are unavailable. Live interface information and speed-test results are shown separately.'))
		];
	},

	/*
	 * WAN Access: the web interface (HTTPS, port 443) reachable from the
	 * Internet, separately over IPv4 and IPv6: firewall rules cortex_wan_web4 /
	 * cortex_wan_web6 (src wan, tcp 443, ACCEPT, family ipv4 / ipv6). Plain
	 * HTTP and the web terminal stay LAN-only.
	 */
	/*
	 * A 4G/5G modem or router in front with its own firewall drops Internet
	 * IPv6 to this router, so the Dynamic DNS name does not answer even with
	 * WAN Access on. For an OpenWrt one, this signs in over SSH once and
	 * adds a rule there that lets IPv6 through to this router only (found
	 * by its MAC address, so it follows a new address). The password is
	 * used for that one call and never stored.
	 */
	upstream6() {
		const f = new set.Form();
		const msg = E('div', { 'class': 'u-fhelp', 'role': 'status', 'style': 'margin-top:8px' });
		const say = (nodes, bad) => { msg.style.color = bad ? 'var(--u-red)' : ''; dom.content(msg, nodes); };
		const gw = (uci.get('network', 'wan', 'gateway')) || '';

		f.input('host', _('Router Address'), gw, { placeholder: '192.168.1.1',
			help: _('The LAN address of the modem or router this one is connected to (its web page address).') });
		f.input('user', _('SSH User'), 'root', {});
		f.input('pass', _('SSH Password'), '', { password: true,
			help: _('Used once to sign in, never stored. Works with OpenWrt (22.03 or newer) on the router in front; other modems are not supported yet.') });

		/* the gateway from the live WAN status when the WAN uses DHCP */
		set.ifaces().then((l) => {
			const s = (l || []).find((x) => x.interface == 'wan');
			const nh = (s?.route || []).find((r) => r.target == '0.0.0.0' && r.nexthop)?.nexthop;
			const el = [ ...f.node.querySelectorAll('input') ].find((i) => i.getAttribute('aria-label') == _('Router Address'));
			if (nh && el && !el.value) el.value = nh;
		});

		const show = (r) => {
			if (!r?.ok) return say([ r?.error || _('No answer.') ], true);
			if (r.kind == 'openwrt-fw3') return say([ _('This OpenWrt is older than 22.03 (firewall3): not supported yet.') ], true);
			if (r.kind != 'openwrt') return say([ _('This router does not run OpenWrt: not supported yet. Allow incoming IPv6 to this router (or its port 443) in its own settings.') ], true);
			const fp = r.fingerprint ? E('div', { 'class': 'u-muted' }, [ _('SSH key of the router in front: %s').format(r.fingerprint) ]) : '';
			if (!r.installed) return say([ _('Not set up on the router in front.'), fp ]);
			say([ _('Set up: Internet IPv6 reaches this router through the router in front (zone %s).').format(r.zone || '-'),
				(r.allowed || []).length ? E('div', {}, [ _('Allowed now: %s').format(r.allowed.join(', ')) ]) : '', fp ]);
		};
		const run = (action) => async (ev) => {
			const v = f.values();
			if (!v.host || !v.pass) return say([ _('Enter the router address and the SSH password.') ], true);
			if (action == 'remove' && !confirm(_('Remove the IPv6 rule from the router in front?'))) return;
			ev.target.disabled = true;
			say([ action == 'install' ? _('Signing in and setting up…') : action == 'remove' ? _('Removing…') : _('Checking…') ]);
			try {
				show(await callUpstream6(action, v.host.trim(), (v.user || 'root').trim(), v.pass));
			} catch (e) {
				say([ e.message || String(e) ], true);
			} finally { ev.target.disabled = false; }
		};
		const b = (label, action, cls) => E('button', { 'type': 'button', 'class': `btn${cls ? ` ${cls}` : ''}`, 'click': run(action) }, [ label ]);

		return [
			E('p', { 'class': 'u-muted', 'style': 'margin:0 0 12px' }, [
				_('If this router is behind a 4G/5G modem or another router, that one\'s firewall usually blocks IPv6 from the Internet, so Dynamic DNS and WAN Access over IPv6 do not answer. For an OpenWrt modem this adds a rule there that lets IPv6 through to this router only. It keeps working when this router gets a new address, and survives firmware updates of the router in front, but not its factory reset.') ]),
			f.node,
			E('div', { 'class': 'u-slinks' }, [ b(_('Set Up'), 'install', 'cbi-button-positive important'), b(_('Check'), 'status'), b(_('Remove'), 'remove', 'cbi-button-negative') ]),
			msg
		];
	},

	wanAccess() {
		const rid = { 4: 'cortex_wan_web4', 6: 'cortex_wan_web6' };
		const on = (v) => { const r = uci.get('firewall', rid[v]); return !!r && r.enabled != '0'; };
		const nopw = !!document.getElementById('u-nopw');
		const f = new set.Form();
		const msg = E('span', { 'class': 'u-ebar-msg' });
		const btn = E('button', { 'type': 'button', 'class': 'btn' }, [ _('Save') ]);

		f.check('v4', _('IPv4'), on(4), _('Allow the web interface from the Internet over IPv4'), {
			help: _('Reachable at https://<WAN IPv4 address>. Works only with a public IPv4 address (not behind CGNAT or another router without a port forward).') });
		f.check('v6', _('IPv6'), on(6), _('Allow the web interface from the Internet over IPv6'), {
			help: _('Reachable at https://[<router IPv6 address>] or a Dynamic DNS name with an AAAA record.') });

		btn.addEventListener('click', () => {
			const v = f.values();
			msg.className = 'u-ebar-msg';
			if (v.v4 == on(4) && v.v6 == on(6)) { dom.content(msg, _('Nothing changed.')); return; }
			/* never open the router to the Internet without a password */
			if (nopw && ((v.v4 && !on(4)) || (v.v6 && !on(6)))) {
				dom.content(msg, _('Set an administrator password first (Settings › Management).'));
				msg.className = 'u-ebar-msg u-bad';
				return;
			}

			[ 4, 6 ].forEach((n) => {
				const want = v[`v${n}`], sid = rid[n];
				if (!want) { if (uci.get('firewall', sid)) uci.remove('firewall', sid); return; }
				if (!uci.get('firewall', sid)) uci.add('firewall', 'rule', sid);
				set.put('firewall', sid, 'name', `Allow-Cortex-Web-WAN-IPv${n}`);
				set.put('firewall', sid, 'src', set.WAN_ZONE);
				set.put('firewall', sid, 'proto', 'tcp');
				/* the HTTPS web interface only: never the web terminal (ttyd,
				   7681), a root login prompt */
				set.put('firewall', sid, 'dest_port', '443');
				set.put('firewall', sid, 'family', `ipv${n}`);
				set.put('firewall', sid, 'target', 'ACCEPT');
				set.put('firewall', sid, 'enabled', null);
			});

			btn.disabled = true;
			uci.save().then(() => ui.changes.init()).then(() => {
				dom.content(msg, _('Staged. Use Save & Apply to apply it.'));
				msg.className = 'u-ebar-msg u-ok';
			}, (e) => {
				dom.content(msg, e.message);
				msg.className = 'u-ebar-msg u-bad';
			}).finally(() => { btn.disabled = false; });
		});
		f.refresh();

		return [
			nopw ? E('div', { 'class': 'u-sinfo warn' }, [ data.icon('triangle-alert'), E('span', {}, [ _('No administrator password is set: anyone could sign in from the Internet. WAN access can be turned on once one is set (Settings › Management).') ]) ]) : '',
			set.info(_('Only the HTTPS web page (port 443) is opened. Use a strong password; for regular remote use, Tailscale is safer.')),
			f.node,
			E('div', { 'class': 'u-frow' }, [ E('div', { 'class': 'u-flabel' }), E('div', { 'class': 'u-sacts' }, [ btn, msg ]) ])
		];
	},

	/*
	 * Flow offloading (firewall defaults): off, software (an nftables
	 * flowtable: after its first packets a connection skips the firewall
	 * rules and the routing lookup) or hardware (the same flowtable with
	 * "flags offload": the frame engine's PPE forwards the flow). Hardware
	 * needs the PPE (econet_eth en75_ppe=1, cortex.hw offload); when it is
	 * off, fw4 falls back to the software flowtable by itself. Off is
	 * written as '0', and any choice here also sets the marker
	 * system.g2425g_ppe_default, so the image default (uci-defaults
	 * 96-g2425g-ppe, which waits for a boot with the PPE loaded) never
	 * overrides it.
	 */
	offload() {
		const st = this.off;
		const d = uci.sections('firewall', 'defaults')[0];
		const cur = d?.flow_offloading == '1' ? (d.flow_offloading_hw == '1' ? 'hardware' : 'software') : 'off';
		const swOk = st?.software !== false;
		const hwOk = !!st?.hardware;
		const f = new set.Form();
		const msg = E('span', { 'class': 'u-ebar-msg' });
		const btn = E('button', { 'type': 'button', 'class': 'btn' }, [ _('Save') ]);
		const warn = (t) => E('div', { 'class': 'u-sinfo warn' }, [ data.icon('triangle-alert'), E('span', {}, [ t ]) ]);
		const hwWhy = !st ? _('Hardware offloading is unavailable: the router did not report its packet engine status.') :
			!st.hardware_driver ? _('Hardware offloading is unavailable: the Ethernet driver in this firmware has no packet engine (PPE) support.') :
			_('Hardware offloading needs the packet engine (PPE) of the Ethernet driver, which is switched off on this boot, possibly by an automatic recovery (see /etc/econet-ppe-recovery.log). To turn it back on, write "on" to /etc/econet-ppe and reboot. Until then, Software offloading works.');

		f.radios('mode', _('Mode'), cur, [
			[ 'off', _('Off') ],
			[ 'software', _('Software'), !swOk && cur != 'software' ],
			[ 'hardware', _('Hardware'), !hwOk && cur != 'hardware' ]
		], { help: hwOk ? _('Hardware: the packet engine forwards Ethernet flows by itself. Flows it cannot carry, such as WiFi, stay on the software path.') : hwWhy });

		if (st)
			f.text(_('Offloaded Now'), st.flows.hardware ?
				_('%d of %d connections (%d in hardware)').format(st.flows.software + st.flows.hardware, st.flows.total, st.flows.hardware) :
				_('%d of %d connections').format(st.flows.software, st.flows.total));

		btn.addEventListener('click', () => {
			const v = f.values();
			let sid = d?.['.name'];

			msg.className = 'u-ebar-msg';

			if (v.mode == cur) {
				dom.content(msg, _('Nothing changed.'));
				return;
			}

			if (!sid)
				sid = uci.add('firewall', 'defaults');

			set.put('firewall', sid, 'flow_offloading', v.mode == 'off' ? '0' : '1');
			set.put('firewall', sid, 'flow_offloading_hw', v.mode == 'hardware' ? '1' : null);

			/* an explicit choice: 96-g2425g-ppe must not override it later. This
			 * stages a change to 'system' as well, so Save & Apply also reloads what
			 * watches it (system, log, sysntpd), which is harmless. */
			const sys = uci.sections('system', 'system')[0]?.['.name'];
			if (sys)
				set.put('system', sys, 'g2425g_ppe_default', '1');

			btn.disabled = true;
			uci.save().then(() => ui.changes.init()).then(() => {
				dom.content(msg, _('Staged. Use Save & Apply to apply it.'));
				msg.className = 'u-ebar-msg u-ok';
			}, (e) => {
				dom.content(msg, e.message);
				msg.className = 'u-ebar-msg u-bad';
			}).finally(() => { btn.disabled = false; });
		});
		f.refresh();

		return [
			set.info(_('Once a connection has been checked by the firewall, its packets take a short path that skips the firewall rules and the routing lookup. This applies to routed traffic (to the Internet and between networks), not to devices talking within one network. It lowers the processor load per forwarded packet and raises how many packets the router can forward.')),
			cur == 'hardware' && st && !hwOk ? warn(_('Hardware offloading is selected, but the packet engine is off, so the firewall offloads in software.')) : '',
			cur != 'off' && !swOk ? warn(_('This firmware has no flowtable support (kmod-nft-offload), so nothing is offloaded.')) : '',
			f.node,
			E('div', { 'class': 'u-frow' }, [ E('div', { 'class': 'u-flabel' }), E('div', { 'class': 'u-sacts' }, [ btn, msg ]) ])
		];
	},

	/* Fibre (GPON): link state and identity, read-only */
	fibre() {
		const g = this.gpon;
		const ri = g?.ri || {};
		const f = new set.Form();
		const up = !!g?.pon?.supported;
		const st = this.gst;
		const t = hw.gponText(st);

		if (st) {
			f.head(_('Fibre Link'));
			f.text(_('Laser'), E('strong', {}, [ t.laser || '—' ]), { help: t.tx ? _('The transmitter is driven by the ONU driver: it is on only while registered with the provider, and held off in hardware (TX_DISABLE) otherwise.')
				: _('This firmware only receives: the transmitter is held off in hardware (TX_DISABLE) and nothing is sent to the provider.') });
			if (t.tx) {
				f.text(_('ONU-ID'), t.onuId);
				f.text(_('Transmit Power'), t.txpower);
				f.text(_('Laser Bias Current'), t.bias);
				f.text(_('Deactivations'), t.deact, { help: _('How often the provider sent the fibre link back to the start of registration since the fibre service started. A few at the first registration can happen; a steady count points to a problem on the line or with the provider\'s setup.') });
				f.text(_('Traffic'), t.traffic);
			}
			f.text(_('TX Disable'), t.txdis);
			f.text(_('Receive Power'), t.rx);
			f.text(_('Signal'), t.los);
			f.text(_('Downstream Sync'), t.sync);
			if (t.errors) {
				f.text(_('Error Correction (FEC)'), t.errors.fec, { help: _('Used only when the provider turns it on.') });
				f.text(_('FEC Codewords'), t.errors.codewords, { help: _('Errors in the light from the provider since the fibre driver started. Corrected ones cost nothing; a count of not correctable ones that keeps growing means lost data.') });
				f.text(_('Bit Errors (BIP)'), t.errors.bip, { help: _('Counted while registered, once the provider asks for error reports.') });
				f.text(_('Lost Frames (LOF)'), t.errors.lof, { help: _('How often the frame sync with the provider was lost. Unplugging the fibre counts too.') });
			}
			f.text(_('ONU State'), t.onu);
			f.text(_('Optics Temperature'), t.temp);
			f.text(_('Optics Voltage'), t.volt);
			f.text(_('Drivers Loaded'), t.loaded);
			if (!t.tx)
				f.text(_('Upstream Traffic'), E('span', { 'class': t.upBad ? 'u-bad' : null }, [ t.upstream ]));
		}

		f.head(_('ONT Identity'));

		if (ri.readable) {
			f.text(_('Vendor ID'), ri.vendor_id || '-');
			f.text(_('Model'), ri.model || '-');
			f.text(_('Part Number'), ri.part_number || '-');
			f.text(_('Hardware Version'), [ ri.hardware || '-', ri.ics ? ` · ICS ${ri.ics}` : '', ri.variant ? ` · ${_('Variant')} ${ri.variant}` : '' ].join(''));
			f.text(_('GPON Serial Number'), this.serial(ri.serial_masked));
			f.text(_('Source'), [ _('Factory record in the "ri" flash partition, read-only'), ri.checksum ? '' : ` (${_('checksum mismatch')})` ].join(''),
				{ help: _('The PLOAM password and the optics calibration stay on the router; they are never shown.') });
		}

		/* which identity the fibre link registers with now */
		const idsrc = this.gst?.onu?.identity_source;
		const ovr = set.gponId();
		const ovrSet = !!(ovr.serial || ovr.ploam);
		/* the driver's names: ri, uci (serial and password), uci+ri (one of each), none */
		if (idsrc == 'uci' || idsrc == 'uci+ri' || idsrc == 'mixed')
			f.text(_('In Use'), ovr.serial ? _('Override below: serial %s').format(ovr.serial) : _('Override below (this unit\'s own serial, your PLOAM password)'));
		else if (idsrc == 'ri')
			f.text(_('In Use'), ovrSet ? E('span', { 'class': 'u-bad' }, [ _('This unit\'s own identity: the override below is saved but not applied yet. Save it again or restart the router.') ])
				: _('This unit\'s own identity'));
		else if (idsrc == 'none')
			f.text(_('In Use'), E('span', { 'class': 'u-bad' }, [ _('None: no identity is loaded, so the fibre link cannot register. Check the override below.') ]));
		else if (!ri.readable) {
			f.text(_('ONT Identity'), g ? _('This firmware does not expose the "ri" flash partition.') : _('Not available.'));
		}

		return E('div', { 'id': 'u-fibre' }, set.box(_('Fibre (GPON)'), 'cable', [
			st && t.laser ? E('div', { 'class': 'u-sinfo u-laser' }, [ data.icon('shield'), E('strong', {}, [ t.laser ]) ]) : '',
			data.fibreState(st) == 'no-rxinit' ? E('div', { 'class': 'u-sinfo warn' }, [ data.icon('triangle-alert'), E('span', {}, [
				_('The fibre service is waiting: this unit\'s optics are not the ones the built-in receive setup is for (%s). Put this unit\'s bank6.txt and bank3.txt in /root/gpon-rxinit/.').format(st.service.last || _('no details')) ]) ]) :
			st && t.registered ? E('div', { 'class': 'u-sinfo' }, [ data.icon('circle-check'), E('span', {}, [
				bridge.find() ? _('Registered with your provider (O5). Bridge mode passes the fibre to the router behind %s.').format(data.bridgeText(bridge.find())) :
				ptui.find() ? _('Registered with your provider (O5). Passthrough gives the public address to the router behind: %s.').format(data.passthroughText(ptui.find())) :
				_('Registered with your provider (O5). To use the fibre for the Internet, put the WAN on the fibre port (Connections tab) or pick Fibre in the setup wizard.') ]) ]) :
			st && t.tx && /calibrated/.test(st.service?.last ?? '') ? E('div', { 'class': 'u-sinfo warn' }, [ data.icon('triangle-alert'), E('span', {}, [
				_('The laser stays off: the optics hold no transmitter calibration, and the router could not load it from this unit\'s factory data (see the system log for "TX calibration"). Booting the stock firmware once loads it; then come back to OpenWrt.') ]) ]) :
			st && t.tx ? set.info(data.fibreNote(st)
				? _('The ONU driver is loaded but not registered with the provider (%s). Fibre service: %s').format(t.onu, data.fibreNote(st))
				: _('The ONU driver is loaded but not registered with the provider (%s).').format(t.onu)) :
			st?.service ? set.info(_('The fibre service is starting (%s).').format(st.service.last || st.service.phase)) :
			st ? set.info(_('The fibre service is off. It starts when the WAN is on the fibre port: pick Fibre in the setup wizard, or put the WAN on the fibre port on the Connections tab.')) : '',
			st?.halted ? E('div', { 'class': 'u-sinfo warn' }, [ data.icon('triangle-alert'), E('span', {}, [ _('The fibre monitor stopped itself: %s').format(st.halt_reason || _('no reason given')) ]) ]) : '',
			st ? '' : E('div', { 'class': `u-sinfo${up ? '' : ' warn'}` }, [
				data.icon(up ? 'info' : 'triangle-alert'),
				E('span', {}, [ up ? _('A fibre (PON) driver is loaded. Fibre WAN is experimental: it is tested on one provider.')
					: _('This firmware has no fibre driver installed. Connect the router to the Internet through a modem or ONT on an Ethernet port (Connections tab), or through the LAN gateway.') ])
			]),
			E('details', { 'class': 'u-hw-details' }, [
				E('summary', {}, [ _('Fibre hardware details') ]),
				f.node
			])
		], [ [ _('GPON notes on GitHub'), `${hw.NOTES}gpon.md` ] ], 'net-fibre'));
	},

	/*
	 * GPON identity override (/etc/config/g2425g-gpon, package g2425g-gpon):
	 * what the owner types, staged like any form. The fields are blank by
	 * default and never filled from the unit's own identity; the PLOAM
	 * password and the LOID password are password fields. The fibre link
	 * uses it the next time it registers. The fields and their formats are
	 * cortex/set.js's (gponIdFields), shared with the setup wizard.
	 */
	ponIdentity() {
		if (!this.gidConf)
			return '';

		const f = new set.Form();

		set.gponIdFields(f, set.gponId());

		return E('div', { 'id': 'u-gpon-id' }, set.box(_('GPON Identity Override'), 'shield', [
			set.info(this.gst?.onu ? _('Used instead of this unit\'s own identity the next time the fibre link registers (the link restarts to apply them).')
				: _('The fibre link is not running, so these values are only stored. The next time it registers, it uses them instead of this unit\'s own identity.')),
			set.editor({
				flat: true,
				form: f,
				back: () => { uci.unload(set.GPON_ID_CONF); set.quiet(uci.load(set.GPON_ID_CONF), null).then(() => this.list()); },
				save: (v) => set.gponIdStage(v)
			})
		], null, 'internet-gpon-id'));
	},

	/* masked serial with a Show/Hide toggle; the full value is fetched on demand only */
	serial(masked) {
		if (!masked)
			return _('Not set');

		const val = E('span', { 'class': 'u-mono' }, [ masked ]);
		const label = (shown) => [ data.icon(shown ? 'eye-off' : 'eye'), shown ? _('Hide') : _('Show') ];
		const btn = E('button', { 'type': 'button', 'class': 'u-link u-reveal', 'aria-pressed': 'false' }, label(false));

		btn.addEventListener('click', () => {
			if (btn.getAttribute('aria-pressed') == 'true') {
				val.textContent = masked;
				btn.setAttribute('aria-pressed', 'false');
				dom.content(btn, label(false));
				return;
			}

			hw.gponSerial().then((s) => {
				if (!s) return;
				val.textContent = s;
				btn.setAttribute('aria-pressed', 'true');
				dom.content(btn, label(true));
			});
		});

		return E('span', {}, [ val, btn ]);
	},

	edit(s) {
		const n = s ? s['.name'] : null;

		if (n && wifiwan.isUplink(n))
			return this.editWifi(wifiwan.uplink(n));

		if (s && EDITABLE.indexOf(s.proto) < 0) {
			cui.drawer(data.netLabel(n), () => E('div', {}, [
				set.info(_('The %s connection uses %s. Manage it in the full interface settings.').format(data.netLabel(n), TYPE[s.proto] || s.proto)),
				set.links([ [ _('Interface settings'), L.url('admin/network/network') ] ])
			]));
			return;
		}

		const port = wan.baseDev(s?.device).split('.')[0];
		const br = L.toArray(this.bridge()?.ports);
		const ports = new Set(this.ports);
		if (port) ports.add(port);

		const { form: f, before } = wanform.build(s, {
			ports, br: br.length > 0, pon: true, ponTx: data.fibreInstalled(this.gst),
			/* the newest speed test, for the Smart Queues rates */
			speed: (this.hist || []).filter((r) => r.down > 0 && r.up > 0).sort((a, b) => b.time - a.time)[0],
			up: (p) => this.snap?.ports?.find((x) => x.device === p)?.up,
			guarded: (p) => p && p !== port ? vui.wanGuard(this.snap, p) : null
		});

		if (n) {
			let gone = false;	/* only a removal changes the list behind the drawer */

			cui.drawer(data.netLabel(n), (close) => set.editor({
				form: f,
				back: () => { close(); if (gone) this.list(); },
				saved: () => { close(); this.list(); },
				save: (v) => this.save(n, v, before),
				remove: () => { gone = true; return this.remove(n); },
				removeLabel: _('Remove Connection'),
				removeText: _('Remove the Internet connection %s?').format(data.netLabel(n))
			}));
			return;
		}

		this.newPage('port', set.editor({
			creating: true,
			setup: true,
			applyLabel: _('Create Connection'),
			note: _('If applying this connection cuts off access to the router, it rolls the changes back.'),
			form: f,
			back: () => this.list(),
			save: (v) => this.save(null, v, before)
		}));
	},

	/*
	 * A new connection: the page title, the choice of a port (Ethernet or
	 * fibre) or WiFi, and the editor of the one chosen. WiFi is offered
	 * when the router has a radio; one WiFi connection per router.
	 */
	newPage(kind, body) {
		const radios = wifiwan.radios().length > 0;
		const up = wifiwan.uplink() || repeater.find();
		const k = new set.Form();

		k.cards('kind', _('Connect Through'), kind, [
			[ 'port', _('A port'), _('A cable to a modem or ONT, or the fibre port'), 'cable' ],
			[ 'wifi', _('WiFi'), up ? _('Already set up: %s').format(up.s.ssid || data.netLabel(up.net)) : radios ? _('Join another WiFi network') : _('This router has no WiFi radio'), 'wifi', !radios || !!up ]
		]);
		k.node.addEventListener('cortex-form-change', () => {
			const v = k.values().kind;

			if (v != kind) v == 'wifi' ? this.editWifi(null) : this.edit(null);
		});

		dom.content(this.root, E('div', { 'class': 'u-editor u-setup-editor' }, [
			E('div', { 'class': 'u-ehead' }, [
				E('button', { 'type': 'button', 'class': 'u-back', 'click': () => this.list(), 'aria-label': _('Back') }, [ data.icon('chevron-left') ]),
				E('h2', {}, [ _('Set Up Internet') ])
			]),
			k.node,
			body
		]));
	},

	/* the WiFi connection: uplink u in the drawer (rep: u is the repeater,
	   repeater.find()), or a new one on the page */
	editWifi(u, rep) {
		const devs = wifiwan.radios();

		if (!devs.length && !u)
			return this.newPage('wifi', wwui.noRadios());

		return Promise.all([ set.radios(), chanai.status(), Promise.all(devs.map((d) => set.freqs(d.name))) ]).then(([ rinfo, ai, fl ]) => {
			const freqs = {};

			devs.forEach((d, i) => freqs[d.name] = fl[i] || []);

			const { form: f, save } = wwui.build(u, { rinfo, ai, freqs, repeater: !!rep,
				extend: () => rpui.extend(u, Object.values(this.live)) });

			/* a repeater is stopped or removed from its box (repeaterui.undo()),
			   which picks the apply that keeps the router reachable */
			if (u && rep) {
				cui.drawer(_('WiFi Repeater'), (close) => set.editor({
					form: f,
					back: () => close(),
					saved: () => { close(); this.list(); },
					save: save
				}));
				return;
			}

			if (u) {
				let gone = false;

				cui.drawer(data.netLabel(u.net), (close) => set.editor({
					form: f,
					back: () => { close(); if (gone) this.list(); },
					saved: () => { close(); this.list(); },
					save: save,
					remove: () => { gone = true; wanform.removeExtras(u.net); wifiwan.remove(u); },
					removeLabel: _('Remove Connection'),
					removeText: _('Remove the WiFi Internet connection to %s? This router\'s own WiFi stays as it is.').format(u.s.ssid || data.netLabel(u.net))
				}));
				return;
			}

			this.newPage('wifi', set.editor({
				creating: true,
				setup: true,
				applyLabel: _('Connect'),
				note: _('Set this up over a cable or the other band: applying restarts the WiFi on the band you pick. If this page then cannot reach the router, it goes back to the previous settings by itself after %d seconds.').format(L.env.apply_rollback || 90),
				form: f,
				back: () => this.list(),
				save: save
			}));
		});
	},

	save(n, v, before) {
		return wanform.save(n, v, this.ports, before);
	},

	remove(n) {
		wanform.removeExtras(n);
		return wan.remove(n, this.ports);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
