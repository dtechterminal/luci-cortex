'use strict';
'require baseclass';
'require uci';
'require cortex.dom as dom';
'require cortex.data as data';
'require cortex.ui as cui';
'require cortex.set as set';
'require cortex.radio as radio';
'require cortex.chanai as chanai';
'require cortex.vlanui as vui';
'require cortex.e as E';

/*
 * The Settings tab of the router's panel (cortex/devicepanel.js), loaded when
 * somebody opens it. opts: { redraw() }.
 * Licensed to the public under the Apache License 2.0.
 */

const DeviceSettings = baseclass.extend({
	__init__(opts) { this.opts = opts; },

	/*
	 * Name, Radios (per band: width, channel, transmit power, minimum RSSI), IP
	 * Settings, Advanced, Manage. What is changed is staged through the shared form
	 * and LuCI's apply with its way back; the router's own address stays in the
	 * Networks editor, which owns the checks that keep this browser connected.
	 */
	render() {
		const box = E('div', {}, [ cui.section(null, [ E('span', { 'class': 'u-muted' }, [ _('Loading…') ]) ]) ]);

		Promise.all([ set.useStyles(), uci.load([ 'system', 'network', 'wireless' ]), set.radios(), L.resolveDefault(chanai.status(), null) ])
			.then(([ , , rinfo, ai ]) => {
				const devs = radio.devices(rinfo);

				return radio.load(devs).then((lists) => dom.content(box, this.form({ rinfo, ai, devs, lists })));
			}).catch(
			(e) => { console.warn(e); dom.content(box, cui.section(null, [ cui.note(_('The router did not answer. Reload this page to try again.')) ])); });

		return box;
	},

	/* rad: { rinfo, ai, devs, lists } for the Radios rows (cortex/radio.js) */
	form(rad) {
		const sys = uci.sections('system', 'system')[0] || {};
		const lan = uci.get('network', 'lan') || {};
		/* the LAN bridge's device section (cortex/vlan.js lanBridge()) */
		const devsec = vui.lanBridge();
		const f = new set.Form();

		/* The router's own address stays in the Networks editor, which owns
		   the browser-lockout checks; here it is shown with a link. */
		f.input('hostname', _('Name'), sys.hostname || '', { validate: (v) => data.HOSTNAME.test(v) ? null : _('Letters, digits and hyphens; up to 63 characters.') });
		/* Radios, per band, as UniFi's device settings show them */
		const radSaves = [];
		if (rad?.devs.length) {
			f.head(_('Radios'));
			rad.devs.forEach((d) => radSaves.push(radio.rows(f, d, { rinfo: rad.rinfo, ai: rad.ai, lists: rad.lists[d['.name']] })));
		}
		f.head(_('IP Settings'));
		f.text(_('IP Configuration'), E('span', {}, [ lan.proto == 'dhcp' ? _('DHCP') : `${_('Static')} · ${set.cidr(lan) || '-'}`, ' ',
			E('a', { 'href': L.url('admin/settings/networks') }, [ _('Edit in Networks') ]) ]));
		f.head(_('Advanced'));
		f.input('mtu', _('Jumbo Frames (MTU)'), devsec?.mtu || '', { placeholder: '1500', type: 'number', show: () => !!devsec,
			validate: (v) => !v || (+v >= set.MTU_MIN && +v <= set.MTU_MAX) ? null : _('Enter %d-%d, or leave empty for 1500.').format(set.MTU_MIN, set.MTU_MAX) });

		const ed = set.editor({
			flat: true,
			form: f,
			back: () => { uci.unload([ 'system', 'network', 'wireless' ]); this.opts.redraw(); },
			save: (v) => {
				set.put('system', sys['.name'], 'hostname', v.hostname);
				radSaves.forEach((fn) => fn(v));

				if (devsec && (v.mtu || null) != (devsec.mtu || null))
					set.put('network', devsec['.name'], 'mtu', v.mtu || null);
			}
		});

		const manage = (label, href, tip) => E('div', { 'class': 'u-pman' }, [
			E('a', { 'href': href }, [ label ]),
			E('span', { 'class': 'u-help-trigger', 'data-tip': tip, 'aria-label': tip, 'role': 'img' }, [ data.icon('info') ])
		]);

		return [
			cui.section(null, [ ed ], { cls: 'u-psec-form' }),
			cui.section(_('Manage'), [
				manage(_('Load Configuration'), L.url('admin/system/flash'), _('Restore a configuration backup (Backup / Flash Firmware).')),
				manage(_('Manual Firmware Update'), L.url('admin/settings/updates'), _('Install firmware from Settings › Updates; the firmware slots are under Management.')),
				manage(_('Restart'), L.url('admin/settings/management') + '#maintenance', _('Restart from Settings › Management › Backup and Restart, with a confirmation.'))
			], { id: 'device.manage' })
		];
	}
});

return baseclass.extend({ DeviceSettings });
