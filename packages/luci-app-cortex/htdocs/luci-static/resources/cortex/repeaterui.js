'use strict';
'require baseclass';
'require cortex.dom as dom';
'require uci';
'require cortex.modal as ui';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.repeater as repeater';
'require cortex.e as E';

/*
 * Settings › Internet: the WiFi repeater (staged by cortex/repeater.js).
 * The box of a repeater (what it extends, where this router answers now,
 * the limits), the dialog that turns a connected WiFi Internet connection
 * into a repeater, and the one that undoes it (back to routed, or removed).
 *
 * Reaching the router: the switch keeps the LAN's address, so the browser
 * that applies it (on a LAN address it still holds) confirms LuCI's
 * checked apply, and a result the browser cannot reach rolls back by
 * itself. Afterwards devices get the main router's addresses and reach
 * this router at the address the main router gave it. Undoing it from that
 * address cannot be confirmed (the route back goes away), so that one is
 * applied without rollback and the page waits for the LAN address.
 * Licensed to the public under the Apache License 2.0.
 */

const warn = (nodes) => E('div', { 'class': 'u-sinfo warn' }, [ data.icon('triangle-alert'), E('span', {}, [].concat(nodes)) ]);
const link = (a) => E('a', { 'href': `http://${a}/`, 'target': '_blank', 'rel': 'noopener' }, [ `http://${a}/` ]);
const bandName = (radio) => data.BAND[data.bandOf(uci.get('wireless', radio))] || radio || '-';
const hostname = () => uci.get_first('system', 'system', 'hostname') || 'OpenWrt';

/* the limits, in plain words */
function limits() {
	return E('ul', { 'class': 'u-muted' }, [
		E('li', {}, [ _('The repeater relays IPv4 between the two networks (relayd, a pseudo-bridge), not a true bridge. Casting, printers and other device discovery (mDNS) may not always work across it.') ]),
		E('li', {}, [ _('The 5 GHz radio cannot use radar channels (52-144). If the main router is on one, use 2.4 GHz.') ]),
		E('li', {}, [ _('It is one network now: devices on the main router\'s network can reach this router\'s web page and SSH too.') ]),
		E('li', {}, [ _('Other local networks of this router (a guest network, for example) have no Internet while it is a repeater, unless it has another Internet connection.') ]),
		E('li', {}, [ _('Traffic through the repeater is forwarded in software (the hardware NAT covers the wired and fibre ports only).') ])
	]);
}

/* commit staged changes: checked (LuCI rolls back what the browser cannot
   confirm), or unchecked and wait for the router at address to */
async function apply(checked, to, msg) {
	await uci.save();
	if (checked) {
		await ui.changes.init();
		ui.hideModal();
		ui.changes.apply(true);
		return;
	}

	await set.applyUnchecked();
	ui.showModal(_('Applying'), [
		E('p', {}, [ _('Devices get addresses from this router again when they reconnect: unplug and replug this computer\'s cable, or rejoin WiFi. This page follows the router to %s once it answers there.').format(to) ]),
		E('p', { 'class': 'spinning' }, [ _('Waiting for http://%s/ …').format(to) ]),
		msg || ''
	]);
	ui.awaitReconnect(to);
}

/* a dialog with a primary action; act() -> Promise; a failure shows in the dialog */
function dialog(title, body, label, act, negative) {
	const go = E('button', { 'class': `btn ${negative ? 'cbi-button-negative' : 'cbi-button-positive'} important` }, [ label ]);
	const msg = E('p', { 'class': 'u-muted', 'role': 'status' });

	set.pending().then((n) => {
		if (n) dom.content(msg, _('%d other unsaved change(s) are applied together with this one.').format(n));
	});
	go.addEventListener('click', async () => {
		go.disabled = true;
		try {
			await act();
		}
		catch (e) {
			console.warn('cortex.repeater apply', e);
			go.disabled = false;
			msg.className = 'u-bad';
			dom.content(msg, _('The router did not accept the changes. Reload this page to try again.'));
		}
	});
	ui.showModal(title, [].concat(body, [ msg, E('div', { 'class': 'right' }, [ E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]), ' ', go ]) ]));
}

return baseclass.extend({
	available: () => repeater.available(),

	/* why uplink u cannot become a repeater (repeater.check()), in words; null: it can */
	reason(c, ssid) {
		return {
			relayd: _('This firmware has no relayd, which the repeater needs. Update the firmware to use it.'),
			nolan: _('The repeater needs a local network with a fixed address (LAN).'),
			down: _('This router is not connected to %s yet. The switch needs the address the main router gives it, so it can tell you where to find this router afterwards.').format(ssid || '-'),
			clash: _('The main router uses %s, the same addresses as this router\'s network %s. Move this router\'s network first (the notice above offers it).').format(c.upNet, data.netLabel(c.clash))
		}[c.why] || null;
	},

	/*
	 * The dialog that turns WiFi uplink u into a repeater (live: the
	 * network.interface dump). Checked apply.
	 */
	extend(u, live) {
		const c = repeater.check(u, live);
		const ssid = u.s.ssid || data.netLabel(u.net);
		const why = this.reason(c, ssid);

		if (why)
			return ui.showModal(_('Extend %s').format(ssid), [ E('p', {}, [ why ]),
				E('div', { 'class': 'right' }, [ E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Close') ]) ]) ]);

		const ap = E('input', { 'type': 'checkbox', 'checked': repeater.hasAp() ? '' : null });

		dialog(_('Extend %s').format(ssid), [
			E('p', {}, [ _('This router joins its LAN ports and WiFi to %s. Devices get their addresses from the main router, on the same network as the devices there, and this router stops handing out its own.').format(ssid) ]),
			E('p', {}, [ E('strong', {}, [ _('Afterwards, open this router at ') ]), link(c.address), ' ',
				_('(the address the main router gave it; the main router may list it as %s).').format(hostname()) ]),
			E('p', {}, [ _('It keeps its own address %s on the LAN ports, for a computer with a fixed address in %s.').format(c.lanAddr, c.lanNet) ]),
			E('p', {}, [ c.v6 ? _('IPv6 from the main router is passed through too.') :
				_('IPv4 only: turn on IPv6 in this connection first to pass IPv6 through too.') ]),
			E('label', { 'class': 'u-fcheck' }, [ ap, E('span', {}, [ _('Also use the WiFi name %s and its password on this router\'s %s WiFi, so phones move between the two routers').format(ssid, bandName(u.radio)) ]) ]),
			limits(),
			E('p', {}, [ _('Applied with the automatic rollback: if this page cannot reach the router afterwards, it goes back to the previous settings by itself after %d seconds.').format(L.env.apply_rollback || 90) ])
		], _('Extend Network'), async () => {
			repeater.stage(u, { lan: c.lan, local: c.address, ap: ap.checked });
			repeater.want(null);
			await apply(true);
		});
	},

	/*
	 * Undo repeater r: routed (back to the WiFi Internet connection) or
	 * removed. Unchecked when this page came through the address the main
	 * router gave (that way back goes away), else checked.
	 */
	undo(r, live, routed) {
		const lan = r.lan ? uci.get('network', r.lan) : null;
		const lanAddr = lan ? set.cidr(lan)?.split('/')[0] : null;
		const up = ((live || []).find((x) => x.interface == r.net)?.['ipv4-address'] || [])[0]?.address;
		const checked = !lanAddr || location.hostname != up;
		const ssid = r.s.ssid || data.netLabel(r.net);

		dialog(routed ? _('Stop Extending %s').format(ssid) : _('Remove the Repeater'), [
			E('p', {}, [ routed ?
				_('This router goes back to using %s as its Internet connection, with its own network, addresses and firewall behind it.').format(ssid) :
				_('This router leaves %s and goes back to its own network. It has no WiFi Internet connection afterwards.').format(ssid) ]),
			E('p', {}, [ _('Its DHCP server, the LAN firewall setting and the WiFi it changed go back to how they were. Devices get addresses from this router again once they reconnect (replug the cable, or rejoin WiFi).') ]),
			lanAddr ? E('p', {}, [ E('strong', {}, [ _('Afterwards, open this router at ') ]), link(lanAddr), '.' ]) : '',
			E('p', {}, [ checked ?
				_('Applied with the automatic rollback: if this page cannot reach the router afterwards, it goes back to the repeater by itself after %d seconds.').format(L.env.apply_rollback || 90) :
				_('This page reaches the router through the main router\'s network, which this change takes away, so it is applied without the automatic rollback.') ])
		], routed ? _('Stop Extending') : _('Remove'), async () => {
			repeater.unstage(r, routed);
			await apply(checked, lanAddr);
		}, !routed);
	},

	/*
	 * The box of repeater r on the Internet page. live: the
	 * network.interface dump; edit(): open the WiFi editor.
	 */
	box(r, live, edit) {
		const i = (live || []).find((x) => x.interface == r.net);
		const a = i?.up ? (i['ipv4-address'] || [])[0] : null;
		const lan = r.lan ? uci.get('network', r.lan) : null;
		const c = a ? repeater.check(r, live) : null;
		const ssid = r.s.ssid || data.netLabel(r.net);

		return set.box(_('WiFi Repeater'), 'wifi', [
			set.info(_('This router extends %s: devices on its LAN ports and WiFi get their addresses from the main router.').format(ssid)),
			set.table([
				[ _('Extends'), () => E('strong', {}, [ ssid ]) ],
				[ _('Band'), () => bandName(r.radio) ],
				[ _('Status'), () => set.status(!!a, a ? _('Connected') : _('Not connected')) ],
				[ _('Router Address'), () => a ? link(a.address) : null ],
				[ _('LAN Address'), () => lan ? set.cidr(lan) : null ],
				[ 'IPv6', () => repeater.v6(r) ? _('Passed through') : _('IPv4 only') ]
			], [ r ], () => edit()),
			a ? '' : warn(_('This router is not connected to %s (wrong password, main router off or out of range). Devices on its LAN ports and WiFi have no Internet until it connects. It still answers at %s from a computer with a fixed address in that network.').format(ssid, lan ? set.cidr(lan) : '-')),
			c?.why == 'clash' ? warn(_('The main router now uses %s, the same addresses as this router\'s network %s. Change this router\'s LAN address, or stop extending the network.').format(c.upNet, data.netLabel(c.clash))) : '',
			r.ours ? '' : set.info(_('This repeater was set up outside this page. Stopping it turns the LAN\'s DHCP server back on as OpenWrt sets it up.')),
			limits()
		], [ [ _('Edit WiFi'), () => edit() ], [ _('Stop Extending'), () => this.undo(r, live, true) ], [ _('Remove'), () => this.undo(r, live, false) ] ]);
	},

	/*
	 * After a new WiFi connection made to become a repeater (repeater.want()):
	 * the box that finishes the switch once it is connected. -> node or ''
	 */
	pending(u, live) {
		const want = repeater.want();

		if (!u || !want || want != u.s.ssid || !repeater.available())
			return '';

		const c = repeater.check(u, live);
		const why = this.reason(c, want);

		return set.box(_('Finish the Repeater'), 'wifi', [
			why ? warn(why) : set.info(_('This router is connected to %s. Extend it now to make this router a repeater.').format(want))
		], [
			why ? [ _('Check Again'), () => location.reload() ] : [ _('Extend %s').format(want), () => this.extend(u, live) ],
			[ _('Keep It Routed'), () => { repeater.want(null); location.reload(); } ]
		]);
	}
});
