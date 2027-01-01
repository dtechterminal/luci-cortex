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
 * with a dry run first.
 *
 * s.slots (a firmware whose updates go into the slot that does not run) tells
 * what the other slot holds: the stock firmware ('stock'), the version before
 * ('openwrt'), or what an update left behind that did not work ('broken').
 * Without it, it is the stock firmware. Licensed to the public under the Apache License 2.0.
 */

const callStatus = rpc.declare({ object: 'g2425g.slot', method: 'status' });
const callKeep = rpc.declare({ object: 'g2425g.slot', method: 'keep', params: [ 'dry_run' ] });
const callRevert = rpc.declare({ object: 'g2425g.slot', method: 'revert', params: [ 'dry_run' ] });
const callPrevious = rpc.declare({ object: 'g2425g.slot', method: 'previous', params: [ 'dry_run' ] });
const callKeepStock = rpc.declare({ object: 'g2425g.slot', method: 'keep_stock', params: [ 'on' ] });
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

/* what the other slot holds, when that is not the stock firmware */
const other = (s) => s?.slots && s.slots.kind != 'stock' ? s.slots : null;

const version = (o) => o.release ? _('DTTOS %s').format(o.release) : _('the version before');

/* what the router starts when this version is not kept */
const back = (s) => other(s) ? version(other(s)) : _('the stock firmware');

/* the stock firmware by its maker's name, when the router tells it (slots.stock_name) */
const stock = (s) => s?.slots?.stock_name ? _('the %s firmware').format(s.slots.stock_name) : _('the stock firmware');
const Stock = (s) => s?.slots?.stock_name ? _('The %s firmware').format(s.slots.stock_name) : _('The stock firmware');

/* a router whose updates can take the stock firmware's place, and it is still there */
const hasStock = (s) => s?.state == 'committed' && s.slots?.kind == 'stock' && s.slots.count_min > 0;
/* enough updates, and the router can do it */
const due = (s) => hasStock(s) && !!s.slots.ready && s.slots.count >= s.slots.count_min;

/* why not on this router (slots.why) */
const WHY = {
	untested: _('Not possible on this router yet: nobody has tried it on one with this flash layout.'),
	store: _('Not possible on this router: the place where it keeps the record of its updates cannot be read.'),
	voice: _('Not possible on this router: it has no copy of the files that the phone port needs, and they are in the stock firmware.'),
	flash: _('Not possible on this router: its flash memory has a bad block in the wrong place.')
};

/* a note the person has read: not shown again in this browser */
const READ = 'cortex.slot.read';

function isRead(id) {
	try { return window.localStorage.getItem(READ) == id; } catch (e) { return false; }
}

function markRead(id) {
	try { window.localStorage.setItem(READ, id); } catch (e) {}
}

const guideLink = (guide) => guide ? E('a', { 'href': guide, 'target': '_blank', 'rel': 'noopener noreferrer' }, [ _('How to make a backup') + ' ›' ]) : '';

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

/* the same firmware family answers again at this address */
function restarting(name) {
	ui.showModal(_('Restarting into %s…').format(name), [
		E('p', { 'class': 'spinning' }, [ _('This page reloads when the router answers again.') ])
	]);
	window.setTimeout(() => ui.awaitReconnect(window.location.host), 15000);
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
		_('The router does not answer. If it restarted before the check was over, it starts %s now.').format(back(s)) :
		_('This takes about two minutes, and there is nothing to confirm. Do not restart or unplug the router before it is done: it would start %s.').format(back(s)),

	back: back,

	stock: stock,
	Stock: Stock,

	/*
	 * The next update can replace the stock firmware: there have been enough
	 * updates and the router can do it. slots.keep_stock: true and false are
	 * the person's choice; without one the update asks.
	 */
	hasStock: hasStock,
	mayReplace: (s) => due(s) && s.slots.keep_stock == null,
	willReplace: (s) => due(s) && s.slots.keep_stock === false,

	/* one line for the install dialog: what happens to the stock firmware */
	updateLine(s) {
		if (this.willReplace(s))
			return _('This update erases %s. The version that runs now stays as the way back.').format(stock(s));
		if (hasStock(s) && s.slots.keep_stock != null)
			return _('This update replaces the version that runs now. %s stays.').format(Stock(s));
		return null;
	},

	/* true: keep the stock firmware, false: updates may have its place -> the new status */
	keepStock(on) {
		return callKeepStock(!!on).then((r) => {
			if (!r?.ok) throw new Error(_('The router could not save this choice.'));
			return this.status();
		});
	},

	guideLink: guideLink,

	/* what a person has to know before the stock firmware goes, and the tick: -> { nodes, box } */
	eraseWarning(s, guide) {
		const box = E('input', { 'type': 'checkbox' });

		return { box, nodes: [
			E('div', { 'class': 'u-sinfo warn' }, [ E('span', {}, [
				E('strong', {}, [ _('%s is erased, and the router keeps no copy of it.').format(Stock(s)) ]), ' ',
				_('To go back to it later you need a backup that you made yourself, before that update.'), ' ', guideLink(guide)
			]) ]),
			E('label', { 'class': 'u-fcheck' }, [ box, E('span', {}, [ _('I have a backup or do not need %s. Erase it.').format(stock(s)) ]) ])
		] };
	},

	/* "Use its place for updates" is saved only after the same tick as in the update's question */
	askPlace(s, onchange, guide) {
		const w = this.eraseWarning(s, guide);
		const go = E('button', { 'type': 'button', 'class': 'btn cbi-button-negative important', 'disabled': '' }, [ _('Use its place') ]);

		w.box.addEventListener('change', () => { go.disabled = !w.box.checked; });
		go.addEventListener('click', () => { if (w.box.checked) this.choose(false, onchange).then(ui.hideModal); });

		ui.showModal(_('Use the place of %s for updates?').format(stock(s)), [
			E('p', {}, [ _('Nothing is erased now. %s is erased by an update that you start yourself; automatic updates never erase it. You can change this until then.').format(Stock(s)) ]),
			...w.nodes,
			E('div', { 'class': 'button-row' }, [ E('button', { 'type': 'button', 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]), ' ', go ])
		]);
	},

	choose(on, onchange) {
		return this.keepStock(on).then((n) => onchange?.(n)).catch((e) => ui.addNotification(null, E('p', {}, [ e.message ])));
	},

	/* the setting, as long as there is a stock firmware to decide about; else '' */
	stockSetting(s, onchange, guide) {
		if (!hasStock(s)) return '';

		const o = s.slots, left = o.count_min - o.count;
		const option = (on, title, help, dis) => {
			const r = E('input', { 'type': 'radio', 'name': 'u-slot-stock', 'checked': o.keep_stock === on ? '' : null, 'disabled': dis ? '' : null, 'change': () => {
				if (on) return this.choose(true, onchange);
				/* not chosen before the tick */
				show();
				this.askPlace(s, onchange, guide);
			} });

			return [ on, r, E('label', { 'class': `u-fcheck${dis ? ' u-fdis' : ''}` }, [ r, E('span', {}, [ title, E('span', { 'class': 'u-fhelp' }, [ help ]) ]) ]) ];
		};
		const opts = [
			option(true, _('Keep it'), _('Updates replace the version that runs, and the way back is %s.').format(stock(s))),
			option(false, _('Use its place for updates'), o.ready ?
				(left <= 0 ? _('From the next update on, updates go into the other slot, and the version before is the way back. %s is erased, and no copy is kept.') :
				left == 1 ? _('After one more update, updates go into the other slot, and the version before is the way back. %s is erased then, and no copy is kept.') :
				_('After %d more updates, updates go into the other slot, and the version before is the way back. %s is erased then, and no copy is kept.')).format(...(left > 1 ? [ left ] : []), Stock(s)) :
				WHY[o.why] || _('Not possible on this router.'), !o.ready)
		];
		const show = () => opts.forEach(([ on, r ]) => { r.checked = o.keep_stock === on; });

		return E('div', { 'class': 'u-slot-stock', 'role': 'radiogroup', 'aria-label': _('Stock firmware') }, [
			E('strong', {}, [ _('Stock firmware') ]),
			...opts.map((x) => x[2]),
			o.keep_stock == null && o.ready ? E('p', { 'class': 'u-fhelp' }, [ _('Nothing chosen yet: you are asked before an update erases it.') ]) : ''
		]);
	},

	keep(onchange, anyway, s) {
		const o = other(s);

		return guarded(callKeep, anyway ? _('Use this firmware anyway?') : _('Keep OpenWrt?'), [
			anyway ? E('p', {}, [ _('The router could not confirm that this firmware works. First see for yourself that your network, WiFi and Internet do.') ]) : '',
			...(o ? [
				E('p', {}, [ _('This version (slot %s) becomes the firmware this router starts by default, and the automatic return to %s is switched off.').format(o.running, version(o)) ]),
				E('p', {}, [ _('%s stays in slot %s until the next update. You can start it again from Settings › Management › Backup and Restart.').format(version(o), o.other) ])
			] : [
				E('p', {}, [ _('OpenWrt (slot B) becomes the firmware this router starts by default, and the automatic return to the stock firmware is switched off.') ]),
				E('p', {}, [ _('The stock firmware stays untouched in slot A. You can return to it from Settings › System › Firmware at any time.') ])
			])
		], anyway ? _('Use it anyway') : _('Keep OpenWrt'), 'cbi-button-positive important', (res) => {
			ui.hideModal();
			ui.addNotification(null, E('p', {}, [ _('OpenWrt is now the default firmware. The previous boot flags were saved in %s.').format(res.save_dir) ]), 'info');
			if (res.status) res.status._at = Date.now();
			onchange?.(res.status?.available ? res.status : null);
		});
	},

	revert(s) {
		const o = other(s);

		/* a version on trial: a restart is enough */
		if (o)
			return guarded(callRevert, _('Go back to %s?').format(version(o)), [
				E('p', {}, [ _('The router restarts into the version in slot %s, with the settings it had before the update. Every device loses its connection while it restarts.').format(o.other) ])
			], _('Go back'), 'cbi-button-negative important', () => restarting(version(o)));

		return guarded(callRevert, _('Return to the stock firmware?'), [
			E('p', {}, [ _('The router restarts into the stock firmware in slot A. Every device loses its connection while it restarts.') ]),
			E('p', {}, [ _('OpenWrt stays in slot B. To come back to it later, run the installer again from the stock firmware.') ])
		], _('Return to stock'), 'cbi-button-negative important', () => {
			ui.showModal(_('Restarting into the stock firmware…'), [
				E('p', {}, [ _('This page will not come back: after the restart the stock web interface answers at this address instead.') ])
			]);
		});
	},

	/* the version in the other slot again */
	previous(s) {
		const o = other(s);

		return guarded(callPrevious, _('Start %s again?').format(version(o)), [
			E('p', {}, [ _('The router restarts into the version in slot %s. Every device loses its connection while it restarts.').format(o.other) ]),
			E('p', {}, [ E('strong', {}, [ _('It comes back with the settings of that time.') ]), ' ', _('What you changed since then is not in it.') ]),
			E('p', {}, [ _('The version that runs now stays in slot %s, with its settings. You can come back to it in the same way until the next update.').format(o.running) ])
		], _('Start it again'), 'cbi-button-negative important', () => restarting(version(o)));
	},

	more(onchange) {
		return callKeepalive().then((r) => {
			if (r?.ok) {
				ui.addNotification(null, E('p', {}, [ _('The automatic return was pushed back.') ]), 'info');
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
				_('Unless you use it anyway, the next restart starts %s.').format(back(s)) :
				_('Unless you use it anyway, the router returns to %s in %s.').format(back(s), minutes(left));
		if (left == null)
			return _('The next restart starts %s unless you keep OpenWrt.').format(back(s));

		return _('Unless you keep OpenWrt, the router returns to %s in %s.').format(back(s), minutes(left));
	},

	/* the two buttons of a trial: a first installation's, or after a failed check */
	choice(s, onchange) {
		const failed = this.hasFailed(s) || !!other(s);

		return [
			E('button', { 'type': 'button', 'class': 'btn cbi-button-positive', 'click': () => this.keep(onchange, failed, s) }, [ failed ? _('Use it anyway') : _('Keep OpenWrt') ]),
			E('button', { 'type': 'button', 'class': 'btn', 'click': () => this.revert(s) }, [ failed ? _('Go back') : _('Return to stock') ])
		];
	},

	/* an update that did not work, and the last chance for a backup of the
	   stock firmware: -> { id, title, body } or null */
	note(s) {
		const o = s?.state == 'committed' ? s.slots : null;

		if (o?.kind == 'broken')
			return { id: `failed ${o.failed}`, title: _('The last update did not work'), body: [
				_('%s did not pass its check, so this router went back to the version it had. Nothing else has changed. Until the next update there is no second version to fall back to.').format(o.failed ? _('DTTOS %s').format(o.failed) : _('The new version')) ] };
		if (this.mayReplace(s))
			return { id: 'backup', backup: true, title: _('Make a backup of %s now').format(stock(s)), body: [
				_('From the next update on, this router can keep its last version as the way back, in the place where %s is. That erases it, and the router keeps no copy. You are asked before it happens.').format(stock(s)) ] };
		return null;
	},

	/* Dashboard banner while trial-booted or checked, or for a note not read
	   yet; '' otherwise. */
	banner(s, onchange, guide) {
		const note = this.note(s);

		if (note && !isRead(note.id)) {
			const box = E('div', { 'class': `alert-message ${note.backup ? 'info' : 'warning'} u-banner u-slot-banner` }, [
				E('h4', {}, [ note.title ]),
				E('p', {}, note.body),
				E('div', { 'class': 'u-slot-btns' }, [
					E('button', { 'type': 'button', 'class': 'btn', 'click': () => { markRead(note.id); box.remove(); } }, [ _('OK') ]),
					note.backup ? E('button', { 'type': 'button', 'class': 'btn', 'click': ui.createHandlerFn(null, () => this.choose(true, onchange)) }, [ _('Keep %s').format(stock(s)) ]) : '',
					note.backup ? guideLink(guide) : ''
				])
			]);

			return box;
		}
		if (this.isChecking(s))
			return E('div', { 'class': 'alert-message info u-banner u-slot-banner', 'role': 'status' }, [
				E('h4', {}, [ _('Checking the new firmware') ]),
				E('p', {}, [ this.checkingText(s) ])
			]);
		if (!this.isTrial(s)) return '';

		const text = E('p', {}, [ this.countdown(s) ]);
		const node = E('div', { 'class': 'alert-message warning u-banner u-slot-banner' }, [
			E('h4', {}, [ this.hasFailed(s) ? _('The firmware did not pass its check') : other(s) ? _('This version is not confirmed') : _('Trial boot of OpenWrt') ]),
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
	card(s, onchange, guide) {
		if (!s)
			return E('p', { 'class': 'u-muted' }, [ _('This router has no second firmware slot to manage.') ]);

		const w = s.record || {};
		const o = other(s), note = this.note(s);
		const SLOT = { A: _('Stock firmware (slot A)'), B: _('OpenWrt (slot B)') };

		if (o) {
			SLOT[o.running] = _('This version (slot %s)').format(o.running);
			SLOT[o.other] = o.kind == 'openwrt' ? `${o.release ? version(o) : _('The version before')} (${_('slot %s').format(o.other)})` : _('Slot %s').format(o.other);
		}
		const maxFail = +s.max_fail > 0 ? +s.max_fail : BOOT_FAIL_FALLBACK;
		const next = SLOT[s.next_slot] || (w.next_active == 1 && w.commit == 1 ? SLOT.B : w.next_active == 0 ? SLOT.A : _('Slot %d').format(w.next_active));
		const dflt = SLOT[s.default_slot] || (w.commit == 1 ? SLOT.B : SLOT.A);
		const trial = this.isTrial(s), failed = this.hasFailed(s), checking = this.isChecking(s);
		const left = checking ? null : remaining(s);
		const kv = (k, v) => E('div', { 'class': 'u-kv' }, [ E('span', {}, [ k ]), E('span', {}, [ v ]) ]);
		const head = checking ?
			E('div', { 'class': 'u-sinfo' }, [ data.icon('info'), E('span', {}, [ _('The router is checking the new firmware.') + ' ' + this.checkingText(s) ]) ]) :
			trial ?
			E('div', { 'class': 'u-sinfo warn' }, [ data.icon('triangle-alert'), E('span', {}, [ (failed ? _('This firmware did not pass its check.') : o ? _('This version is not confirmed.') : _('This is a trial boot.')) + ' ' + this.countdown(s) ]) ]) :
			s.state == 'committed' && o ?
				(note ? '' : E('div', { 'class': 'u-sinfo' }, [ data.icon('circle-check'), E('span', {}, [
					_('This version is the default firmware.') + ' ' + (o.running == 'B' ?
						_('%s stays in slot A as the fallback: after %d failed starts in a row the router switches back to it by itself.').format(version(o), maxFail) :
						_('%s stays in slot B: you can start it again here.').format(version(o))) ]) ])) :
			s.state == 'committed' ?
				E('div', { 'class': 'u-sinfo' }, [ data.icon('circle-check'), E('span', {}, [ _('OpenWrt is the default firmware. The stock firmware stays in slot A as the fallback: after %d failed starts in a row the router switches back to it by itself.').format(maxFail) ]) ]) :
				E('div', { 'class': 'u-sinfo warn' }, [ data.icon('info'), E('span', {}, [ _('The boot flags are in a state this page does not manage.') ]) ]);

		return E('div', { 'class': 'u-slot' }, [
			head,
			note ? E('div', { 'class': `u-sinfo${note.backup ? '' : ' warn'}` }, [ data.icon(note.backup ? 'info' : 'triangle-alert'), E('span', {}, [
				E('strong', {}, [ note.title + '.' ]), ' ', ...note.body, ' ', note.backup ? guideLink(guide) : '' ]) ]) : '',
			E('div', { 'class': 'u-slot-kv' }, [
				kv(_('Running'), o ? SLOT[o.running] : w.active == 1 ? _('OpenWrt, slot B') : _('Slot %d').format(w.active)),
				kv(_('Next start'), checking ? _('%s, until the check is over').format(next) : next),
				checking ? '' : kv(_('Default firmware'), dflt),
				o ? kv(_('Way back'), o.kind == 'openwrt' ? SLOT[o.other] : _('None until the next update')) :
				kv(_('Stock firmware'), w.image0_is_valid == 1 ? _('Slot A, kept as the fallback') : _('Not marked valid')),
				kv(_('Failed starts'), _('%d of %d').format(w.boot_fail_num ?? 0, maxFail)),
				kv(o ? _('Automatic return') : _('Automatic return to stock'), checking ? _('If the check fails') : left != null ? minutes(left) : _('Off')),
				w.records_match ? '' : kv(_('Flag copies'), _('flag and flagback differ'))
			]),
			this.stockSetting(s, onchange, guide),
			/* during the check: nothing to choose, and a return to stock would cross it */
			checking ? '' : E('div', { 'class': 'u-sact' }, [
				trial ? E('button', { 'type': 'button', 'class': 'btn cbi-button-positive', 'click': () => this.keep(onchange, failed || !!o, s) }, [ data.icon('circle-check'), ' ', failed || o ? _('Use it anyway') : _('Keep OpenWrt') ]) : '',
				left != null ? E('button', { 'type': 'button', 'class': 'btn', 'click': () => this.more(onchange) }, [ data.icon('clock'), ' ', _('More time') ]) : '',
				!o || trial ? E('button', { 'type': 'button', 'class': 'btn u-danger', 'click': () => this.revert(s) }, [ data.icon('refresh-cw'), ' ', failed || o ? _('Go back') : _('Return to stock') ]) :
				o.kind == 'openwrt' && s.state == 'committed' ? E('button', { 'type': 'button', 'class': 'btn u-danger', 'click': () => this.previous(s) }, [ data.icon('refresh-cw'), ' ', _('Start the previous version') ]) : ''
			])
		]);
	}
});
