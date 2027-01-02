'use strict';
'require baseclass';
'require cortex.dom as dom';
'require cortex.modal as ui';
'require rpc';
'require cortex.data as data';
'require cortex.net as net';
'require cortex.e as E';

/*
 * Firmware slot of a dual-image board (the Nokia G-2425G port): which slot
 * runs, whether this boot is a one-shot trial that falls back to the stock
 * firmware, and the "Keep OpenWrt" / "Return to stock" actions. After an
 * update the router checks the new version and keeps it by itself (state
 * "checking"): nothing to press then. Only when that check ends without
 * keeping it (check_failed) a person has to choose. A firmware without these
 * two says "trial" throughout, and "Keep OpenWrt" shows as it did. Backed by
 * the rpcd object g2425g.slot (g2425g-bootflag); on boards without it,
 * status() resolves to null and nothing is shown. Every action is checked
 * with a dry run first. Licensed to the public under the Apache License 2.0.
 */

const callStatus = rpc.declare({ object: 'g2425g.slot', method: 'status' });
const callKeep = rpc.declare({ object: 'g2425g.slot', method: 'keep', params: [ 'dry_run' ] });
const callRevert = rpc.declare({ object: 'g2425g.slot', method: 'revert', params: [ 'dry_run' ] });
const callKeepalive = rpc.declare({ object: 'g2425g.slot', method: 'keepalive' });

/* the bootloader's failed-start limit (g2425g.slot status: max_fail), for
   a firmware that does not send it yet */
const BOOT_FAIL_FALLBACK = 9;

/* how often the router is asked while the state can change by itself, in
   seconds, and how many answers in a row may be missing before the page says so */
const ASK_CHECKING = 3, ASK_TRIAL = 60, MISSED = 3;

function minutes(sec) {
	if (sec == null) return null;
	if (sec < 60) return _('less than a minute');

	const m = Math.round(sec / 60);

	return m == 1 ? _('about 1 minute') : _('about %d minutes').format(m);
}

/* Remaining dead-man time, counted down locally between status polls. */
function remaining(s) {
	const d = s?.deadman;

	if (!d?.armed || d.remaining == null || !s._at) return null;

	return Math.max(0, d.remaining - Math.round((Date.now() - s._at) / 1000));
}

function failed(res) {
	ui.showModal(_('Nothing was changed'), [
		E('p', {}, [ _('The boot flag tool refused the change. Its output:') ]),
		E('pre', { 'class': 'u-slot-out' }, [ res?.output || _('(no output)') ]),
		E('div', { 'class': 'right' }, [ E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Close') ]) ])
	]);
}

/* dry run -> confirm -> the real call */
function guarded(call, title, body, label, cls, done) {
	return call(true).then((dry) => {
		if (!dry?.ok)
			return failed(dry);

		ui.showModal(title, body.concat([
			E('details', { 'class': 'u-slot-det' }, [ E('summary', {}, [ _('Planned change') ]), E('pre', { 'class': 'u-slot-out' }, [ dry.output ]) ]),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]), ' ',
				E('button', { 'class': `btn ${cls}`, 'click': ui.createHandlerFn(null, () => call(false).then((res) => {
					if (!res?.ok)
						return failed(res);

					return done(res);
				})) }, [ label ])
			])
		]));
	}).catch((e) => ui.addNotification(null, E('p', {}, [ e.message ])));
}

return baseclass.extend({
	/* -> status object, or null when the board has no slot backend */
	status() {
		return L.resolveDefault(callStatus(), null).then((s) => {
			if (!s?.available) return null;

			s._at = Date.now();
			return s;
		});
	},

	isTrial: (s) => s?.state == 'trial',
	/* the router still checks the version of the last update */
	isChecking: (s) => s?.state == 'checking',
	/* that check is over, and the router did not keep the version */
	hasFailed: (s) => s?.state == 'trial' && !!s.check_failed,
	/* a state that ends by itself */
	isOpen(s) { return this.isTrial(s) || this.isChecking(s); },

	/*
	 * draw(s) whenever the state changes, while it is one that ends by itself
	 * (or st is a last answer, cortex/net.js). A board without slots is not
	 * asked again. Without an answer the last state stays, with "silent" set
	 * after a while: a router that restarts during the check starts stock.
	 */
	follow(st, draw) {
		const old = net.old() != null;

		if (!st && !old) return;

		let known = !old, at = Date.now(), missed = 0, over = false;
		/* the router's stream brings the state while it is open (cortex-live) */
		const feed = () => { net.feed('slot', this.isOpen(st) ? () => ask(true) : null); };
		const ask = (told) => {
			const every = this.isChecking(st) ? ASK_CHECKING : ASK_TRIAL;

			if (over || !told && known && (net.fed('slot') || st && !this.isOpen(st) || Date.now() - at < every * 1000 - 500))
				return Promise.resolve();
			at = Date.now();

			return callStatus().then((s) => {
				const was = st;

				known = true;
				missed = 0;
				st = s?.available ? Object.assign(s, { _at: Date.now() }) : null;
				over = !st;
				feed();
				/* a check has nothing that counts down: no new nodes for the same words */
				if (!this.isChecking(st) || !this.isChecking(was) || was.silent)
					draw(st);
			}, () => {
				known = true;
				if (++missed < MISSED)
					return;
				over = !st;
				if (this.isChecking(st) && !st.silent)
					draw(st = Object.assign({}, st, { silent: true }));
			});
		};

		feed();
		data.poll(() => ask(), ASK_CHECKING);
	},

	checkingText: (s) => s.silent ?
		_('The router does not answer. If it restarted before the check was over, it starts the stock firmware now.') :
		_('This takes about two minutes, and there is nothing to confirm. Do not restart or unplug the router before it is done: it would start the stock firmware.'),

	keep(onchange, anyway) {
		return guarded(callKeep, anyway ? _('Use this firmware anyway?') : _('Keep OpenWrt?'), [
			anyway ? E('p', {}, [ _('The router could not confirm that this firmware works. First see for yourself that your network, WiFi and Internet do.') ]) : '',
			E('p', {}, [ _('OpenWrt (slot B) becomes the firmware this router starts by default, and the automatic return to the stock firmware is switched off.') ]),
			E('p', {}, [ _('The stock firmware stays untouched in slot A. You can return to it from Settings › System › Firmware at any time.') ])
		], anyway ? _('Use it anyway') : _('Keep OpenWrt'), 'cbi-button-positive important', (res) => {
			ui.hideModal();
			ui.addNotification(null, E('p', {}, [ _('OpenWrt is now the default firmware. The previous boot flags were saved in %s.').format(res.save_dir) ]), 'info');
			if (res.status) res.status._at = Date.now();
			onchange?.(res.status?.available ? res.status : null);
		});
	},

	revert() {
		return guarded(callRevert, _('Return to the stock firmware?'), [
			E('p', {}, [ _('The router restarts into the Nokia firmware in slot A. Every device loses its connection while it restarts.') ]),
			E('p', {}, [ _('OpenWrt stays in slot B. To come back to it later, run the installer again from the stock firmware.') ])
		], _('Return to stock'), 'cbi-button-negative important', () => {
			ui.showModal(_('Restarting into the stock firmware…'), [
				E('p', {}, [ _('This page will not come back: after the restart the stock web interface answers at this address instead.') ])
			]);
		});
	},

	more(onchange) {
		return callKeepalive().then((r) => {
			if (r?.ok) {
				ui.addNotification(null, E('p', {}, [ _('The automatic return to stock was pushed back.') ]), 'info');
				return this.status().then((s) => onchange?.(s));
			}
		}).catch((e) => ui.addNotification(null, E('p', {}, [ e.message ])));
	},

	/* "returns to stock in about N minutes" for a trial boot */
	countdown(s) {
		const left = remaining(s);

		if (!this.isTrial(s)) return '';
		if (this.hasFailed(s))
			return left == null ?
				_('Unless you use it anyway, the next restart starts the stock firmware.') :
				_('Unless you use it anyway, the router returns to the stock firmware in %s.').format(minutes(left));
		if (left == null)
			return _('The next restart starts the stock firmware unless you keep OpenWrt.');

		return _('Unless you keep OpenWrt, the router returns to the stock firmware in %s.').format(minutes(left));
	},

	/* the two buttons of a trial: a first installation's, or after a failed check */
	choice(s, onchange) {
		const failed = this.hasFailed(s);

		return [
			E('button', { 'type': 'button', 'class': 'btn cbi-button-positive', 'click': () => this.keep(onchange, failed) }, [ failed ? _('Use it anyway') : _('Keep OpenWrt') ]),
			E('button', { 'type': 'button', 'class': 'btn', 'click': () => this.revert() }, [ failed ? _('Go back') : _('Return to stock') ])
		];
	},

	/* Dashboard banner while trial-booted or checked; '' otherwise. */
	banner(s, onchange) {
		if (this.isChecking(s))
			return E('div', { 'class': 'alert-message info u-banner u-slot-banner', 'role': 'status' }, [
				E('h4', {}, [ _('Checking the new firmware') ]),
				E('p', {}, [ this.checkingText(s) ])
			]);
		if (!this.isTrial(s)) return '';

		const text = E('p', {}, [ this.countdown(s) ]);
		const node = E('div', { 'class': 'alert-message warning u-banner u-slot-banner' }, [
			E('h4', {}, [ this.hasFailed(s) ? _('The firmware did not pass its check') : _('Trial boot of OpenWrt') ]),
			text,
			E('div', { 'class': 'u-slot-btns' }, [
				...this.choice(s, onchange),
				E('a', { 'href': L.url('admin/settings/management') + '#firmware' }, [ _('Details') + ' ›' ])
			])
		]);

		node._tick = window.setInterval(() => {
			if (!node.isConnected) return window.clearInterval(node._tick);
			dom.content(text, this.countdown(s));
		}, 15000);

		return node;
	},

	/*
	 * Settings > System > Firmware: state, details and actions. The
	 * firmware's g2425g.slot status sends max_fail (failed starts before
	 * the bootloader returns to stock) and next_slot / default_slot ('A',
	 * 'B' or null) by the bootloader's rule; the fallbacks below are for
	 * a firmware that does not send them yet.
	 */
	card(s, onchange) {
		if (!s)
			return E('p', { 'class': 'u-muted' }, [ _('This router has no second firmware slot to manage.') ]);

		const w = s.record || {};
		const SLOT = { A: _('Stock firmware (slot A)'), B: _('OpenWrt (slot B)') };
		const maxFail = +s.max_fail > 0 ? +s.max_fail : BOOT_FAIL_FALLBACK;
		const next = SLOT[s.next_slot] || (w.next_active == 1 && w.commit == 1 ? SLOT.B : w.next_active == 0 ? SLOT.A : _('Slot %d').format(w.next_active));
		const dflt = SLOT[s.default_slot] || (w.commit == 1 ? SLOT.B : SLOT.A);
		const trial = this.isTrial(s), failed = this.hasFailed(s), checking = this.isChecking(s);
		const left = checking ? null : remaining(s);
		const kv = (k, v) => E('div', { 'class': 'u-kv' }, [ E('span', {}, [ k ]), E('span', {}, [ v ]) ]);
		const head = checking ?
			E('div', { 'class': 'u-sinfo' }, [ data.icon('info'), E('span', {}, [ _('The router is checking the new firmware.') + ' ' + this.checkingText(s) ]) ]) :
			trial ?
			E('div', { 'class': 'u-sinfo warn' }, [ data.icon('triangle-alert'), E('span', {}, [ (failed ? _('This firmware did not pass its check.') : _('This is a trial boot.')) + ' ' + this.countdown(s) ]) ]) :
			s.state == 'committed' ?
				E('div', { 'class': 'u-sinfo' }, [ data.icon('circle-check'), E('span', {}, [ _('OpenWrt is the default firmware. The stock firmware stays in slot A as the fallback: after %d failed starts in a row the router switches back to it by itself.').format(maxFail) ]) ]) :
				E('div', { 'class': 'u-sinfo warn' }, [ data.icon('info'), E('span', {}, [ _('The boot flags are in a state this page does not manage.') ]) ]);

		return E('div', { 'class': 'u-slot' }, [
			head,
			E('div', { 'class': 'u-slot-kv' }, [
				kv(_('Running'), w.active == 1 ? _('OpenWrt, slot B') : _('Slot %d').format(w.active)),
				kv(_('Next start'), checking ? _('%s, until the check is over').format(next) : next),
				checking ? '' : kv(_('Default firmware'), dflt),
				kv(_('Stock firmware'), w.image0_is_valid == 1 ? _('Slot A, kept as the fallback') : _('Not marked valid')),
				kv(_('Failed starts'), _('%d of %d').format(w.boot_fail_num ?? 0, maxFail)),
				kv(_('Automatic return to stock'), checking ? _('If the check fails') : left != null ? minutes(left) : _('Off')),
				w.records_match ? '' : kv(_('Flag copies'), _('flag and flagback differ'))
			]),
			/* during the check: nothing to choose, and a return to stock would cross it */
			checking ? '' : E('div', { 'class': 'u-sact' }, [
				trial ? E('button', { 'type': 'button', 'class': 'btn cbi-button-positive', 'click': () => this.keep(onchange, failed) }, [ data.icon('circle-check'), ' ', failed ? _('Use it anyway') : _('Keep OpenWrt') ]) : '',
				left != null ? E('button', { 'type': 'button', 'class': 'btn', 'click': () => this.more(onchange) }, [ data.icon('clock'), ' ', _('More time') ]) : '',
				E('button', { 'type': 'button', 'class': 'btn u-danger', 'click': () => this.revert() }, [ data.icon('refresh-cw'), ' ', failed ? _('Go back') : _('Return to stock') ])
			])
		]);
	}
});
