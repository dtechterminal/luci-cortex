'use strict';
'require view';
'require dom';
'require uci';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.vlan as vlan';
'require cortex.vlanui as vui';
'require cortex.hw as hw';
'require cortex.speedtest as speedtest';
'require cortex.latency as latency';
'require ui';

/*
 * Settings > Internet: WAN connections (DHCP, static, PPPoE) on a port of
 * this router, optionally VLAN-tagged, in the "wan" firewall zone, and the
 * fibre (GPON) port: its status, the ONT identity from flash and the
 * bring-up progress (read-only), flow offloading (fw4 flow_offloading and
 * flow_offloading_hw) and the speed test schedule and history
 * (cortex/speedtest.js). Edits are staged as UCI changes. Licensed to the
 * public under the Apache License 2.0.
 */

const WAN_PROTO = /^(dhcp|dhcpv6|pppoe|pppoa|3g|qmi|ncm|mbim|wwan|modemmanager|static)$/;
const TYPE = { dhcp: 'DHCP', static: _('Static IP'), pppoe: 'PPPoE', dhcpv6: 'DHCPv6' };
const CONNECTIONS = [ [ 'dhcp', _('Automatic (DHCP)') ], [ 'static', TYPE.static ], [ 'pppoe', TYPE.pppoe ] ];
const dnsServers = (value) => value.split(/[\s,]+/).filter(Boolean);

return view.extend({
	load() {
		return Promise.all([ set.useStyles(), uci.load([ 'network', 'firewall', 'system' ]), set.ifaces(), set.ports(), data.load(), hw.gpon(), hw.gponStatus(),
			speedtest.schedule(), speedtest.history(20), hw.offload(), latency.status() ]);
	},

	render([ , , ifaces, ports, snap, gpon, gst, sched, hist, off, lat ]) {
		const fibre = location.hash == '#fibre';
		const speed = location.hash == '#speedtest';
		const accel = location.hash == '#offload';
		const latHash = location.hash == '#latency';

		this.off = off;
		this.lat = lat;
		this.sched = sched;
		this.hist = hist || [];
		this.gpon = gpon;
		this.gst = gst;
		this.live = {};
		ifaces.forEach((i) => this.live[i.interface] = i);
		this.ports = ports.map((p) => p.device).filter(Boolean);
		this.snap = snap;
		this.root = E('div', { 'class': 'u-set' });
		if (location.hash == '#new') this.edit(null); else this.list();

		if (fibre || speed || accel || latHash)
			requestAnimationFrame(() => document.getElementById(fibre ? 'u-fibre' : speed ? 'u-speedtest' : latHash ? 'u-latency' : 'u-offload')?.scrollIntoView());

		return this.root;
	},

	wanZone() {
		return uci.sections('firewall', 'zone').filter((z) => z.name == 'wan')[0];
	},

	/* WAN connections: interfaces in the wan zone with a WAN protocol */
	wans() {
		const zn = L.toArray(this.wanZone()?.network);

		return uci.sections('network', 'interface').filter((s) => zn.indexOf(s['.name']) >= 0 && WAN_PROTO.test(s.proto || ''));
	},

	bridge() {
		return uci.sections('network', 'device').filter((d) => d.name == 'br-lan')[0];
	},

	portName(dev) {
		return dev ? `${data.portLabel(dev)} (${dev})` : '-';
	},

	/*
	 * IT01/IT02, the 10.6 page: the WAN table (its header and Create New
	 * stay when nothing is configured; the LAN-gateway disclosure sits
	 * below it), the port table with each port's WAN assignment, then Flow
	 * Control and Automatic Speed Test. Offloading, fibre bring-up, speed
	 * test history and latency targets are under Advanced.
	 */
	list() {
		history.replaceState(null, '', location.pathname);
		const wans = this.wans();
		const gw = this.snap?.uplink;
		const lat = (s) => {
			const t = this.lat?.targets?.filter((x) => x.enabled !== false && x.current != null)[0];

			return this.live[s['.name']]?.up && t ? `${Math.round(t.current)} ms` : null;
		};
		const cols = [
			[ _('ISP'), () => null ],
			[ _('Name'), (s) => set.status(this.live[s['.name']]?.up, s['.name'].toUpperCase()) ],
			[ _('Interface'), (s) => TYPE[s.proto] || s.proto ],
			[ _('IPv4 Address'), (s) => (this.live[s['.name']]?.['ipv4-address'] || []).map((a) => a.address)[0] ],
			[ _('IPv6 Address'), (s) => (this.live[`${s['.name']}6`]?.['ipv6-address'] || this.live[s['.name']]?.['ipv6-address'] || []).map((a) => a.address)[0] ],
			[ _('Port'), (s) => { const [ dev, vid ] = String(s.device || '').split('.'); return dev ? `${data.portLabel(dev)}${vid ? ` · VLAN ${vid}` : ''}` : null; } ],
			[ _('Uptime'), (s) => this.live[s['.name']]?.uptime ? data.fmtDuration(this.live[s['.name']].uptime) : null ],
			[ _('Peak Util.'), () => null ],
			[ _('Latency'), lat ]
		];
		const wanOf = (dev) => wans.filter((s) => String(s.device || '').split('.')[0] == dev).map((s) => s['.name'].toUpperCase());
		const portRows = (this.snap?.ports || []);
		const advanced = this.advanced ??= !!location.hash;
		const adv = E('div', { 'class': 'u-it-adv', 'hidden': advanced ? null : '' }, [
			E('div', { 'id': 'u-offload' }, set.box(_('Flow Offloading'), 'cpu', this.offload(), [ [ _('Acceleration notes on GitHub'), `${hw.NOTES}hw-accel.md` ] ], 'internet-offload')),
			this.fibre(),
			/* speed test (package cortex-speedtest): only when it is installed */
			this.sched ? E('div', { 'id': 'u-speedtest' }, set.box(_('Speed Test'), 'gauge',
				speedtest.settings(set, this.sched, this.hist, () => ui.changes.init()), null, 'internet-speedtest')) : '',
			/* internet latency targets (package cortex-latency): applied at once, no Save & Apply */
			this.lat ? E('div', { 'id': 'u-latency' }, set.box(_('Internet Latency'), 'activity',
				latency.settings(set, this.lat), [ [ _('Dashboard'), L.url('admin/dashboard') ] ], 'internet-latency')) : '',
			set.links([ [ _('Interfaces (LuCI)'), L.url('admin/network/network') ], [ _('Diagnostics (LuCI)'), L.url('admin/network/diagnostics') ] ])
		]);
		const fold = E('button', { 'type': 'button', 'class': 'u-fold', 'aria-expanded': String(advanced), 'click': (ev) => {
			this.advanced = adv.hidden;
			adv.hidden = !adv.hidden;
			ev.currentTarget.setAttribute('aria-expanded', String(!adv.hidden));
		} }, [ _('Advanced'), data.icon('chevron-down') ]);
		const fc = E('span', { 'class': 'u-it-fc' }, [ '…' ]);

		/* Flow Control: Ethernet pause-frame negotiation, read from the WAN-capable ports */
		Promise.all(portRows.map((p) => data.devStatus(p.device))).then((all) => {
			const known = all.filter((d) => d?.['flow-control']);
			const on = known.filter((d) => d['flow-control'].autoneg).length;

			dom.content(fc, [ E('input', { 'type': 'checkbox', 'disabled': '', 'checked': known.length && on == known.length ? '' : null,
				'aria-label': _('Flow Control') }), ' ', E('span', { 'class': 'u-muted' }, [ known.length ?
				_('Pause frames are negotiated by the port hardware (%d of %d ports).').format(on, known.length) : _('Not reported by the ports.') ]) ]);
		});

		dom.content(this.root, [
			set.box(null, null, [
				set.table(cols, wans, (s) => this.edit(s)),
				wans.length ? '' : E('div', { 'class': 'u-sempty u-it-none' }, [
					_('No Internet connection is configured on this router.'), ' ',
					gw ? _('It reaches the Internet through %s on %s.').format(gw.gateway, String(gw.iface.interface).toUpperCase()) : ''
				])
			], [ [ _('Create New'), () => this.edit(null) ] ]),
			E('div', { 'class': 'u-it-ports' }, [
				set.table([
					[ _('Port'), (p) => p.label ],
					[ _('Name'), (p) => p.device ],
					[ _('WAN Assignment'), (p) => wanOf(p.device).join(', ') || null ],
					[ _('Speed'), (p) => p.up && p.speed ? (p.speed >= 1000 ? `${p.speed / 1000} GbE` : `${p.speed} Mbps`) : null ],
					[ _('Connection'), (p) => p.up ? _('Connected') : _('Not Connected') ]
				], portRows),
				E('div', { 'class': 'u-frow' }, [ E('div', { 'class': 'u-flabel' }, [ _('Flow Control') ]), fc ]),
				E('div', { 'class': 'u-frow' }, [ E('div', { 'class': 'u-flabel' }, [ _('Automatic Speed Test') ]), E('span', { 'class': 'u-it-fc' }, [
					E('input', { 'type': 'checkbox', 'disabled': '', 'checked': this.sched?.enabled ? '' : null, 'aria-label': _('Automatic Speed Test') }), ' ',
					E('span', { 'class': 'u-muted' }, [ this.sched ? (this.sched.enabled ? _('Scheduled. Change it under Advanced › Speed Test.') : _('Off. Turn it on under Advanced › Speed Test.')) :
						_('The speed test is not installed.') ]) ]) ])
			]),
			set.info(_('Per-provider WAN SLA and utilization history are unavailable. Live interface information and speed-test results are shown separately.')),
			fold,
			adv
		]);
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
		], { help: hwOk ? _('Hardware: the packet engine forwards Ethernet flows by itself. Flows it cannot carry, such as Wi-Fi, stay on the software path.') : hwWhy });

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

	/* Fibre (GPON): no driver yet; identity and progress, read-only */
	fibre() {
		const g = this.gpon;
		const ri = g?.ri || {};
		const f = new set.Form();
		const up = !!g?.pon?.supported;
		const st = this.gst;
		const t = hw.gponText(st);

		if (st) {
			f.head(_('Fibre Link'));
			f.text(_('Laser'), E('strong', {}, [ t.laser || '—' ]), { help: _('This firmware only receives: the transmitter is held off in hardware (TX_DISABLE) and nothing is sent to the provider.') });
			f.text(_('TX Disable'), t.txdis);
			f.text(_('Receive Power'), t.rx);
			f.text(_('Signal'), t.los);
			f.text(_('Downstream Sync'), t.sync);
			f.text(_('ONU State'), t.onu);
			f.text(_('Optics Temperature'), t.temp);
			f.text(_('Optics Voltage'), t.volt);
			f.text(_('Drivers Loaded'), t.loaded);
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
		else {
			f.text(_('ONT Identity'), g ? _('This firmware does not expose the "ri" flash partition.') : _('Not available.'));
		}

		return E('div', { 'id': 'u-fibre' }, set.box(_('Fibre (GPON)'), 'cable', [
			st && t.laser ? E('div', { 'class': 'u-sinfo u-laser' }, [ data.icon('shield'), E('strong', {}, [ t.laser ]) ]) : '',
			st ? set.info(_('Fibre WAN is not available yet: this is a receive-only monitor. Connect the router to the Internet through a modem or ONT on an Ethernet port, or through the LAN gateway.')) : '',
			st?.halted ? E('div', { 'class': 'u-sinfo warn' }, [ data.icon('triangle-alert'), E('span', {}, [ _('The fibre monitor stopped itself: %s').format(st.halt_reason || _('no reason given')) ]) ]) : '',
			st ? '' : E('div', { 'class': `u-sinfo${up ? '' : ' warn'}` }, [
				data.icon(up ? 'info' : 'triangle-alert'),
				E('span', {}, [ up ? _('A fibre (PON) driver is loaded. Fibre WAN is still experimental.')
					: _('Fibre WAN is not supported yet: this firmware has no driver for the fibre port. Connect the router to the Internet through a modem or ONT on an Ethernet port (above), or through the LAN gateway.') ])
			]),
			E('details', { 'class': 'u-hw-details' }, [
				E('summary', {}, [ _('Fibre hardware details') ]),
				f.node,
				E('div', { 'class': 'u-fhead' }, [ _('Progress') ]),
				hw.steps(hw.gponSteps(st))
			])
		], [ [ _('GPON notes on GitHub'), `${hw.NOTES}gpon.md` ] ], 'net-fibre'));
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

		if (s && !CONNECTIONS.some(([ id ]) => id === s.proto)) {
			dom.content(this.root, [
				set.info(_('The %s connection uses %s. Manage it in the full interface settings.').format(n.toUpperCase(), TYPE[s.proto] || s.proto)),
				set.links([ [ _('Back to Internet'), () => this.list() ], [ _('Interface settings'), L.url('admin/network/network') ] ])
			]);
			return;
		}

		const f = new set.Form();
		const [ port, vid ] = String(s?.device || '').split('.');
		const br = L.toArray(this.bridge()?.ports);
		const ports = new Set(this.ports);
		if (port) ports.add(port);

		const up = (p) => this.snap?.ports?.find((x) => x.device === p)?.up;
		const guarded = (p) => p && p !== port ? vui.wanGuard(this.snap, p) : null;
		const companion = n ? uci.get('network', `${n}6`) : null;
		const v6 = n ? (s.proto === 'pppoe' ? s.ipv6 === 'auto' || s.ipv6 === '1' : companion?.proto === 'dhcpv6') : true;
		const dns = L.toArray(s?.dns).join(' ');
		const [ address, prefix ] = s?.proto === 'static' ? (set.cidr(s) || '').split('/') : [];
		const isStatic = (v) => v.proto === 'static';
		const isPppoe = (v) => v.proto === 'pppoe';

		f.select('port', _('Internet Port'), port || '',
			[ [ '', _('Select a port') ], ...Array.from(ports, (p) => [ p, up(p) ? _('%s (link active)').format(data.portLabel(p)) : data.portLabel(p) ]) ], {
				validate: (v, all) => !v ? _('Select the port connected to your modem or ONT.') : all.override ? null : guarded(v),
				help: br.length ? _('Connect your modem or ONT here. This port will stop serving local devices.') : _('Select the port connected to your modem or ONT.')
			});
		f.check('override', _('Access warning'), false, _('I have another way to reach the router. Use this port anyway.'),
			{ show: (v) => !!guarded(v.port) });
		f.radios('proto', _('Connection Type'), s?.proto || 'dhcp', CONNECTIONS);
		f.input('address', _('IPv4 Address'), address, { show: isStatic, validate: (v) => set.vIp(v, true) });
		f.input('netmask', _('Subnet Mask'), prefix ? set.bits2mask(Number(prefix)) : '', { show: isStatic, placeholder: '255.255.255.0',
			validate: (v) => set.IP4.test(v) && set.mask2bits(v) > 0 && set.bits2mask(set.mask2bits(v)) === v ? null : _('Enter a valid subnet mask, such as 255.255.255.0.') });
		f.input('gateway', _('Gateway'), s?.gateway || '', { show: isStatic, validate: (v) => set.vIp(v, true) });
		f.input('user', _('PPPoE Username'), s?.username || '', { show: isPppoe, validate: (v) => v ? null : _('Enter the username from your provider.') });
		f.input('pass', _('PPPoE Password'), s?.password || '', { show: isPppoe, password: true, trim: false });

		f.fold();
		f.check('tagged', _('VLAN Tag'), !!vid, _('My provider supplied a VLAN ID'), { adv: true });
		f.input('vlan', _('VLAN ID'), vid || '', { adv: true, show: (v) => v.tagged,
			validate: (v) => /^\d+$/.test(v) && +v >= 1 && +v <= 4094 ? null : _('Enter a VLAN ID from 1 to 4094.') });
		f.radios('dnsmode', _('DNS'), dns || s?.peerdns === '0' ? 'manual' : 'auto',
			[ [ 'auto', _('Automatic') ], [ 'manual', _('Manual') ] ], { adv: true, show: (v) => !isStatic(v) });
		f.input('dns', _('DNS Servers'), dns, { adv: true, show: (v) => v.dnsmode === 'manual' || isStatic(v),
			help: _('Separate IPv4 addresses with a comma or space.'),
			validate: (v, all) => {
				const servers = dnsServers(v);
				return (servers.length || isStatic(all)) && servers.every((ip) => set.IP4.test(ip)) ? null : _('Enter one or more IPv4 addresses.');
			} });
		f.check('v6', _('IPv6'), v6, _('Request an IPv6 address and prefix'), { adv: true,
			validate: (v, all) => v && !isPppoe(all) && companion && companion.proto !== 'dhcpv6' ?
				_('Another interface already uses this connection’s IPv6 companion name.') : null });
		f.input('mtu', _('MTU'), s?.mtu || '', { adv: true, placeholder: '1500', validate: (v) => !v || (/^\d+$/.test(v) && +v >= 576 && +v <= 9200) ? null : _('Enter 576-9200.') });

		if (!n) {
			const taken = new Set(uci.sections('network', 'interface').map((x) => x['.name']));
			let name = 'wan';
			for (let suffix = 2; taken.has(name) || taken.has(`${name}6`); suffix++)
				name = `wan${suffix}`;

			f.input('name', _('Profile Name'), name, { adv: true, validate: (v, all) => set.vName(v) ||
				(taken.has(v) ? _('This profile name is already used.') :
					all.v6 && !isPppoe(all) && taken.has(`${v}6`) ? _('Choose a different name. Its IPv6 companion name is already used.') : null) });
		}

		dom.content(this.root, set.editor({
			title: n ? n.toUpperCase() : _('Set Up Internet'),
			creating: !n,
			setup: true,
			applyLabel: !n ? _('Create Connection') : null,
			note: !n ? _('If applying this connection cuts off access to the router, it rolls the changes back.') : null,
			form: f,
			back: () => this.list(),
			save: (v) => this.save(n, v),
			remove: n ? () => this.remove(n) : null,
			removeLabel: _('Remove Connection'),
			removeText: _('Remove the Internet connection %s?').format(n?.toUpperCase())
		}));
	},

	save(n, v) {
		const name = n || v.name;
		const put = set.put;
		const dev = v.tagged ? `${v.port}.${v.vlan}` : v.port;
		const dnsl = dnsServers(v.dns);
		const z = this.wanZone();
		const join = (x) => { if (z && L.toArray(z.network).indexOf(x) < 0) put('firewall', z['.name'], 'network', L.toArray(z.network).concat([ x ])); };

		if (!n) {
			uci.add('network', 'interface', name);
			join(name);
		}

		put('network', name, 'proto', v.proto);
		put('network', name, 'device', dev);

		const want = {};

		if (v.proto == 'static')
			Object.assign(want, { ipaddr: v.address, netmask: v.netmask, gateway: v.gateway });
		else if (v.proto == 'pppoe') {
			Object.assign(want, { username: v.user, password: v.pass, ipv6: v.v6 ? 'auto' : '0' });
		}

		[ 'ipaddr', 'netmask', 'gateway', 'username', 'password', 'ipv6' ].forEach((k) => put('network', name, k, want[k]));

		put('network', name, 'peerdns', v.proto != 'static' && v.dnsmode == 'manual' ? '0' : null);
		put('network', name, 'dns', v.dnsmode == 'manual' || v.proto == 'static' ? dnsl : null);
		put('network', name, 'mtu', v.mtu);

		/* IPv6 over DHCP/static: a companion "<name>6" DHCPv6 interface */
		const six = `${name}6`;

		if (v.v6 && v.proto != 'pppoe') {
			if (!uci.get('network', six)) {
				uci.add('network', 'interface', six);
				join(six);
			}

			put('network', six, 'proto', 'dhcpv6');
			put('network', six, 'device', dev);
		}
		else if (uci.get('network', six)?.proto == 'dhcpv6') {
			this.remove(six);
		}

		/* the port leaves the LAN bridge */
		const b = this.bridge();

		if (b && L.toArray(b.ports).indexOf(v.port) >= 0) {
			const vm = vlan.model(vui.io);	/* before the port list changes */
			const rest = L.toArray(b.ports).filter((p) => p != v.port);

			put('network', b['.name'], 'ports', rest);

			/* and every bridge VLAN (cortex/vlan.js) */
			if (vm?.filtering)
				vlan.write(vui.io, vm, { ports: rest });
		}
	},

	remove(n) {
		const s = uci.get('network', n);
		const port = String(s?.device || '').split('.')[0];

		uci.remove('network', n);
		uci.sections('firewall', 'zone').forEach((z) => {
			const l = L.toArray(z.network);

			if (l.indexOf(n) >= 0) set.put('firewall', z['.name'], 'network', l.filter((x) => x != n));
		});

		if (uci.get('network', `${n}6`)?.proto == 'dhcpv6' && n.slice(-1) != '6')
			this.remove(`${n}6`);

		/* give the port back to the LAN when nothing else uses it */
		const b = this.bridge();
		const used = uci.sections('network', 'interface').some((x) => String(x.device || '').split('.')[0] == port);

		if (b && port && this.ports.indexOf(port) >= 0 && !used && L.toArray(b.ports).indexOf(port) < 0) {
			const vm = vlan.model(vui.io);
			const all = L.toArray(b.ports).concat([ port ]);

			set.put('network', b['.name'], 'ports', all);

			/* back as Default untagged + Allow All */
			if (vm?.filtering)
				vlan.write(vui.io, vm, { ports: all });
		}
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
