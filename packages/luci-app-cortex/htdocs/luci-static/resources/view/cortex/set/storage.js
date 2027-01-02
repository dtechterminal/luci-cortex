'use strict';
'require view';
'require cortex.dom as dom';
'require cortex.modal as ui';
'require rpc';
'require cortex.data as data';
'require cortex.renew as renew';
'require cortex.set as set';
'require cortex.e as E';

/*
 * Settings > Storage: USB disks on the router's USB port (package
 * cortex-nas). Every mounted partition (ext4, exFAT, FAT, NTFS) is shared on
 * the LAN over SMB, named after its label, with a password or as guest.
 * Changes apply at once (rpc cortex.nas set): sharing never touches the
 * network configuration. Licensed to the public under the Apache License 2.0.
 */

const callStatus = rpc.declare({ object: 'cortex.nas', method: 'status', expect: { '': {} } });
const callSet = rpc.declare({ object: 'cortex.nas', method: 'set', params: [ 'enabled', 'access', 'password', 'readonly' ], expect: { '': {} } });
const callEject = rpc.declare({ object: 'cortex.nas', method: 'eject', params: [ 'device' ], expect: { '': {} } });

const FS = { ext4: 'ext4', ext3: 'ext3', ext2: 'ext2', vfat: 'FAT32', exfat: 'exFAT', ntfs3: 'NTFS', ntfs: 'NTFS', fuseblk: 'NTFS' };

const diskName = (d) => d.label || _('USB disk');
const bytes = (n) => n == null ? '-' : data.fmtBytes(n);

/* The access modes and password length are the router's (cortex-nas
 * nas.uc, sent in cortex.nas status); these are only for a router that
 * does not send them yet, and the cortex-nas tests check they are the same. */
const FALLBACK = { access_modes: [ 'password', 'guest' ], pw_min: 8, pw_max: 64 };
const ACCESS = { password: _('Password'), guest: _('Anyone on the LAN (no password)') };

return view.extend({
	load() {
		return Promise.all([ set.useStyles(), set.quiet(callStatus(), null) ]);
	},

	render([ , st ]) {
		this.root = E('div', { 'class': 'u-set' });
		this.show(st);
		/* a disk that comes or goes; the space on it now and then */
		renew.page(this, { on: 'disks services', draw: () => this.show(this.st), load: () => set.quiet(callStatus(), null).then((s) => { this.st = s?.disks ? s : this.st; }) });

		return this.root;
	},

	reload() {
		return set.quiet(callStatus(), null).then((st) => this.show(st));
	},

	show(st) {
		if (!st || !st.disks) {
			dom.content(this.root, set.box(_('Storage'), 'hard-drive', [ set.info(_('The storage service is not running.')) ]));
			return;
		}
		this.st = st;
		dom.content(this.root, [
			set.box(_('USB Disks'), 'hard-drive', this.disks(st), null, 'storage-disks'),
			set.box(_('File Sharing'), 'network', this.sharing(st), null, 'storage-sharing')
		]);
	},

	disks(st) {
		const eject = (d) => E('button', { 'type': 'button', 'class': 'btn cbi-button', 'title': _('Eject'), 'click': (ev) => {
			ev.stopPropagation();
			ev.currentTarget.disabled = true;
			callEject(d.device).then((r) => {
				if (!r?.ok)
					ui.addNotification(null, E('p', {}, [ _('Could not eject %s: %s').format(d.label || d.device, r?.error || _('unknown error')) ]), 'warning');
				else
					ui.addNotification(null, E('p', {}, [ _('%s can be unplugged now.').format(diskName(d)) ]), 'info');
				return this.reload();
			});
		} }, [ data.icon('unplug'), ' ', _('Eject') ]);

		const use = (d) => {
			if (!d.size) return '-';

			const pct = Math.min(100, Math.round(d.used * 100 / d.size));

			return E('div', { 'class': 'u-nas-use' }, [
				E('div', { 'class': 'u-nas-bar' }, [ E('span', { 'style': `width:${pct}%` }) ]),
				E('span', { 'class': 'u-muted' }, [ _('%s free of %s').format(bytes(d.avail), bytes(d.size)) ])
			]);
		};

		return [
			set.table([
				[ _('Disk'), (d) => E('strong', {}, [ diskName(d) ]) ],
				[ _('Format'), (d) => (FS[d.type] || d.type) + (d.ro ? ` · ${_('read-only')}` : '') ],
				[ _('Space'), use ],
				[ _('Share'), (d) => st.enabled && d.share ? d.share : '-' ],
				[ '', eject, 'u-tr' ]
			], st.disks, null, _('Plug a USB disk or stick into the router\'s USB port. ext4, exFAT, FAT32 and NTFS are mounted and shared automatically.')),
			E('p', { 'class': 'u-muted' }, [ _('Eject a disk before unplugging it, so nothing that is still being written is lost.') ])
		];
	},

	sharing(st) {
		const f = new set.Form();
		const host = st.address || window.location.hostname;
		const shares = st.disks.map((d) => d.share).filter(Boolean);
		let state;

		if (!st.enabled)
			state = [ 'info', _('Off. The disks stay mounted on the router but are not shared.') ];
		else if (!shares.length)
			state = [ 'info', _('On. Disks are shared as soon as one is plugged in.') ];
		else if (!st.running)
			state = [ 'triangle-alert', _('On, but the file server is not running. Check the system log.') ];
		else
			state = [ 'circle-check', E('span', {}, [
				_('Sharing on your network. Windows: open File Explorer and type %s in the address bar. Mac: Finder › Go › Connect to Server, %s.').format(
					`\\\\${host}\\${shares[0]}`, `smb://${host}`),
				st.access == 'password' ? ' ' + _('Sign in as %s with the password below.').format(st.username) : ''
			]) ];

		f.check('enabled', _('Enable'), !!st.enabled, _('Share the USB disks on the LAN (SMB)'));
		const modes = Array.isArray(st.access_modes) ? st.access_modes : FALLBACK.access_modes;
		const lo = st.pw_min ?? FALLBACK.pw_min, hi = st.pw_max ?? FALLBACK.pw_max;

		f.select('access', _('Access'), st.access, modes.map((m) => [ m, ACCESS[m] || m ]),
			{ show: (v) => v.enabled });
		f.text(_('User Name'), st.username, { show: (v) => v.enabled && v.access == 'password' });
		f.input('password', _('Password'), st.password, { password: true, show: (v) => v.enabled && v.access == 'password',
			/* the router also refuses control characters */
			validate: (v) => v.length < lo || v.length > hi ? _('Use %d to %d characters.').format(lo, hi) :
				/[\x00-\x1f\x7f]/.test(v) ? _('The password cannot contain control characters such as Tab.') : null });
		f.check('readonly', _('Read-only'), !!st.readonly, _('Clients can read files but not change them'), { show: (v) => v.enabled });
		f.refresh();

		const msg = E('span', { 'class': 'u-ebar-msg' });
		const btn = E('button', { 'type': 'button', 'class': 'btn cbi-button-action' }, [ _('Save') ]);

		btn.addEventListener('click', () => {
			if (!f.validate()) return;

			const v = f.values();
			const req = { enabled: !!v.enabled, access: v.access, readonly: !!v.readonly };

			if (v.access == 'password' && v.password != st.password) req.password = v.password;
			btn.disabled = true;
			callSet(req.enabled, req.access, req.password, req.readonly).then((r) => {
				if (!r?.ok) throw new Error(r?.error || _('Saving failed'));
				return this.reload();
			}).catch((e) => {
				btn.disabled = false;
				dom.content(msg, e.message);
				msg.className = 'u-ebar-msg u-bad';
			});
		});

		return [
			E('div', { 'class': 'u-sinfo' }, [ data.icon(state[0]), E('span', {}, [].concat(state[1])) ]),
			f.node,
			E('div', { 'class': 'u-frow' }, [ E('div', { 'class': 'u-flabel' }), E('div', { 'class': 'u-sacts' }, [ btn, msg ]) ])
		];
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
