'use strict';
'require baseclass';
'require cortex.dom as dom';
'require uci';
'require cortex.modal as ui';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.vlanui as vui';
'require cortex.voice as voice';
'require cortex.bridge as bridge';
'require cortex.e as E';

/*
 * Settings › Internet: Bridge mode (staged by cortex/bridge.js). The box
 * shown while it is on, the dialog that turns the fibre WAN into a bridge
 * to a LAN port, and the one that undoes it.
 *
 * Reaching the router: a shared port (the default with a VLAN on the
 * fibre) stays in the LAN, so nothing changes. A whole port leaves the
 * LAN; the other LAN ports and WiFi keep the router's address. Then a
 * browser that comes through that port is refused when the port can be
 * told (the bridge table, cortex/vlanui.js wanGuard()), and taking the
 * last LAN port with a link has to be confirmed. LuCI's checked apply
 * rolls everything back by itself when the browser cannot confirm it.
 * Undoing it is applied the same way.
 *
 * The firmware must know bridge mode (its TR-069 and OMCI provisioning
 * leave a bridged WAN alone, its fibre service starts for a bridge port):
 * such firmware sends cortex.voice status cwmp.wan_bridge, so without
 * that key the dialog only explains why it cannot be turned on.
 * Licensed to the public under the Apache License 2.0.
 */

const warn = (nodes) => E('div', { 'class': 'u-sinfo warn' }, [ data.icon('triangle-alert'), E('span', {}, [].concat(nodes)) ]);

/* commit staged changes with LuCI's checked apply (rolls back what the browser cannot confirm) */
async function apply() {
	await uci.save();
	await ui.changes.init();
	ui.hideModal();
	ui.changes.apply(true);
}

/* a dialog with a primary action; act() -> Promise (false: not done, try
   again); a failure shows in the dialog */
function dialog(title, body, label, act, negative) {
	const go = E('button', { 'class': `btn ${negative ? 'cbi-button-negative' : 'cbi-button-positive'} important` }, [ label ]);
	const msg = E('p', { 'class': 'u-muted', 'role': 'status' });

	set.pending().then((n) => {
		if (n) dom.content(msg, _('%d other unsaved change(s) are applied together with this one.').format(n));
	});
	go.addEventListener('click', async () => {
		go.disabled = true;
		try {
			/* false: the form shows what to fix */
			if (await act() === false) go.disabled = false;
		}
		catch (e) {
			console.warn('cortex.bridge apply', e);
			go.disabled = false;
			msg.className = 'u-bad';
			dom.content(msg, _('The router did not accept the changes. Reload this page to try again.'));
		}
	});
	ui.showModal(title, [].concat(body, [ msg, E('div', { 'class': 'right' }, [ E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]), ' ', go ]) ]));
}

function closeOnly(title, text) {
	ui.showModal(title, [ E('p', {}, [ text ]), E('div', { 'class': 'right' }, [ E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Close') ]) ]) ]);
}

/* what to know, in plain words */
function limits() {
	return E('ul', { 'class': 'u-muted' }, [
		E('li', {}, [ _('The router behind the bridged port dials PPPoE itself, with your ISP login (user name and password), on the VLAN the bridge passes. A provider that allows two sessions per login (Tata does) lets this router keep its own session on another port too.') ]),
		E('li', {}, [ _('This router keeps its address on WiFi and the LAN ports, except a port that is bridged as a whole. Its own Internet works only through a gateway on its LAN.') ]),
		E('li', {}, [ _('The PPPoE login stays saved here, unused, so stopping Bridge mode brings the connection back as it was.') ]),
		E('li', {}, [ _('Frames on the bridge are forwarded in software (the hardware NAT does not carry them). Use an MTU of 1492 on the router behind, unless this router\'s fibre VLAN carries 1508-byte frames.') ])
	]);
}

return baseclass.extend({
	warn, closeOnly,

	/* why bridge.check() refused, in words */
	reason(why) {
		return {
			nofibre: _('Bridge mode needs the Internet connection on the fibre port. Put the WAN on the fibre first.'),
			noport: _('Pick a LAN port that is in this router\'s LAN.'),
			shared: _('Another Internet session uses the same fibre VLAN with a MAC address of its own. Remove that session first: it cannot run on a bridged VLAN.'),
			lanvlan: _('A network of this router\'s LAN uses the same VLAN ID, so the port cannot carry both. Change that network\'s VLAN ID, or bridge the whole port.'),
			used: _('Another connection already uses this VLAN on that port. Pick another port, or remove that connection first.'),
			firmware: _('This firmware does not know Bridge mode yet: its fibre service and the provider\'s TR-069 and OMCI settings would stop or undo it. Update the firmware first.')
		}[why] || null;
	},

	/* warnings: what on this router uses WAN n, which has no address in mode
	   (its name in a sentence). st: cortex.voice status or null */
	users(st, n, mode) {
		const notes = [];
		const cw = st?.cwmp;

		if (cw?.installed && cw.mode && cw.mode != 'off' && cw.interface == n)
			notes.push(warn(_('TR-069 uses %s, which has no address in %s, so it cannot reach the provider\'s server. Pick another interface (VoIP) under Settings › Phone if the provider answers there.').format(data.netLabel(n), mode)));
		if (st?.voice?.enabled && (st.voice.wan_interface || 'wan') == n)
			notes.push(warn(_('The phone registers through %s, which has no address in %s. Pick the VoIP interface as the SIP interface under Settings › Phone first.').format(data.netLabel(n), mode)));
		return notes;
	},

	/*
	 * The dialog that turns the fibre WAN into a bridge. snap: data.load()'s
	 * snapshot (the ports and the browser's port).
	 */
	async turnOn(snap) {
		const c = bridge.candidate();
		const ports = bridge.lanPorts();
		const title = _('Bridge Mode');
		const st = await voice.status();

		if (!st?.cwmp || !('wan_bridge' in st.cwmp))
			return closeOnly(title, this.reason('firmware'));
		if (!c || !ports.length)
			return closeOnly(title, this.reason(c ? 'noport' : 'nofibre'));

		const n = c.n;
		const voip = uci.get('network', bridge.VOIP);
		const hasVoip = !!voip && voip.disabled != '1';
		const f = new set.Form();
		const whole = (v) => v.use == 'port';
		const last = (v) => whole(v) && bridge.lastPort(v.lan, snap?.ports);

		f.select('lan', _('LAN Port'), ports.indexOf('lan4') >= 0 ? 'lan4' : ports[ports.length - 1],
			ports.map((p) => [ p, data.portLabel(p) ]), {
				help: _('The router behind this one plugs in here.'),
				validate: (v, all) => (whole(all) ? vui.wanGuard(snap, v) : null) || this.reason(bridge.check(c, v, whole(all) ? null : all.vid)) });
		f.radios('use', _('Port Use'), c.vid ? 'vlan' : 'port', [
			[ 'vlan', _('Share the port: only the Internet VLAN is bridged, tagged') ],
			[ 'port', _('Whole port: for a router behind that can only dial untagged, or takes every VLAN') ] ], {
				help: _('Shared: the port stays in this router\'s LAN, so this page keeps working through it. Set the same VLAN ID on the Internet connection of the router behind. Whole port: it leaves this router\'s LAN.') });
		f.text('', warn(_('No other LAN port has a cable in it. With this port bridged as a whole, nothing wired reaches this router any more: this page and SSH open only over WiFi or from another LAN port. If the router behind can dial with a VLAN ID, share the port instead.')), { show: last });
		f.check('last', '', false, _('Bridge the last LAN port in use anyway'), {
			show: last, validate: (v) => v ? null : _('Confirm this, or share the port instead.') });
		f.check('all', _('Fibre VLANs'), !c.vid, _('Pass every VLAN (untagged fibre port)'), {
			show: whole,
			help: _('For a router behind that tags the Internet VLAN itself. Off: only the VLAN below passes, untagged on the LAN port.') });
		f.input('vid', _('Fibre VLAN'), c.vid || '', {
			show: (v) => !whole(v) || !v.all, validate: (v) => set.vVlan(v),
			help: c.vid ? _('The VLAN the Internet connection uses now: %s.').format(c.vid) : _('The Internet connection uses the fibre port untagged now.') });
		if (hasVoip)
			f.check('voip', _('VoIP'), true, _('Keep the phone (VoIP) on this router'), {
				help: _('Off: this router\'s VoIP connection is turned off, for a router behind that takes the provider\'s VoIP VLAN itself (with every VLAN passed).') });

		f.refresh();
		dialog(title, [
			E('p', {}, [ _('This router stays the fibre terminal (the fibre link, the provider\'s settings and the phone) and stops dialling the Internet itself. One LAN port is joined to the fibre, so the router plugged in there connects to the provider directly.') ]),
			f.node,
			...this.users(st, n, _('Bridge mode')),
			limits(),
			E('p', {}, [ _('Applied with the automatic rollback: if this page cannot reach the router afterwards, it goes back to the previous settings by itself after %d seconds. To bridge a whole port, use this page from another LAN port or WiFi.').format(L.env.apply_rollback || 90) ])
		], _('Turn On Bridge Mode'), async () => {
			if (!f.validate())
				return false;

			const v = f.values();

			bridge.stage(c, { lan: v.lan, vid: whole(v) && v.all ? null : v.vid, tagged: !whole(v), voip: hasVoip ? v.voip : undefined });
			await apply();
		});
	},

	/* undo bridge mode b (bridge.find()) */
	undo(b) {
		const back = b.members.filter((x) => !x.vid).map((x) => data.portLabel(x.port)).join(', ');

		dialog(_('Stop Bridge Mode'), [
			E('p', {}, [ back ? _('This router dials the Internet itself again, with the login saved here, and %s goes back into its LAN. The router behind it loses its direct connection to the provider.').format(back) :
				_('This router dials the Internet itself again, with the login saved here. The router behind it loses its direct connection to the provider.') ]),
			b.ours ? '' : set.info(_('Bridge mode was set up outside this page: the connection comes back as PPPoE (or DHCP without a login) on the fibre VLAN.')),
			E('p', {}, [ _('Applied with the automatic rollback: if this page cannot reach the router afterwards, it goes back to Bridge mode by itself after %d seconds.').format(L.env.apply_rollback || 90) ])
		], _('Stop Bridge Mode'), async () => {
			bridge.unstage(b);
			await apply();
		}, true);
	},

	/* the box on the Internet page while bridge mode b is on; snap: data.load() */
	box(b, snap) {
		const port = (snap?.ports || []).find((p) => (b.lan || []).indexOf(p.device) >= 0);
		const tag = b.members.find((x) => x.vid)?.vid;

		return set.box(_('Bridge Mode'), 'cable', [
			set.info(_('Bridge mode: %s. The router behind that port dials the Internet itself; this router keeps the fibre link and the phone.').format(data.bridgeText(b))),
			set.table([
				[ _('Bridge'), () => E('strong', {}, [ data.bridgeText(b) ]) ],
				[ _('Connection'), () => data.netLabel(b.iface) ],
				[ _('Port Use'), () => tag ? _('Shared with the LAN: the router behind dials with VLAN ID %s').format(tag) : _('Whole port') ],
				[ _('LAN Port'), () => port ? set.status(port.up, port.up ? _('Connected') : _('Not Connected')) : null ]
			], [ b ], () => this.undo(b)),
			port && !port.up ? warn(_('Nothing is plugged into %s.').format(data.portLabel(port.device))) : '',
			limits()
		], [ [ _('Stop Bridge Mode'), () => this.undo(b) ] ], 'internet-bridge');
	}
});
