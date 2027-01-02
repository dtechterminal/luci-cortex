'use strict';
'require view';
'require cortex.dom as dom';
'require cortex.modal as ui';
'require cortex.data as data';
'require cortex.renew as renew';
'require cortex.set as set';
'require cortex.slot as slot';
'require cortex.update as upd';
'require cortex.e as E';

/*
 * Settings > Updates: this router's firmware, which needs a restart, and
 * Cortex (the web UI and its services), which does not; each with Status,
 * Version and Auto-Update (daily, at one hour for both). Backed by cortex-update (GitHub
 * releases); the popup, the progress dialogs and the dev-build safeguards
 * stay in cortex/update.js. Settings are staged and applied with Apply
 * Changes.
 * Licensed to the public under the Apache License 2.0.
 */

/* "03:00" -> "3 AM" */
function hourLabel(t) {
	const [ h, m ] = t.split(':').map(Number);
	const t12 = `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''}`;

	return h < 12 ? _('%s AM').format(t12) : _('%s PM').format(t12);
}

return view.extend({
	load() {
		return Promise.all([ set.useStyles(), upd.status(), data.board(), slot.status() ]);
	},

	render([ , st, board, slots ]) {
		this.st = st;
		this.slots = slots;
		this.model = board?.model || _('This router');
		this.root = E('div', { 'class': 'u-set u-upds u-fold' });
		this.draw();
		renew.page(this, { on: 'update', draw: this.draw, rest: 600, every: 300, load: () => upd.status().then((s) => { this.st = s || this.st; }) });

		return this.root;
	},

	draw() {
		const st = this.st;

		if (!st)
			return dom.content(this.root, set.box(null, null, [ set.info(_('The update service (cortex-update) is not installed, so this router cannot look for new firmware. Install firmware by hand under System › Backup / Flash Firmware.')),
				set.links([ [ _('Backup / Flash Firmware'), L.url('admin/system/flash') ] ]) ]));

		const dev = upd.isDev(st);
		const sv = st.settings || {};
		const hours = Array.from({ length: 24 }, (x, h) => `${String(h).padStart(2, '0')}:00`);
		/* the router always sends a valid time (its default is cortex.update
		   DEFAULT_TIME); the first hour only stands in for a broken reply */
		const t0 = data.HHMM.test(sv.time || '') ? sv.time.padStart(5, '0') : hours[0];
		const msg = E('span', { 'class': 'u-ebar-msg', 'role': 'status' });

		if (hours.indexOf(t0) < 0) hours.push(t0);

		const box = (on, label) => E('input', { 'type': 'checkbox', 'checked': on && !dev ? '' : null, 'disabled': dev ? '' : null, 'aria-label': label });
		/* null on a firmware from before Cortex updates */
		const cx = st.cortex;
		const auto = box(sv.auto_install, _('Auto-Update of the firmware'));
		const cauto = box(cx?.auto, _('Auto-Update of Cortex'));
		const time = E('select', { 'class': 'u-upd-hour', 'aria-label': _('Time') }, hours.sort().map((h) => E('option', { 'value': h, 'selected': h == t0 ? '' : null }, [ hourLabel(h) ])));
		/* one hour for both */
		const hour = E('span', { 'class': 'u-muted' });
		const daily = E('input', { 'type': 'checkbox', 'checked': sv.enabled ? '' : null });
		const init = () => [ daily.checked, auto.checked, cauto.checked, time.value ].join('|');
		const any = () => auto.checked || cauto.checked;
		const was = init();
		const cancel = E('button', { 'type': 'button', 'class': 'btn', 'click': () => this.draw() }, [ _('Cancel') ]);
		const save = E('button', { 'type': 'button', 'class': 'btn cbi-button-positive important', 'click': () => {
			save.disabled = true;
			/* installing by itself needs the daily check */
			upd.setSettings(daily.checked || any(), !dev && auto.checked, time.value, cx ? !dev && cauto.checked : undefined).then((r) => {
				if (!r?.ok) throw new Error(r?.error || _('The router refused the change.'));
				return ui.changes.init();
			}).then(() => {
				this.st = Object.assign({}, st, { settings: { enabled: daily.checked || any(), auto_install: !dev && auto.checked, time: time.value },
					cortex: cx ? Object.assign({}, cx, { auto: !dev && cauto.checked }) : cx });
				this.draw();
				ui.changes.apply(true);
			}).catch((e) => { save.disabled = false; dom.content(msg, [ e.message ]); msg.className = 'u-ebar-msg u-bad'; });
		} }, [ _('Apply Changes') ]);
		const bar = E('div', { 'class': 'u-ebar', 'hidden': '' }, [ msg, cancel, save ]);
		const sync = () => {
			if (any() && !daily.checked) daily.checked = true;
			daily.disabled = any();
			time.disabled = !daily.checked && !any();
			hour.textContent = hourLabel(time.value);
			bar.hidden = init() == was;
		};

		[ auto, cauto, time, daily ].forEach((n) => n.addEventListener('change', sync));
		sync();

		const link = (text, fn, tip) => E('button', { 'type': 'button', 'class': 'u-link', 'data-tip': tip || null, 'click': fn }, [ text ]);
		const text = (t, cls, tip) => E('span', { 'class': cls || null, 'data-tip': tip || null }, [ t ]);
		const noDev = dev ? _('Not available on a development build: its release image would bring the release defaults (DHCP server on the LAN).') : null;
		const firmware = {
			icon: 'router', name: this.model, tip: _('The router restarts for a firmware update.'),
			status: st.checking ? text(_('Checking…'), 'u-muted') :
				upd.isBusy(st) ? text(_('Installing')) :
				st.available ? link(st.compare == 'upgrade' ? _('Update Available') : _('Install %s').format(st.latest.tag), () => upd.show(st)) :
				st.error ? text(_('Check Failed'), 'u-bad', st.error) :
				st.compare == 'newer' ? text(_('Newer than Release')) :
				st.latest || st.last_check ? text(_('Up to Date')) : text(_('Not Checked'), 'u-muted'),
			channel: text(dev ? _('Development') : _('Official'), null, dev ? _('A development build: updates install the latest release by hand only.') : _('Releases published on GitHub.')),
			version: st.installed?.release || st.installed?.revision || _('Unknown version'),
			notes: st.latest ? link(_('Release Notes'), () => upd.show(st)) : '',
			auto: auto, hour: time
		};

		const cortex = cx?.supported ? {
				icon: 'layout-grid', name: _('Cortex'), tip: _('This web interface and its services. An update needs no restart.'),
				status: cx.checking ? text(_('Checking…'), 'u-muted') :
					upd.cortexBusy(st) ? text(_('Installing')) :
					cx.available && cx.last?.result == 'back' && cx.last.to == cx.latest.version ?
						link(_('Did Not Work'), () => upd.showCortex(st), _('Cortex %s was installed but did not work here, so the router went back to the version before. You can try it again.').format(cx.latest.version)) :
					cx.available ? link(_('Update Available'), () => upd.showCortex(st)) :
					cx.needs ? link(cx.needs.firmware ? _('Needs Firmware %s').format(cx.needs.firmware) : _('Needs Newer Firmware'), () => upd.showCortex(st), upd.needsText(cx)) :
					cx.error ? text(_('Check Failed'), 'u-bad', cx.error) :
					cx.compare == 'newer' ? text(_('Newer than Release')) :
					cx.latest || cx.last_check ? text(_('Up to Date')) : text(_('Not Checked'), 'u-muted'),
				channel: text(_('Official'), null, _('Releases published on GitHub.')),
				version: cx.installed || _('Unknown version'),
				notes: cx.latest ? link(_('Release Notes'), () => upd.showCortex(st)) : '',
				auto: cauto, hour: hour
			} : null;
		const table = (title, row) => set.table([
			[ title, (r) => E('span', { 'class': 'u-upd-name', 'data-tip': r.tip }, [ data.icon(r.icon), E('span', {}, [ r.name ]) ]) ],
			[ _('Status'), (r) => r.status ],
			[ _('Release Channel'), (r) => r.channel ],
			[ _('Version'), (r) => E('span', { 'class': 'u-upd-auto' }, [ E('span', {}, [ r.version ]), r.notes ]) ],
			[ _('Auto-Update'), (r) => E('span', { 'class': 'u-upd-auto' }, [ E('label', { 'class': `u-fcheck${dev ? ' u-fdis' : ''}`, 'data-tip': noDev }, [ r.auto, E('span', {}, [ _('Daily') ]) ]), r.hour ]) ]
		], [ row ]);

		dom.content(this.root, [
			cx?.older ? set.info(_('The firmware that runs now came with an older Cortex (%s) than you had before (%s).').format(cx.installed, cx.older) + ' ' +
				(cx.auto ? _('The newer one is installed again by itself.') : _('You can install the newer one again here.'))) : '',
			table(_('Firmware'), firmware),
			cortex ? table(_('Application'), cortex) : '',
			E('div', { 'class': 'u-upd-foot' }, [
				E('label', { 'class': 'u-fcheck' }, [ daily, E('span', {}, [ _('Look for new releases every day') ]) ]),
				E('span', { 'class': 'u-muted' }, [ st.last_check ? _('Last checked %s').format(data.fmtDateTime(st.last_check)) : _('Never checked') ]),
				E('button', { 'type': 'button', 'class': 'u-link', 'click': (ev) => this.check(ev.currentTarget) }, [ _('Check Now') ])
			]),
			E('details', { 'class': 'u-hw-details' }, [ E('summary', {}, [ _('What an update does, and what it keeps') ]),
				cx?.supported ? E('p', { 'class': 'u-fhelp' }, [ _('A Cortex update takes about a minute: Internet, WiFi and VoIP keep working, and only this page loads again. If it does not work, the router goes back to the version before by itself.') ]) : '',
				E('p', { 'class': 'u-fhelp' }, [ _('A firmware update restarts the router. Everything is offline for a few minutes.'), ' ', dev ? _('Development builds are never updated automatically.') :
					_('Auto-Update installs only newer releases, a few minutes after the chosen hour. A new firmware that does not come up healthy falls back by itself.') ]),
				...upd.keepNote() ]),
			/* the setting is in the card of the firmware slots */
			slot.hasStock(this.slots) ? set.links([ [ _('Stock firmware: keep it, or use its place for updates'), L.url('admin/settings/management') + '#maintenance' ] ]) : '',
			bar
		]);
	},

	check(b) {
		b.disabled = true;

		return upd.checkNow().then((s) => { if (s) this.st = s; this.draw(); })
			.catch((e) => ui.addNotification(null, E('p', {}, [ e.message ])))
			.finally(() => { b.disabled = false; });
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
