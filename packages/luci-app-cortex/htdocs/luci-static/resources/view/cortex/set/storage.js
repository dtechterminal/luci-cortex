'use strict';
'require view';
'require cortex.dom as dom';
'require cortex.modal as ui';
'require rpc';
'require cortex.data as data';
'require cortex.renew as renew';
'require cortex.flowdrive as drive';
'require cortex.cryptdrive as crypt';
'require cortex.usbport as usbport';
'require cortex.set as set';
'require cortex.e as E';

/*
 * Settings > USB: what the port is used for (cortex/usbport.js), and the
 * settings of that use only. Storage: USB disks (package cortex-nas). Every mounted partition (ext4, exFAT, FAT, NTFS) is shared on
 * the LAN over SMB, named after its label, with a password or as guest.
 * Changes apply at once (rpc cortex.nas set): sharing never touches the
 * network configuration. Flow History: cortex.flows set_history, on a drive
 * that the person picks here. Encrypted drives: cortex/cryptdrive.js. Licensed to the public under the Apache License 2.0.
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
		return Promise.all([ set.useStyles(), set.quiet(callStatus(), null), set.quiet(drive.status(), null), crypt.status(), usbport.status() ]);
	},

	render([ , st, flows, enc, usb ]) {
		this.root = E('div', { 'class': 'u-set u-usb u-fold' });
		this.show(st, flows, enc, usb);
		/* a disk that comes or goes; the space on it now and then */
		renew.page(this, { on: 'disks services usb net', draw: () => this.show(this.st, this.flowst, this.enc, this.usb), load: () => Promise.all([ set.quiet(callStatus(), null), set.quiet(drive.status(), null), crypt.status(), usbport.status() ]).then(([ s, f, e, u ]) => { this.st = s?.disks ? s : this.st; this.flowst = f ?? this.flowst; this.enc = e ?? this.enc; this.usb = u ?? this.usb; }) });

		return this.root;
	},

	reload() {
		return Promise.all([ set.quiet(callStatus(), null), set.quiet(drive.status(), null), crypt.status(), usbport.status() ]).then(([ st, flows, enc, usb ]) => this.show(st, flows, enc, usb));
	},

	show(st, flows, enc, usb) {
		const again = () => this.reload(), down = !st?.disks;
		/* nothing plugged in: what is still set for a drive that is away */
		const files = !usb || usbport.used(usb, 'storage'), empty = usb?.port && !usb.devices.length;

		if (down) {
			dom.content(this.root, [ usb && usbport.box(usb, again), files && set.box(_('Storage'), 'hard-drive', [ set.info(_('The storage service is not running.')) ]) ].filter(Boolean));
			return;
		}
		Object.assign(this, { st, flowst: flows, enc, usb });
		dom.content(this.root, [
			usb && usbport.box(usb, again),
			usb && usbport.used(usb, 'internet') && usbport.internet(usb),
			files && set.box(_('USB Disks'), 'hard-drive', this.disks(st, enc), null, 'storage-disks'),
			(files || empty && enc?.drives?.length) && crypt.box(enc, st, again),
			files && set.box(_('File Sharing'), 'network', this.sharing(st), null, 'storage-sharing'),
			/* a router without a USB port, or whose recorder is older, has none */
			(files && flows?.history?.usable || (files || empty) && flows?.history?.on) && set.box(_('Flow History'), 'history', this.history(st, flows), null, 'storage-flows')
		].filter(Boolean));
	},

	disks(st, enc) {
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
				[ '', (d) => { const e = crypt.of(enc, d); return e ? crypt.locker(e) : eject(d); }, 'u-tr' ]
			], st.disks, null, _('Plug a USB disk or stick into the router\'s USB port. ext4, exFAT, FAT32 and NTFS are mounted and shared automatically.')),
			E('p', { 'class': 'u-muted' }, [ _('Eject a disk before unplugging it, so nothing that is still being written is lost.') ])
		];
	},

	/* Insights > Flows for longer than the router's memory holds */
	history(st, flows) {
		const h = flows.history, f = new set.Form(), bad = drive.problem(h);
		const disks = st.disks.filter((d) => d.uuid), chosen = disks.find((d) => d.uuid == h.drive);
		const label = (d) => `${d.label || d.device.replace(/^\/dev\//, '')} · ${_('%s free of %s').format(bytes(d.avail), bytes(d.size))}`;
		const since = h.oldest ? _('Goes back to %s, %s used.').format(drive.date(h.oldest), bytes(h.bytes)) : _('Nothing is written yet. The first write comes within a few minutes.');
		const state = flows.mode == 'off' ? [ 'info', _('Flows are not recorded. Turn that on under Insights > Flows first.') ] :
			bad ? [ 'triangle-alert', bad ] :
			!h.on ? [ 'info', _('Off. Insights > Flows keeps connections in the router\'s memory only, usually for some hours, and loses them at a restart.') ] :
			[ 'circle-check', _('On.') + ' ' + since + (h.restarted ? ' ' + _('The history that was there was damaged, so a new one was begun.') : '') ];

		f.check('on', _('Enable'), h.on, _('Keep the connections of Insights > Flows on a USB drive, and a month of the charts and of each client\'s traffic'));
		f.select('drive', _('Drive'), h.drive || disks[0]?.uuid, [
			...disks.map((d) => [ d.uuid, label(d) ]),
			...(h.drive && !chosen ? [ [ h.drive, _('%s (not plugged in)').format(h.name || _('The drive')) ] ] : []),
			...(!disks.length && !h.drive ? [ [ '', _('Plug in a USB drive') ] ] : [])
		], { show: (v) => v.on, validate: (v) => v ? null : _('Plug in a USB drive first.') });
		f.select('size', _('Size Limit'), h.size, h.sizes.map((mb) => {
			const s = drive.lasts(h, mb), days = Math.max(1, Math.round(s / 86400));
			return [ mb, drive.size(mb) + (!s ? '' : ` · ${days > 730 ? _('more than 2 years at the rate so far') : _('about %d days at the rate so far').format(days)}`) ];
		}), { show: (v) => v.on });

		const msg = E('span', { 'class': 'u-ebar-msg' });
		const fail = (btn, text) => {
			btn.disabled = false;
			dom.content(msg, [ text ]);
			msg.className = 'u-ebar-msg u-bad';
		};
		const save = E('button', { 'type': 'button', 'class': 'btn cbi-button-action', 'click': () => {
			if (!f.validate()) return;
			const v = f.values(), d = disks.find((x) => x.uuid == v.drive);

			save.disabled = true;
			drive.set(!!v.on, v.drive || '', d ? d.label || d.device.replace(/^\/dev\//, '') : h.name || '', +v.size || h.size).then((r) => {
				if (!r?.ok) throw new Error(r?.error);
				return this.reload();
			}).catch((e) => {
				console.warn('cortex.flows:', e);
				fail(save, _('The router did not save this. Reload this page to try again.'));
			});
		} }, [ _('Save') ]);
		const wipe = E('button', { 'type': 'button', 'class': 'btn cbi-button-negative', 'click': () => ui.showModal(_('Delete History'), [
			E('p', {}, [ _('Delete the flow history on %s, and the charts and totals that were kept with it? Other files on the drive stay. What is in the router\'s memory stays until newer connections take its place; the last day of the charts is written again.').format(h.name || _('the drive')) ]),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]), ' ',
				E('button', { 'class': 'btn cbi-button-negative important', 'click': () => {
					ui.hideModal();
					wipe.disabled = true;
					drive.clear().then((r) => {
						if (!r?.ok) throw new Error(r?.error);
						return this.reload();
					}).catch((e) => {
						console.warn('cortex.flows:', e);
						fail(wipe, _('The history could not be deleted. Is the drive plugged in?'));
					});
				} }, [ _('Delete History') ])
			])
		]) }, [ _('Delete History') ]);

		f.refresh();
		return [
			E('div', { 'class': 'u-sinfo' }, [ data.icon(state[0]), E('span', {}, [ state[1] ]) ]),
			f.node,
			E('p', { 'class': 'u-muted' }, [ _('The history says which device visited which site, and when. Whoever takes the drive can read it. At the size limit the oldest entries go first. Other files on the drive are not touched.') ]),
			E('div', { 'class': 'u-frow' }, [ E('div', { 'class': 'u-flabel' }), E('div', { 'class': 'u-sacts' }, [ save, ...(chosen ? [ wipe ] : []), msg ]) ])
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
