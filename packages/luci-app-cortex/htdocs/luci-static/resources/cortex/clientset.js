'use strict';
'require baseclass';
'require cortex.dom as dom';
'require uci';
'require cortex.modal as ui';
'require cortex.data as data';
'require cortex.ui as cui';
'require cortex.e as E';

/*
 * A client's Settings tab and the choice of its icon: methods of the Clients
 * view (view/cortex/clients.js), which takes them in when they are needed.
 * Licensed to the public under the Apache License 2.0.
 */

const CLASS_NAME = data.CLASS_NAME;

/* icon picker categories: [ group, title, classes ]; the classes of each
   group come from data.CLASS_GROUP (cortex-clientid's fingerprint.uc GROUP,
   checked by the cortex-clientid tests) */
const ICON_CATEGORIES = [
	[ 'handheld', _('Phones & Tablets') ],
	[ 'computer', _('Computers') ],
	[ 'watch', _('Watches') ],
	[ 'media', _('TV & Audio') ],
	[ 'console', _('Game Consoles') ],
	[ 'printer', _('Printers') ],
	[ 'camera', _('Cameras') ],
	[ 'network', _('Network Devices') ],
	[ 'iot', _('Smart Home') ]
].map(([ id, title ]) => [ id, title, Object.keys(data.CLASS_GROUP).filter((k) => data.CLASS_GROUP[k] == id) ]);

function canLoadDeviceImages(devices) {
	const urls = devices.slice(0, 2).map((d) => data.devImage({ id: d.dev_id }, 48)?.src).filter(Boolean);

	if (!urls.length || !navigator.onLine)
		return Promise.resolve(false);

	return new Promise((resolve) => {
		const timer = setTimeout(() => resolve(false), 2500);
		let left = urls.length;

		const done = (ok) => {
			clearTimeout(timer);
			resolve(ok);
		};

		urls.forEach((url) => {
			const image = new Image();
			image.referrerPolicy = 'no-referrer';
			image.onload = () => done(true);
			image.onerror = () => { if (--left == 0) done(false); };
			image.src = url;
		});
	});
}

const parts = {
	iconPicker(c, trigger) {
		const current = c.ident?.override;
		let selection = current, remote = false, saving = false, timer, request = 0;
		const search = E('input', { type: 'search', class: 'cbi-input-text', maxlength: 96,
			'placeholder': _('Search by name or vendor'), 'aria-label': _('Search by name or vendor') });
		const category = E('select', { 'class': 'cbi-input-select', 'aria-label': _('Category') }, [
			E('option', { value: '' }, [ _('All Categories') ]),
			...ICON_CATEGORIES.map(([ id, title ]) => E('option', { value: id }, [ title ]))
		]);
		const grid = E('div', { 'class': 'u-icon-grid', 'role': 'group', 'aria-label': _('Icons') });
		const status = E('div', { 'class': 'u-acts-msg', 'role': 'status' }, [ _('Loading icons…') ]);
		const same = (a, b) => a?.dev_id == b?.dev_id && (a?.dev_id || a?.glyph == b?.glyph);
		const active = () => grid.isConnected && document.body.classList.contains('modal-overlay-active');
		const close = () => {
			clearTimeout(timer);
			request++;
			ui.hideModal();
			(trigger.isConnected ? trigger : this.panel.node.querySelector('.u-icon-edit'))?.focus();
		};

		const write = async (value) => {
			saving = true;
			form.inert = true;
			cancel.disabled = reset.disabled = save.disabled = true;

			try {
				const r = await data.setIconOverride(c.mac, value);

				if (!r?.ok)
					throw new Error(_('Could not save the icon.'));
			}
			catch (e) {
				saving = false;
				form.inert = false;
				cancel.disabled = false;
				reset.disabled = !current;
				save.disabled = same(selection, current);
				dom.content(status, e.message || _('Could not save the icon.'));
				return;
			}

			close();
			const snap = await data.load();
			this.snap = snap;
			this.draw();
			this.open(c.mac, true);
			this.panel.node?.querySelector('.u-icon-edit')?.focus();
		};

		const cancel = E('button', { type: 'button', class: 'btn', click: close }, [ _('Cancel') ]);
		const reset = E('button', { type: 'button', class: 'btn', disabled: current ? null : '', click: () => write(null) },
			[ _('Reset to automatic') ]);
		const save = E('button', { type: 'button', class: 'btn cbi-button-positive', disabled: '', click: () => write(selection) }, [ _('Save') ]);
		const form = E('div', {}, [ E('div', { 'class': 'u-icon-filters' }, [ search, category ]), grid ]);

		const render = (r) => {
			dom.content(status, r.more ? _('Refine your search to see more devices.') :
				r.devices.length ? '' : _('No matching devices.'));
			dom.content(grid, r.devices.map((d) => {
				const kind = data.classGlyph(d.icon || d.glyph);
				const b = E('button', {
					'type': 'button', 'aria-pressed': String(!!same(d, selection)),
					'click': () => {
						selection = d;
						grid.querySelectorAll('button').forEach((other) => other.setAttribute('aria-pressed', String(b === other)));
						save.disabled = saving || !!same(selection, current);
					}
				}, [
					cui.client({ kind, dev: d.dev_id ? { id: d.dev_id } : null }, 48),
					E('span', {}, [ d.name ]),
					d.vendor ? E('small', {}, [ d.vendor ]) : ''
				]);
				return b;
			}));
		};

		const glyphs = () => {
			const kinds = category.value ? ICON_CATEGORIES.find(([ id ]) => id == category.value)[2] : data.classes;
			const q = search.value.trim().toLowerCase();

			return { devices: kinds.filter((glyph) => CLASS_NAME[glyph].toLowerCase().includes(q))
				.map((glyph) => ({ glyph, name: CLASS_NAME[glyph] })) };
		};

		const query = async () => {
			const version = ++request;
			const r = remote ? await L.resolveDefault(data.searchDevices(search.value, category.value, 24), null) : null;

			if (version !== request || !active() || saving)
				return;

			remote = !!r?.available;
			render(remote ? r : glyphs());
		};

		search.addEventListener('input', () => {
			clearTimeout(timer);
			request++;
			timer = setTimeout(query, 200);
		});
		category.addEventListener('change', () => { clearTimeout(timer); query(); });
		ui.showModal(_('Change Icon'), [ form, status, E('div', { 'class': 'right u-icon-actions' }, [ cancel, reset, save ]) ],
			'u-icon-picker');
		form.inert = true;

		L.resolveDefault(data.searchDevices('', '', 24), null).then(async (r) => {
			remote = !!r?.available && await canLoadDeviceImages(r.devices);

			if (active()) {
				form.inert = false;
				render(remote ? r : glyphs());
				search.focus();
			}
		});
	},

	/*
	 * Settings: Name (Alias), Vendor, Model, Note,
	 * IP Settings, Quick Actions, then Block and Remove. Fixed IP, its DNS
	 * record and Block are staged as ordinary UCI changes (dhcp host /
	 * firewall rule) and take effect through LuCI's Unsaved Changes ->
	 * Save & Apply, with its rollback; Disconnect is immediate.
	 */
	settings(c) {
		const box = E('div', {}, [ cui.section(null, [ E('span', { 'class': 'u-muted' }, [ _('Loading…') ]) ]) ]);

		Promise.all([ uci.load('dhcp'), uci.load('firewall') ]).then(() => dom.content(box, this.actions(c)), (e) =>
			dom.content(box, cui.section(null, [ E('span', { 'class': 'u-bad' }, [ e.message ]) ])));

		return [ cui.section(null, this.identity(c)), box ];
	},

	/* Hostname, then name (alias), vendor, model and note (cortex-clientid), saved straight away. */
	identity(c) {
		const own = c.hostname || c.ident?.fqdn;
		const host = own ? [ E('label', { 'class': 'u-flabel' }, [ _('Hostname') ]), E('input', { 'type': 'text', 'class': 'cbi-input-text', 'value': own, 'disabled': '', 'aria-label': _('Hostname') }) ] : [];

		if (!this.snap.identify)
			return [ ...host, E('label', { 'class': 'u-flabel' }, [ _('Name (Alias)') ]),
				E('p', { 'class': 'u-muted' }, [ _('Install the cortex-clientid package to name devices and choose their icons.') ]) ];

		const alias = c.ident?.name_source == 'alias';
		const msg = this.idMsg || [ '', '' ];
		const status = E('div', { 'class': `u-acts-msg ${msg[1]}` }, [ msg[0] ]);
		const legacy = c.ident?.alias;
		const nameIn = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'maxlength': 64, 'value': alias ? c.name : '',
			'placeholder': c.display, 'aria-label': _('Name (Alias)') });
		const noteIn = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'maxlength': 256, 'value': c.ident?.note || '', 'aria-label': _('Note') });
		/* typed in when detection finds none; the detected value is the
		   placeholder, and what is typed wins over it */
		const detVendor = legacy?.vendor ? '' : (c.vendor || ''), detModel = legacy?.model ? '' : (c.model || c.dev?.name || '');
		const vendorIn = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'maxlength': 64, 'value': legacy?.vendor || '',
			'placeholder': detVendor || _('Not detected'), 'aria-label': _('Vendor') });
		const modelIn = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'maxlength': 64, 'value': legacy?.model || '',
			'placeholder': detModel || _('Not detected'), 'aria-label': _('Model') });
		this.idMsg = null;

		const done = (text) => () => {
			this.idMsg = [ text, 'u-ok' ];

			return data.load().then((s) => { this.snap = s; this.draw(); this.open(c.mac, true); });
		};
		const fail = (e) => { dom.content(status, e.message || String(e)); status.className = 'u-acts-msg u-bad'; };

		return [
			...host,
			E('label', { 'class': 'u-flabel' }, [ _('Name (Alias)') ]),
			nameIn,
			E('label', { 'class': 'u-flabel' }, [ _('Vendor') ]),
			vendorIn,
			E('label', { 'class': 'u-flabel' }, [ _('Model') ]),
			modelIn,
			E('label', { 'class': 'u-flabel' }, [ _('Note') ]),
			noteIn,
			E('div', { 'class': 'u-acts-row u-mt8' }, [
				E('button', { 'class': 'btn cbi-button-positive', 'click': () =>
					data.setAlias(c.mac, nameIn.value, legacy, noteIn.value.trim(), vendorIn.value.trim(), modelIn.value.trim()).then(done(_('Saved.')), fail) }, [ _('Save') ]),
				alias ? E('button', { 'class': 'btn', 'click': () =>
					data.setAlias(c.mac, '', legacy, noteIn.value.trim()).then(done(_('Detected name restored.')), fail) }, [ _('Use detected') ]) : ''
			]),
			status
		];
	},

	actions(c) {
		const host = data.hostOf(c.mac), rule = data.blockOf(c.mac);
		const synthetic = c.mac == '00:00:00:00:00:00';
		const ipIn = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'value': host?.ip || c.ip || '', 'placeholder': '192.168.1.100', 'aria-label': _('Fixed IP Address') });
		const dnsIn = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'value': host?.name || '', 'placeholder': String(c.hostname || c.name || '').replace(/[^A-Za-z0-9-]/g, '-'), 'aria-label': _('Local DNS Record') });
		const msg = this.actMsg || [ '', '' ];
		const status = E('div', { 'class': `u-acts-msg ${msg[1]}` }, [ msg[0] ]);
		const protectedWhy = c.gateway ? _('This is the upstream gateway.') : synthetic ? _('Not a real device.') : null;

		this.actMsg = null;

		/* Redraw the tab so it reflects the staged state, keeping the message. */
		const stage = (what) => uci.save().then(() => ui.changes.init()).then(() => {
			this.actMsg = [ `${what} ${_('Review and apply it under Unsaved Changes.')}`, 'u-ok' ];
			this.panel.draw();
		}, (e) => { dom.content(status, e.message); status.className = 'u-acts-msg u-bad'; });

		const bad = (text) => { dom.content(status, text); status.className = 'u-acts-msg u-bad'; };

		const saveIp = () => {
			const ip = ipIn.value.trim();
			const dns = dnsOn.checked ? dnsIn.value.trim() : '';

			if (!data.IP4.test(ip))
				return bad(_('Enter a valid IPv4 address.'));

			if (dns && !data.HOSTNAME.test(dns))
				return bad(_('Letters, digits and hyphens; up to 63 characters.'));

			const taken = uci.sections('dhcp', 'host').filter((h) => h.ip == ip && h['.name'] != host?.['.name'])[0];

			if (taken)
				return bad(_('%s is already reserved for another device.').format(ip));

			const sid = host ? host['.name'] : uci.add('dhcp', 'host');

			if (!host)
				uci.set('dhcp', sid, 'mac', c.mac);

			uci.set('dhcp', sid, 'name', dns || null);
			uci.set('dhcp', sid, 'ip', ip);

			return stage(_('Fixed IP %s staged.').format(ip));
		};

		/* CL05: Local DNS Record is listed from the start, disabled until
		   Fixed IP is on; its name field opens when it is ticked. */
		const dnsOn = E('input', { 'type': 'checkbox', 'checked': host?.name ? '' : null, 'disabled': host ? null : '', 'change': (ev) => {
			dnsIn.hidden = !ev.target.checked;
			if (ev.target.checked)
				dnsIn.focus();
		} });
		const fixed = E('input', { 'type': 'checkbox', 'checked': host ? '' : null, 'disabled': protectedWhy ? '' : null, 'change': (ev) => {
			editor.hidden = save.hidden = !ev.target.checked;
			dnsOn.disabled = !ev.target.checked;
			dnsIn.hidden = !(ev.target.checked && dnsOn.checked);
			if (!ev.target.checked && host) {
				uci.remove('dhcp', host['.name']);
				stage(_('Reservation removal staged.'));
			}
		} });
		const editor = E('div', { 'class': 'u-pfix', 'hidden': host ? null : '' }, [ ipIn ]);
		const save = E('div', { 'class': 'u-acts-row u-mt8', 'hidden': host ? null : '' }, [
			E('button', { 'class': 'btn', 'click': saveIp }, [ host ? _('Update') : _('Reserve') ]) ]);

		dnsIn.hidden = !host?.name;

		const block = () => ui.showModal(_('Block %s?').format(c.display), [
			E('p', {}, [ _('Adds a firewall rule that rejects traffic this device sends through the router (MAC %s).').format(c.mac) ]),
			E('p', { 'class': 'u-muted' }, [ _('If this is the device you are using, you will lose access once the change is applied.') ]),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]), ' ',
				E('button', { 'class': 'btn cbi-button-negative important', 'click': () => {
					const sid = uci.add('firewall', 'rule');

					/* the firewall puts it in a comment of at most 127 bytes */
					uci.set('firewall', sid, 'name', `Block ${dom.short(c.display, 60)}`);
					uci.set('firewall', sid, 'src', '*');
					uci.set('firewall', sid, 'src_mac', c.mac);
					uci.set('firewall', sid, 'dest', '*');
					/* without it fw4 takes TCP and UDP only; /etc/init.d/cortex-block
					 * ends the connections that are open */
					uci.set('firewall', sid, 'proto', 'all');
					uci.set('firewall', sid, 'target', 'REJECT');
					ui.hideModal();

					return stage(_('Block rule staged.'));
				} }, [ _('Block') ])
			])
		]);

		const kick = () => ui.showModal(_('Disconnect %s?').format(c.display), [
			E('p', {}, [ _('The device is disconnected from %s now. It may reconnect straight away.').format(c.wireless.iface.ssid || data.devName(c.wireless.iface.ifname)) ]),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]), ' ',
				E('button', { 'class': 'btn cbi-button-negative important', 'click': () => {
					ui.hideModal();

					return data.kick(c.wireless.iface.ifname, c.mac).then(() => {
						dom.content(status, _('Disconnected.'));
						status.className = 'u-acts-msg u-ok';
					}, (e) => bad(e.message));
				} }, [ _('Disconnect') ])
			])
		]);

		/* Remove: forget what the router stores about this client (its
		   reservation and alias); the neighbour entry itself is live data. */
		const forget = () => {
			const tasks = [];

			if (host) uci.remove('dhcp', host['.name']);
			if (this.snap.identify && c.ident?.name_source == 'alias') tasks.push(data.setAlias(c.mac, '', null, ''));

			return Promise.all(tasks).then(() => host ? stage(_('Reservation removal staged.')) : this.panel.draw(), (e) => bad(e.message));
		};

		return [
			cui.section(_('IP Settings'), [
				E('label', { 'class': 'u-check' }, [ fixed, E('span', {}, [ _('Fixed IP Address') ]) ]),
				editor,
				E('label', { 'class': 'u-check' }, [ dnsOn, E('span', {}, [ _('Local DNS Record') ]) ]),
				dnsIn,
				save,
				host ? E('p', { 'class': 'u-muted' }, [ _('Reserved: %s').format(host.ip || '-') ]) : ''
			], { id: 'client.ip' }),
			cui.section(_('Quick Actions'), [ E('div', { 'class': 'u-qacts' }, [
				cui.quick('activity', _('Ping Test'), null, true, _('Not available on this router.')),
				cui.quick('ban', _('Block App'), null, true, _('Application blocking needs a DPI engine this router does not have.')),
				cui.quick('unplug', _('Disconnect'), kick, !(c.wireless && !protectedWhy), c.wireless ? protectedWhy : _('Only WiFi clients can be disconnected.'))
			]) ], { id: 'client.quick' }),
			rule ? cui.section(null, [ E('div', { 'class': 'u-acts-row' }, [ E('span', { 'class': 'u-bad' }, [ _('Blocked') ]),
				E('button', { 'class': 'btn', 'click': () => { uci.remove('firewall', rule['.name']); return stage(_('Unblock staged.')); } }, [ _('Unblock') ]) ]) ]) : '',
			cui.danger([
				rule ? null : [ _('Block'), block, !!protectedWhy, protectedWhy ],
				[ _('Remove'), forget, !(host || c.ident?.name_source == 'alias'), _('Nothing stored for this client.') ]
			]),
			status
		];
	}
};

return baseclass.extend({ parts });
