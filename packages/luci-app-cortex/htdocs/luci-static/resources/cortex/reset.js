'use strict';
'require baseclass';
'require cortex.dom as dom';
'require cortex.modal as ui';
'require rpc';
'require cortex.data as data';
'require cortex.e as E';

/*
 * Factory reset. The router does it (rpcd g2425g.reset, the same code as the
 * RESET button) and says what it will be like afterwards: its address, DHCP,
 * WiFi. Nothing of that is known here. On firmware without the object
 * status() is null, and nothing is shown.
 * Licensed to the public under the Apache License 2.0.
 */

const callStatus = rpc.declare({ object: 'g2425g.reset', method: 'status' });
const callRun = rpc.declare({ object: 'g2425g.reset', method: 'run', params: [ 'confirm' ] });

/* after the start of a reset, in seconds: how often the router is asked whether
   it failed, and from when on the page looks for the router at its new address */
const ASK = 3, GONE = 30;

const p = (...kids) => E('p', {}, kids);
const failedText = (why) => _('Nothing restarted, because the settings could not be erased: %s').format(why);

return baseclass.extend({
	/* null also for an answer that is only an error number (ubus: timed out, no data) */
	status: () => L.resolveDefault(callStatus(), null).then((s) => s?.possible == null ? null : s),

	/* what the router is like afterwards, in words */
	after(s) {
		return [
			s.dhcp ? _('A computer or phone that is connected to it gets its address by itself.') :
				_('This firmware gives out no addresses: give your computer one by hand, in the same network.'),
			s.wifi ? _('WiFi is on, with the name and password that came with the router or its firmware.') :
				_('WiFi is off until the setup page is done: connect a computer with a cable to a LAN port.')
		];
	},

	/* the question; opener gets the focus back */
	open(opener) {
		return this.status().then((s) => {
			if (!s)
				throw new Error(_('The router did not answer. Try again.'));
			this.ask(s, opener);
		}).catch((e) => ui.addNotification(null, p(e.message)));
	},

	ask(s, opener) {
		const close = () => { ui.hideModal(); opener?.focus(); };
		const cancel = E('button', { 'type': 'button', 'class': 'btn', 'click': close }, [ _('Cancel') ]);
		const why = !s.possible ? _('There are no settings on the flash that could be erased.') :
			s.wait ? _('The router is still checking its new firmware. Try again in about two minutes.') : null;
		const msg = E('p', { 'class': 'u-bad', 'role': 'alert' }, [ why || (s.failed ? _('The last try did not work. %s').format(failedText(s.failed)) : '') ]);

		if (why) {
			ui.showModal(_('Factory reset'), [ msg, E('div', { 'class': 'button-row' }, [ cancel ]) ]);
			return this.focus(cancel);
		}

		const go = E('button', { 'type': 'button', 'class': 'btn cbi-button-negative important', 'disabled': '', 'click': () => {
			go.disabled = tick.disabled = true;
			dom.content(msg, '');

			return callRun(true).then((r) => {
				if (!r?.ok)
					throw new Error(r?.message || _('The router did not start the reset.'));
				this.wait(r.address || s.address);
			}).catch((e) => {
				dom.content(msg, e.message);
				tick.disabled = false;
				go.disabled = !tick.checked;
			});
		} }, [ _('Erase and restart') ]);
		const tick = E('input', { 'type': 'checkbox', 'change': () => { go.disabled = !tick.checked; } });

		ui.showModal(_('Erase all settings?'), [
			p(_('This cannot be undone. The router forgets everything that was set on it:')),
			E('ul', {}, [
				E('li', {}, [ _('the router password, WiFi names and passwords') ]),
				E('li', {}, [ _('the Internet, phone, VPN and firewall settings') ]),
				E('li', {}, [ _('client names, history and packages you added') ])
			]),
			p(_('The firmware stays. To keep your settings, close this and download a backup first.')),
			E('p', {}, this.at(_('Then the router restarts. After about three minutes you find it at %s, and it opens the setup page.'), s.address)),
			E('ul', {}, this.after(s).map((t) => E('li', {}, [ t ]))),
			E('p', {}, [ E('label', { 'class': 'u-fcheck' }, [ tick, E('span', {}, [ _('Yes, erase all settings of this router') ]) ]) ]),
			msg,
			E('div', { 'class': 'button-row' }, [ cancel, go ])
		]);
		this.focus(cancel);
	},

	/* the sentence with the address as a link in the place of %s */
	at(text, address) {
		const [ a, b ] = text.split('%s');

		return [ a, address ? E('a', { 'href': `http://${address}/` }, [ `http://${address}` ]) : _('its first address'), b ?? '' ];
	},

	/* after the modal is open, as the restart question does */
	focus(node) {
		requestAnimationFrame(() => requestAnimationFrame(() => {
			if (node.isConnected && document.body.classList.contains('modal-overlay-active'))
				node.focus();
		}));
	},

	/* the router erases, then restarts; when it could not erase, it says so and stays */
	wait(address) {
		const from = Date.now();
		const look = () => {
			if (Date.now() - from >= GONE * 1000)
				return ui.awaitReconnect(...(address ? [ address ] : []));

			return L.resolveDefault(callStatus(), null).then((s) => {
				if (!s?.failed)
					return window.setTimeout(look, ASK * 1000);

				ui.showModal(_('The settings were not erased'), [ p(failedText(s.failed)),
					E('div', { 'class': 'button-row' }, [ E('button', { 'type': 'button', 'class': 'btn', 'click': ui.hideModal }, [ _('Close') ]) ]) ]);
			});
		};

		ui.showModal(_('Erasing all settings…'), [
			E('p', { 'class': 'spinning' }, [ _('The router erases its settings and restarts. Do not unplug it.') ]),
			E('p', {}, this.at(_('This page goes to the router when it is back. If it does not after three minutes, connect to the router again and open %s yourself.'), address))
		]);
		window.setTimeout(look, ASK * 1000);
	},

	button() {
		return E('button', { 'type': 'button', 'class': 'btn u-danger', 'click': (ev) => this.open(ev.currentTarget) }, [ data.icon('trash-2'), ' ', _('Factory reset') ]);
	}
});
