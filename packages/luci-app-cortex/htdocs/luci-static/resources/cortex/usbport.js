'use strict';
'require baseclass';
'require rpc';
'require cortex.data as data';
'require cortex.job as job';
'require cortex.set as set';
'require cortex.e as E';

/*
 * Settings > USB > USB Port (package cortex-usb): what is plugged in and its one use.
 * The rule is the router's (cortex.usb status): one device has one use, and with a hub
 * each device has its own. This says it in words, and lets a person choose where a
 * device offers two. Licensed to the public under the Apache License 2.0.
 */

const callStatus = rpc.declare({ object: 'cortex.usb', method: 'status', expect: { '': {} } });
const callUse = rpc.declare({ object: 'cortex.usb', method: 'use', params: [ 'id', 'use' ], expect: { '': {} } });

const WORK = { topic: 'usb', status: () => set.quiet(callStatus(), null), words: {
	busy: _('Files on it are in use, so nothing was changed. Close them and try again.'),
	system: _('The router itself keeps its apps on this drive, so it stays a drive.'),
	gone: _('The device was unplugged. Plug it in and start over.'),
	running: _('The router is still busy with the USB port. Wait for that to end.')
} };

const KIND = { phone: _('Phone'), net: _('Phone or modem'), modem: _('Modem'), drive: _('Drive'), printer: _('Printer'), input: _('Keyboard or mouse'), media: _('Camera or sound'), other: _('Another device') };
const USE = { internet: _('Internet'), storage: _('Storage') };
const ABOUT = { internet: _('The router goes online through this device.'), storage: _('The router opens the files on it and can share them on your network.') };
const ICON = { internet: 'globe', storage: 'hard-drive' };
const TAKES = { internet: _('a phone or modem for the Internet'), storage: _('a drive or stick for files') };
/* what stops with the use that it had */
const STOPS = { internet: _('The Internet through this device stops.'), storage: _('Its files are closed safely first and are no longer shared. Nothing on it is erased. An encrypted drive is locked.') };

const name = (d) => d.name || KIND[d.kind] || KIND.other;
const first = (s) => s.charAt(0).toUpperCase() + s.slice(1);

return baseclass.extend({
	/* null: an older firmware, which has no such rule */
	status: () => WORK.status().then((s) => s?.devices ? s : null),

	/* does a device have this use now? */
	used: (st, use) => st.devices.some((d) => d.use == use),

	/* the connection of the USB port while it has another use: nobody sets that up now */
	away(st) { return st?.devices.length && !this.used(st, 'internet') ? [ st.wan ] : []; },

	/* [ state for set.chip(), word, what to do ] */
	state(st, d) {
		if (d.left.length)
			return [ 'warn', _('In use'), _('Files on it are in use, so it is still a drive too. Close them, then choose Try Again.') ];
		if (d.use == 'storage')
			return d.disks.length ? [ 'ok', _('Ready') ] : [ 'off', _('Empty'), _('There is no drive or card in it.') ];
		if (d.use == 'internet')
			return !d.online ? [ 'off', _('Not used'), _('Another device on this port already gives the Internet. This one takes over when that one is unplugged.') ] :
				d.link ? [ 'ok', _('Connected') ] : [ 'warn', _('Waiting'), d.apple ? _('Unlock the iPhone, tap Trust and turn on Personal Hotspot.') : _('The device has no connection yet.') ];
		return [ 'off', _('No use'), d.kind == 'phone' && st.uses.includes('internet') ? _('To go online through this phone, turn on USB tethering in its settings.') :
			d.kind == 'modem' ? _('This router has no driver for this kind of modem.') : _('This router has no use for such a device.') ];
	},

	box(st, reload) {
		const acts = (d, word) => d.left.length ? job.button(_('Try Again'), () => this.change(d, d.use, reload)) :
			d.offers.length > 1 ? job.button(word, () => this.change(d, null, reload)) : '';
		const what = (d) => d.use ? E('span', {}, [ data.icon(ICON[d.use]), ' ', USE[d.use] ]) : '-';
		const chip = (d) => { const [ c, t ] = this.state(st, d); return set.chip(t, c); };
		const note = (d) => this.state(st, d)[2];
		let body;

		if (!st.port)
			body = [ set.info(_('This router has no USB port.')) ];
		else if (!st.devices.length)
			body = [ set.info(_('Nothing is plugged in. This port takes %s.').format(st.uses.map((u) => TAKES[u]).join(_(', or '))) + ' ' + _('For several devices at once, use a USB hub.')) ];
		else if (st.devices.length == 1) {
			const d = st.devices[0], f = new set.Form(), help = note(d);

			f.text(_('Device'), E('span', {}, [ E('strong', {}, [ name(d) ]), d.name ? E('span', { 'class': 'u-muted' }, [ ` · ${KIND[d.kind] || KIND.other}` ]) : '' ]));
			f.text(_('Used For'), E('span', {}, [ what(d), ' ', chip(d) ]), { help });
			if (acts(d)) f.text('', acts(d, _('Change Use')), d.left.length ? {} : { help: _('This device can also be used for: %s. It has one use at a time.').format(d.offers.filter((u) => u != d.use).map((u) => USE[u]).join(', ')) });
			f.refresh();
			body = [ f.node ];
		}
		else
			body = [ set.table([
				[ _('Device'), (d) => E('div', {}, [ E('strong', {}, [ name(d) ]), E('div', { 'class': 'u-muted' }, [ KIND[d.kind] || KIND.other ]) ]) ],
				[ _('Used For'), (d) => E('div', {}, [ E('div', {}, [ what(d) ]), chip(d) ]) ],
				[ '', (d) => acts(d, _('Change')), 'u-tr' ]
			], st.devices),
			...st.devices.filter(note).map((d) => E('p', { 'class': 'u-muted' }, [ `${name(d)}: ${note(d)}` ])),
			E('p', { 'class': 'u-muted' }, [ _('Each device on the hub has one use.') ]) ];

		return set.box(_('USB Port'), 'plug', body, null, 'usb-port');
	},

	/* the settings of the use as Internet connection are with the other connections */
	internet(st) {
		const d = st.devices.find((x) => x.online) || st.devices.find((x) => x.use == 'internet');

		return set.box(_('Internet over USB'), 'globe', [
			set.info(_('%s is one of the Internet connections of this router. Which connection goes first, and when this one takes over, is set with the others.').format(name(d)))
		], [ [ _('Internet Connections'), L.url('admin/settings/internet') ] ], 'usb-internet');
	},

	change(d, use, reload) {
		const f = new set.Form(), other = d.offers.find((u) => u != d.use);

		if (!use)
			f.cards('use', _('Use It For'), other, d.offers.map((u) => [ u, USE[u], ABOUT[u], ICON[u] ]), { validate: (v) => v == d.use ? _('This is what it is used for now.') : null });
		job.ask(WORK, { title: use ? name(d) : _('Change the Use of %s').format(name(d)), form: f, then: reload, label: use ? _('Try Again') : _('Change Use'),
			intro: [ use ? STOPS[other] : STOPS[d.use], ...(use ? [] : [ _('The router remembers this for the device.') ]) ],
			go: (v) => callUse(d.id, use || v.use), done: (v) => _('%s is now used for: %s.').format(name(d), USE[use || v.use]) });
	}
});
