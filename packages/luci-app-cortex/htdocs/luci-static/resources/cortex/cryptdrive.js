'use strict';
'require baseclass';
'require rpc';
'require cortex.dom as dom';
'require cortex.modal as ui';
'require cortex.data as data';
'require cortex.net as net';
'require cortex.set as set';
'require cortex.e as E';

/*
 * Settings > Storage > Encrypted Drives (package cortex-crypt): encrypt a USB
 * drive, unlock and lock it, change its password, and let the router open it by
 * itself. What may be done, the limits and the words for what went wrong are the
 * router's (cortex.crypt status). Everything takes seconds there, so a window waits
 * for the end and says how it was. Licensed to the public under the Apache
 * License 2.0.
 */

const callStatus = rpc.declare({ object: 'cortex.crypt', method: 'status', expect: { '': {} } });
const callEncrypt = rpc.declare({ object: 'cortex.crypt', method: 'encrypt', params: [ 'device', 'size', 'name', 'password', 'auto' ], expect: { '': {} } });
const callUnlock = rpc.declare({ object: 'cortex.crypt', method: 'unlock', params: [ 'uuid', 'password', 'auto' ], expect: { '': {} } });
const callLock = rpc.declare({ object: 'cortex.crypt', method: 'lock', params: [ 'uuid' ], expect: { '': {} } });
const callPassword = rpc.declare({ object: 'cortex.crypt', method: 'password', params: [ 'uuid', 'password', 'new' ], expect: { '': {} } });
const callAuto = rpc.declare({ object: 'cortex.crypt', method: 'auto', params: [ 'uuid', 'on', 'password' ], expect: { '': {} } });
const callForget = rpc.declare({ object: 'cortex.crypt', method: 'forget', params: [ 'uuid' ], expect: { '': {} } });

const WRONG = {
	wrong: _('This is not the password of the drive.'),
	memory: _('The router has too little memory free for this. Try again in a moment, or restart the router.'),
	no_luks: _('This is not an encrypted drive that the router can read.'),
	busy: _('The drive is in use. Close the files that are open on it and try again.'),
	kernel: _('This router\'s software cannot open this drive.'),
	changed: _('The drive was changed or unplugged. Look again and start over.'),
	name: _('The router does not take this name.'),
	password: _('The router does not take this password.'),
	system: _('The router itself uses this drive, so it cannot be encrypted.'),
	filesystem: _('The password is right, but the router cannot read the files on this drive.'),
	gone: _('The drive is not plugged in.'),
	running: _('The router is still busy with a drive. Wait for that to end.')
};
const FAILED = _('This did not work. The drive may be failing or was unplugged.');

/* found before anything was erased */
const BEFORE = [ 'busy', 'changed', 'name', 'password', 'system' ];

const DOING = { encrypt: _('Encrypting…'), unlock: _('Unlocking…'), lock: _('Locking…'), password: _('Changing the password…'), auto: _('Saving…'), forget: _('Removing…') };

const THEFT = _('The router then keeps a key for this drive: somebody who takes the router together with the drive can read the files.');

const size = (n) => n ? data.fmtBytes(n) : '';
const name = (d) => d.name || _('Encrypted drive');
const model = (d) => [ d.model || _('USB drive'), size(d.size) ].join(' · ');
const button = (text, click, cls) => E('button', { 'type': 'button', 'class': `btn ${cls || ''}`, 'click': click }, [].concat(text));

return baseclass.extend({
	status: () => set.quiet(callStatus(), null),

	/* the encrypted drive that these files are on, or null */
	of: (st, disk) => st?.drives?.find((d) => d.volume && d.volume == disk.device) || null,

	/* the box; null where the firmware has nothing for it. nas: cortex.nas status; reload: draws the page again */
	box(st, nas, reload) {
		if (!st?.available) return null;

		const can = st.disks.filter((d) => !d.system), job = st.job, busy = job?.state == 'running';
		const at = (d) => busy && (job.uuid == d.uuid || (job.device && d.device?.indexOf(job.device) == 0));
		const state = (d) => at(d) ? [ 'info', DOING[job.what] || _('Working…') ] :
			!d.device ? [ 'off', _('Not plugged in') ] : d.open ? [ 'ok', _('Unlocked') ] : [ 'warn', _('Locked') ];

		this.st = st;
		this.nas = nas;
		this.reload = reload;

		return set.box(_('Encrypted Drives'), 'lock', [
			...(busy && job.what == 'encrypt' ? [ set.info(_('The router is encrypting %s. Do not unplug it.').format(job.name)) ] : []),
			...(job?.state == 'failed' && job.what == 'encrypt' && !BEFORE.includes(job.error) ? [ set.info(_('%s was not encrypted: %s Its old files may be gone. Encrypt it again.').format(job.name, WRONG[job.error] || FAILED)) ] : []),
			set.table([
				[ _('Drive'), (d) => E('div', {}, [ E('strong', {}, [ name(d) ]), d.size ? E('div', { 'class': 'u-muted' }, [ size(d.size) ]) : '' ]) ],
				[ _('State'), (d) => { const [ c, t ] = state(d); return set.chip(t, c); } ],
				[ _('Opens by Itself'), (d) => d.remembered ? _('Yes') : _('No') ],
				[ '', (d) => E('div', {}, [
					...(d.device ? [ d.open ? this.locker(d) : button(_('Unlock'), () => this.unlock(d), 'cbi-button-action') ] : []),
					button(_('Options'), () => this.options(d))
				].flatMap((b) => { b.disabled = busy; return [ b, ' ' ]; })), 'u-tr' ]
			], st.drives, null, _('No encrypted drive yet. Without its password, nobody can read the files of an encrypted drive that was lost or stolen.')),
			E('p', { 'class': 'u-muted' }, [ _('Windows and macOS cannot read such a drive when it is plugged into them: they reach its files only over the network, while it is unlocked here. Windows offers to format the drive, which would erase it. A PC with Linux opens it with the password.') ])
		], [ [ _('Encrypt a Drive'), () => this.encrypt(can) ] ], 'storage-crypt');
	},

	locker(d) {
		const b = button([ data.icon('lock'), ' ', _('Lock') ], () => {
			b.disabled = true;
			this.run(callLock(d.uuid)).then(() => {
				ui.addNotification(null, E('p', {}, [ _('%s is locked and can be unplugged now.').format(name(d)) ]), 'info');
			}, (e) => {
				ui.addNotification(null, E('p', {}, [ _('Could not lock %s. %s').format(name(d), e.message) ]), 'warning');
			}).then(() => this.reload());
		});

		b.title = _('Lock');
		return b;
	},

	/* what was asked for, to its end: an Error has a sentence for the person */
	async run(asked) {
		let r = await asked.catch((e) => { console.warn('cortex.crypt:', e); throw new Error(_('The router did not answer. Try again.')); });

		if (!r?.ok) throw new Error(WRONG[r?.error] || FAILED);
		for (let none = 0; none < 20;) {
			await net.next('disks', 1000, 3000);
			r = (await this.status())?.job;
			if (r?.state == 'done') return;
			if (r?.state == 'failed') throw new Error(WRONG[r.error] || FAILED);
			if (!r) none++;
		}
		throw new Error(FAILED);
	},

	/* a window with a form; go(values) -> the call, done: what to say after it */
	ask(title, intro, f, label, go, done, cls) {
		const msg = E('span', { 'class': 'u-ebar-msg', 'role': 'status' });
		const cancel = button(_('Cancel'), ui.hideModal);
		const ok = button(label, () => {
			if (!f.validate()) return;
			ok.disabled = cancel.disabled = true;
			msg.className = 'u-ebar-msg';
			dom.content(msg, [ _('The router is working. This can take a minute.') ]);
			f.node.inert = true;
			this.run(go(f.values())).then(() => {
				/* somebody may have gone to another page meanwhile */
				if (msg.isConnected) ui.hideModal();
				if (done) ui.addNotification(null, E('p', {}, [ done(f.values()) ]), 'info');
			}, (e) => {
				ok.disabled = cancel.disabled = f.node.inert = false;
				msg.className = 'u-ebar-msg u-bad';
				dom.content(msg, [ e.message ]);
			}).then(() => this.reload());
		}, cls || 'cbi-button-action important');

		f.refresh();
		ui.showModal(title, [ ...intro.map((t) => E('p', {}, [ t ])), f.node, E('div', { 'class': 'u-sacts' }, [ msg, cancel, ok ]) ]);
	},

	old: (f, label) => f.input('password', label || _('Password'), '', { password: true, trim: false, validate: (v) => v ? null : _('Enter the password of the drive.') }),

	/* a new password, twice: nobody can bring it back */
	fresh(f, label) {
		const { pw_min: lo, pw_max: hi } = this.st;

		f.input('fresh', label, '', { password: true, trim: false, help: _('Write it down. Without it nobody can read the drive, also not the makers of this router.'),
			validate: (v) => v.length < lo || v.length > hi ? _('Use %d to %d characters.').format(lo, hi) :
				/[^\x20-\x7e]/.test(v) ? _('Use only the letters, digits and signs of an English keyboard: they are the same on every PC.') : null });
		f.input('again', _('Repeat the Password'), '', { password: true, trim: false, validate: (v, all) => v == all.fresh ? null : _('The two passwords are not the same.') });
	},

	encrypt(can) {
		if (!can.length)
			return ui.showModal(_('Encrypt a Drive'), [
				E('p', {}, [ _('Plug a USB drive into the router first. A drive that is unlocked must be locked before it can be encrypted again.') ]),
				E('div', { 'class': 'right' }, [ button(_('Close'), ui.hideModal) ]) ]);

		const st = this.st, what = E('span', {}), sure = E('span', {});
		const f = new set.Form(() => draw());
		const chosen = () => can.find((d) => d.device == f.values().device);
		const holds = (d) => d.encrypted ? _('an encrypted drive') : this.nas.disks.filter((x) => d.mounts.indexOf(x.device) >= 0)
			.map((x) => `${x.label || _('without a name')} (${_('%s used').format(data.fmtBytes(x.used || 0))})`).join(', ');
		let last = null;
		const draw = () => {
			const d = chosen();

			if (d.device == last) return;
			last = d.device;
			dom.content(what, [ holds(d) || _('Nothing that the router can read') ]);
			dom.content(sure, [ _('Erase everything on %s').format(model(d)) ]);
			/* a yes is for one drive */
			if (tick) tick.ctl.querySelector('input').checked = false;
		};
		let tick = null;

		f.select('device', _('Drive'), can[0].device, can.map((d) => [ d.device, model(d) ]));
		f.text(_('On It Now'), what);
		f.input('name', _('Name'), '', { placeholder: _('Backup'), validate: (v) => v.length <= st.name_max && new RegExp(st.name_re).test(v) ? null :
			_('Use up to %d letters, digits, spaces, hyphens and underscores.').format(st.name_max) });
		this.fresh(f, _('Password'));
		f.check('auto', _('Open by Itself'), false, _('Open this drive by itself after a restart'), { help: THEFT });
		tick = f.check('sure', _('Erase'), false, sure, { validate: (v) => v ? null : _('Tick this to go on. The files cannot be brought back.') });
		draw();

		this.ask(_('Encrypt a Drive'), [
			_('This erases the whole drive. Copy the files that you want to keep to another place first.'),
			_('Parts of the old files can still be found on it with special tools until new files have taken their place.')
		], f, _('Erase and Encrypt'), (v) => { const d = chosen(); return callEncrypt(d.device, d.size, v.name, v.fresh, !!v.auto); },
		(v) => _('%s is encrypted and ready.').format(v.name), 'cbi-button-negative important');
	},

	unlock(d) {
		const f = new set.Form();

		this.old(f);
		if (!d.remembered) f.check('auto', _('Open by Itself'), false, _('Open this drive by itself after a restart'), { help: THEFT });
		this.ask(_('Unlock %s').format(name(d)), [], f, _('Unlock'), (v) => callUnlock(d.uuid, v.password, !!v.auto));
	},

	/* what one does now and then */
	options(d) {
		const line = (title, text, b) => E('div', { 'class': 'u-frow' }, [ E('div', { 'class': 'u-flabel' }, [ title ]), E('div', { 'class': 'u-fctl' }, [ b, E('div', { 'class': 'u-fhelp' }, [ text ]) ]) ]);

		ui.showModal(name(d), [
			E('div', { 'class': 'u-form' }, [
				...(d.device ? [ line(_('Password'), _('The files stay as they are.'), button(_('Change Password'), () => this.password(d))) ] : []),
				...(d.remembered ? [ line(_('Open by Itself'), _('On. The router keeps a key for this drive.'), button(_('Turn Off'), () => this.auto(d, false))) ] :
					d.device ? [ line(_('Open by Itself'), _('Off. After a restart the drive stays locked until somebody enters its password here.'), button(_('Turn On'), () => this.auto(d, true))) ] : []),
				...(d.listed || d.remembered ? [ line(_('List'), _('The router forgets this drive and its key. The files stay on it, and the password still opens it.'), button(_('Remove from the List'), () => this.forget(d), 'cbi-button-negative')) ] : [])
			]),
			E('div', { 'class': 'right' }, [ button(_('Close'), ui.hideModal) ])
		]);
	},

	password(d) {
		const f = new set.Form();

		this.old(f, _('Password Now'));
		this.fresh(f, _('New Password'));
		this.ask(_('Change the Password of %s').format(name(d)), [], f, _('Change Password'), (v) => callPassword(d.uuid, v.password, v.fresh),
			() => _('%s has its new password.').format(name(d)));
	},

	auto(d, on) {
		const f = new set.Form();

		if (on) this.old(f);
		this.ask(_('Open %s by Itself').format(name(d)), [ on ? THEFT : _('The router deletes its key. After the next restart the drive stays locked until somebody enters its password here.') ],
			f, on ? _('Turn On') : _('Turn Off'), (v) => callAuto(d.uuid, on, v.password || ''));
	},

	forget(d) {
		this.ask(_('Remove %s').format(name(d)), [ d.open ? _('The drive is locked, and the router forgets it and its key. The files stay on it, and the password still opens it.') :
			_('The router forgets this drive and its key. The files stay on it, and the password still opens it.') ],
		new set.Form(), _('Remove'), () => callForget(d.uuid), null, 'cbi-button-negative important');
	}
});
