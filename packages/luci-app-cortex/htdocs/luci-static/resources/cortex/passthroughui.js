'use strict';
'require baseclass';
'require cortex.dom as dom';
'require rpc';
'require uci';
'require cortex.modal as ui';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.wan as wan';
'require cortex.voice as voice';
'require cortex.bridge as bridge';
'require cortex.bridgeui as brui';
'require cortex.net as net';
'require cortex.e as E';

/*
 * Settings › Internet: Passthrough (package g2425g-passthrough). This
 * router dials PPPoE on the fibre and gives the public IPv4 address (DHCP)
 * and the IPv6 prefix (DHCPv6) to the router behind a LAN port, without
 * NAT. The box with its state while it is on, and the dialogs that try,
 * keep and stop it.
 *
 * The router does all of it: cortex.passthrough stages, applies and undoes
 * the settings, so nothing here goes through uci or LuCI's apply. A trial
 * takes the place of the checked apply: the router goes back by itself when
 * the time is over or when it restarts, unless it is kept.
 *
 * What counts as passthrough is data.js passthroughOf() / passthroughWan().
 * Without the rpcd object (older firmware, package not installed) status()
 * is null and the page offers nothing.
 * Licensed to the public under the Apache License 2.0.
 */

const OBJ = 'cortex.passthrough';
const callStatus = rpc.declare({ object: OBJ, method: 'status', expect: { '': {} } });
const callEnable = rpc.declare({ object: OBJ, method: 'enable', params: [ 'downstream', 'vlan' ], expect: { '': {} } });
const callTrial = rpc.declare({ object: OBJ, method: 'trial', params: [ 'minutes', 'downstream', 'vlan' ], expect: { '': {} } });
const callConfirm = rpc.declare({ object: OBJ, method: 'confirm', expect: { '': {} } });
const callRevert = rpc.declare({ object: OBJ, method: 'revert', expect: { '': {} } });

/* the only connection the router can pass through */
const WAN = 'wan';
/* minutes of a trial */
const TRIAL_MIN = 60;
/* the router reloads its network: seconds to wait for what was asked */
const SETTLE_S = 40;
/* seconds between two looks at the state while the box is shown, without the router's stream */
const POLL_S = 10;

const NO_ANSWER = _('The router did not answer. Reload this page to try again.');
const sleep = (s) => new Promise((ok) => setTimeout(ok, s * 1000));
const status = () => set.quiet(callStatus(), null).then((r) => typeof r?.configured == 'boolean' ? r : null);

/* the router's error words in plain words (g2425g-passthrough) */
function reason(why) {
	return {
		nowan: _('Passthrough needs a PPPoE connection on the fibre port. Set the WAN up as PPPoE on the fibre first.'),
		nologin: _('The Internet connection has no PPPoE user name and password. Add them first: this router dials in Passthrough.'),
		badvlan: set.vVlan(''),
		noport: _('Pick a LAN port that is in this router\'s LAN.'),
		novlan: _('Bridge mode passes every VLAN of the fibre, so the router cannot know which one to dial on. Stop Bridge mode and set the WAN up as PPPoE with its VLAN ID first.'),
		shared: _('Another Internet connection uses the same fibre VLAN. Remove that connection first.'),
		lanport: _('This LAN port is in use as a whole. Pick another port, or use a VLAN ID on it.'),
		lanvlan: _('A network of this router\'s LAN uses the same VLAN ID, so the port cannot carry both. Pick another VLAN ID, or change that network\'s.'),
		used: _('Another connection already uses this VLAN on that port. Pick another port, or remove that connection first.'),
		exists: _('Parts of an earlier Passthrough setup are still in the settings, so it was not turned on.'),
		nozone: _('The Internet connection is in no firewall zone. Put it in the "wan" zone first.'),
		already: _('Passthrough is on already. Reload this page to see it.'),
		notrial: _('No trial is running any more: Passthrough was kept or has ended. Reload this page to see it.'),
		notours: _('Passthrough was set up outside this page, so the router has no earlier settings to go back to. Undo it where it was set up.')
	}[why] || null;
}

/* ask the router for a change, then wait until its status shows it (its
   network reloads meanwhile, so an answer can get lost); -> null, or what
   to tell the user */
async function change(call, done) {
	const r = await set.quiet(call(), null);

	if (r?.error) {
		console.warn(OBJ, r.error);
		return reason(r.error) || _('The router did not accept the changes. Reload this page to try again.');
	}

	for (let i = 0; i < SETTLE_S; i++) {
		const st = await status();

		if (st && done(st))
			return null;
		await sleep(1);
	}

	return NO_ANSWER;
}

/* a dialog with a primary action; act() -> Promise of null (done: the page
   loads again), false (the form shows what to fix) or a text to show */
function dialog(title, body, label, act, negative) {
	const go = E('button', { 'class': `btn ${negative ? 'cbi-button-negative' : 'cbi-button-positive'} important` }, [ label ]);
	const msg = E('p', { 'class': 'u-muted', 'role': 'status' });

	go.addEventListener('click', async () => {
		const here = net.here();

		go.disabled = true;
		msg.className = 'u-muted';
		dom.content(msg, [ _('The router is changing its settings. This can take half a minute.') ]);

		/* the router commits the settings itself: changes waiting in this
		   browser would be applied on top of what it wrote */
		const why = await set.pending() ? _('There are unsaved changes. Apply or discard them first.') : await act();

		/* the user went to another page meanwhile: that one stays */
		if (!here())
			return;
		if (why === null) {
			ui.hideModal();
			return location.reload();
		}

		go.disabled = false;
		msg.className = 'u-bad';
		dom.content(msg, [ why || '' ]);
	});
	ui.showModal(title, [].concat(body, [ msg, E('div', { 'class': 'right' }, [ E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]), ' ', go ]) ]));
}

/* what to know, in plain words; tag: the VLAN ID on the LAN port or null */
function limits(tag) {
	return E('ul', { 'class': 'u-muted' }, [
		E('li', {}, [ tag ? _('On the router behind, set the Internet connection to DHCP (automatic IP) with VLAN ID %s, not to PPPoE. For IPv6, turn on DHCPv6 with prefix delegation.').format(tag) :
			_('On the router behind, set the Internet connection to DHCP (automatic IP), not to PPPoE. For IPv6, turn on DHCPv6 with prefix delegation.') ]),
		E('li', {}, [ _('Nothing is filtered or translated here: the router behind is the firewall for everything after it.') ]),
		E('li', {}, [ _('This router keeps its address on WiFi and the LAN ports. Its own Internet works only through a gateway on its LAN.') ]),
		E('li', {}, [ _('When the connection is dialled again, the provider can give a new address and prefix. The router behind takes them within a few minutes.') ])
	]);
}

const row = (label, node) => E('div', { 'class': 'u-frow' }, [ E('div', { 'class': 'u-flabel' }, [ label ]), E('span', {}, [].concat(node)) ]);
const muted = (text) => E('span', { 'class': 'u-muted' }, [ ` · ${text}` ]);

/* has the router behind taken the address / the prefix? -> true or false */
const tookV4 = (st) => !!st.lease && st.lease.address == st.address && st.lease.expires > 0;
const tookV6 = (st) => !!st.prefix && st.prefix_client?.prefix == st.prefix;

/* the shown box: { node, draw(st) }; one poll for the page */
let shown = null, polling = false;

return baseclass.extend({
	WAN, TRIAL_MIN, status, reason, tookV4, tookV6,

	/* passthrough as it is in the settings: data.passthroughWan() with s
	   (the interface), or null */
	find() {
		const p = data.passthroughWan(uci.sections('network'));

		return p ? Object.assign(p, { s: uci.get('network', p.iface) }) : null;
	},

	/*
	 * Can the router's WAN be passed through now? st: status(). ->
	 * { n, vid, bridged } or null. bridged: Bridge mode's { device,
	 * downstream }, whose ports are used; else the WAN dials PPPoE on the
	 * fibre and the LAN port is asked for.
	 */
	candidate(st) {
		if (!st || st.configured)
			return null;
		if (st.candidate)
			return { n: WAN, vid: data.vlanDev(st.candidate.device).vid, bridged: st.candidate };

		const c = bridge.candidate();

		return c?.n == WAN && c.s.proto == 'pppoe' && c.s.device == c.dev ? { n: c.n, vid: c.vid, bridged: null } : null;
	},

	/* the dialog that turns passthrough on; snap: data.load()'s snapshot */
	async turnOn(snap) {
		const title = _('Passthrough');
		const st = await status();
		const c = this.candidate(st);
		const ports = bridge.lanPorts();

		if (!c)
			return brui.closeOnly(title, !st ? NO_ANSWER : reason(st.configured ? 'already' : 'nowan'));
		if (!c.bridged && !ports.length)
			return brui.closeOnly(title, reason('noport'));

		const f = new set.Form();
		const br = c.bridged && data.vlanDev(c.bridged.downstream);

		if (br)
			f.text(_('LAN Port'), E('span', {}, [ br.vid ? _('%s (VLAN %s)').format(data.portLabel(br.port), br.vid) : data.portLabel(br.port) ]), {
				help: _('The port Bridge mode uses now. Bridge mode ends, and comes back when Passthrough is stopped.') });
		else {
			/* a port with a cable first: the router behind is often there already */
			const up = ports.filter((p) => (snap?.ports || []).some((x) => x.device == p && x.up));

			f.select('lan', _('LAN Port'), up.length == 1 ? up[0] : ports.indexOf('lan4') >= 0 ? 'lan4' : ports[ports.length - 1],
				ports.map((p) => [ p, data.portLabel(p) ]), {
					help: _('The router behind this one plugs in here. The port stays in this router\'s LAN too.'),
					validate: (v, all) => reason(bridge.checkPort(v, all.vid)) });
			f.input('vid', _('VLAN ID'), c.vid || '', { validate: (v) => set.vVlan(v),
				help: _('Set the same VLAN ID on the Internet connection of the router behind.') });
		}
		f.radios('start', _('Start'), 'trial', [
			[ 'trial', _('Try it for %d minutes: the router goes back by itself unless you keep it').format(TRIAL_MIN) ],
			[ 'keep', _('Turn it on for good, without a trial') ] ], {
				help: _('A restart during the trial also brings the previous settings back.') });
		f.refresh();

		dialog(title, [
			E('p', {}, [ _('This router dials the Internet and passes the public address to another router behind it, which then works as if the provider\'s line were plugged into it.') ]),
			f.node,
			c.bridged && !c.vid ? brui.warn(_('Bridge mode passes every VLAN of the fibre now, so this router would dial without a VLAN ID. If your provider needs one, stop Bridge mode first.')) : '',
			...brui.users(await voice.status(), c.n, _('Passthrough')),
			limits(br ? br.vid : null),
			E('p', {}, [ _('The Internet stops for a moment while the router changes over.') ])
		], _('Turn On Passthrough'), async () => {
			if (!f.validate())
				return false;

			const v = f.values();
			const to = br ? [] : [ v.lan, +v.vid ];

			return change(() => v.start == 'keep' ? callEnable(...to) : callTrial(TRIAL_MIN, ...to), (x) => x.configured);
		});
	},

	/* end the trial and keep passthrough; st: status() */
	keep(st) {
		dialog(_('Keep Passthrough'), [
			E('p', {}, [ _('Passthrough stays on, also after a restart, until you stop it here.') ]),
			tookV4(st) ? '' : brui.warn(_('The router behind has not taken the public address yet. Check its Internet connection first.'))
		], _('Keep Passthrough'), () => change(callConfirm, (x) => x.configured && x.trial_left == null));
	},

	/* start the time of the running trial again */
	extend() {
		dialog(_('Passthrough Trial'), [ E('p', {}, [ _('The trial runs for another %d minutes from now.').format(TRIAL_MIN) ]) ],
			_('Try %d More Minutes').format(TRIAL_MIN), () => change(() => callTrial(TRIAL_MIN), (x) => x.trial_left != null));
	},

	/* turn passthrough off: the router puts the previous settings back */
	stop() {
		dialog(_('Stop Passthrough'), [
			E('p', {}, [ _('The router goes back to its settings from before Passthrough. The router behind loses the public address.') ])
		], _('Stop Passthrough'), () => change(callRevert, (x) => !x.configured), true);
	},

	/* the state in rows; p: find(), st: status() */
	rows(p, st, snap) {
		const up = st.session == 'up';
		const why = up ? null : wan.downWhy({ up: false, interface: p.iface, errors: st.error ? [ { code: st.error } ] : [] });
		const session = set.status(up, up ? _('Connected') : _('Not connected'));
		const port = (snap?.ports || []).find((x) => x.device == p.port);
		const flows = st.offloaded || {};

		if (up && st.uptime != null) session.append(muted(data.fmtDuration(st.uptime)));
		if (why) { session.append(muted(why[0])); session.dataset.tip = why[1]; }

		return [
			row(_('Internet Session'), session),
			row(_('Path'), [ data.passthroughText(p), port && !port.up ? muted(_('nothing is plugged into %s').format(data.portLabel(p.port))) : '' ]),
			row(_('Public IPv4 Address'), !st.address ? '-' : [ st.address, tookV4(st)
				? muted(_('taken by the router behind (%s)').format(String(st.lease.mac).toUpperCase()))
				: muted(_('not taken by the router behind yet')) ]),
			row(_('IPv6 Prefix'), st.ipv6 === false ? _('Off') : !st.prefix ? (up ? _('None from the provider yet') : '-') : [ st.prefix,
				muted(tookV6(st) ? _('taken by the router behind') : st.prefix_client?.prefix ? _('the router behind still has the previous one') :
					_('not taken by the router behind yet')) ]),
			row(_('Offloaded Connections'), _('%d IPv4, %d IPv6').format(flows.v4 || 0, flows.v6 || 0))
		];
	},

	/* the box on the Internet page while passthrough p (find()) is on; st:
	   status() or null; snap: data.load() */
	box(p, st, snap) {
		const node = E('div', { 'data-own': '' });
		const draw = (now) => {
			if (!now)
				return dom.content(node, [ set.info(NO_ANSWER) ]);
			/* the trial ended, or it was turned off elsewhere */
			if (!now.configured)
				return dom.content(node, [ set.info(_('Passthrough has ended and the previous settings are back. Reload this page to see them.')) ]);

			const trial = now.trial_left != null;

			dom.content(node, [
				trial ? brui.warn(_('Trial: the previous settings come back by themselves in %s, or when the router restarts. Keep Passthrough once the router behind is online.').format(data.fmtDuration(now.trial_left))) :
					set.info(_('This router dials the Internet and passes the public address to the router behind it.')),
				...this.rows(p, now, snap),
				limits(p.tag),
				set.links([
					trial ? [ _('Keep Passthrough'), () => this.keep(now) ] : null,
					trial ? [ _('Try %d More Minutes').format(TRIAL_MIN), () => this.extend() ] : null,
					[ _('Stop Passthrough'), () => this.stop() ]
				])
			]);
		};

		draw(st);
		/* the box on the page stays the one that is drawn (cortex/renew.js) */
		if (!shown?.node.isConnected)
			shown = { node, draw };
		if (!polling) {
			polling = true;
			data.follow(() => shown.node.isConnected ? status().then((now) => shown.draw(now)) : Promise.resolve(), POLL_S, { on: null, feed: 'passthrough', rest: 60 });
			net.onLeave(() => { polling = false; });
		}

		return set.box(_('Passthrough'), 'cable', [ node ], null, 'internet-passthrough');
	}
});
