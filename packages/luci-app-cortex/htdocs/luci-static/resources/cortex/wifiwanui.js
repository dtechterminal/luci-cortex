'use strict';
'require baseclass';
'require cortex.dom as dom';
'require uci';
'require cortex.modal as ui';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.chanai as chanai';
'require cortex.wifiwan as wifiwan';
'require cortex.repeater as repeater';
'require cortex.e as E';

/*
 * Settings › Internet › WiFi: the editor of the WiFi Internet connection
 * (staged by cortex/wifiwan.js): pick a band, scan, pick a network (or
 * type a hidden one), enter its password; a new one may be meant to
 * become a repeater (cortex/repeater.js) once it is connected. The same
 * form edits a repeater's WiFi (ctx.repeater). And the notice for a WAN whose
 * addresses are the same as a local network's, with the action that moves
 * the local network (applied without rollback, as the setup wizard does
 * for a new LAN address). Licensed to the public under the Apache License
 * 2.0.
 */

const warn = (nodes) => E('div', { 'class': 'u-sinfo warn' }, [ data.icon('triangle-alert'), E('span', {}, [].concat(nodes)) ]);
const say = (el, text, bad) => { el.className = bad ? 'u-fhelp u-bad' : 'u-fhelp'; dom.content(el, text); };

return baseclass.extend({
	/*
	 * The form for uplink u (null: a new one). ctx: { rinfo (set.radios()),
	 * ai (Channel AI status or null), freqs: { radio: iwinfo freqlist },
	 * repeater (u is repeater.find()), extend() (offer the switch of a
	 * routed u to a repeater) }.
	 * -> { form, save(values) }
	 */
	build(u, ctx) {
		const r = wifiwan.read(u);
		const rep = !!ctx.repeater;
		/* a new connection may be meant to become a repeater */
		const canRep = !u && repeater.available();
		const radios = wifiwan.radios(ctx.rinfo);
		const f = new set.Form();
		const bandOf = (n) => radios.find((x) => x.name == n)?.band;
		const bandName = (n) => data.BAND[bandOf(n)] || n;
		const enc0 = wifiwan.ENC_CHOICES.indexOf(r.enc) >= 0 ? r.enc : null;
		const encs = wifiwan.ENC_CHOICES.concat(r.enc && !enc0 ? [ r.enc ] : []);
		const lan = set.lans().map((l) => set.subnet(l)).filter(Boolean)[0];
		/* the network picked from the scan: { ssid, bssid, channel, mhz, band, enc } */
		let picked = r.ssid ? { ssid: r.ssid, bssid: r.bssid } : null;
		let nets = null, lastRadio = null;

		/* a radar (DFS) channel on 5 GHz, which this radio cannot use for its
		   own WiFi (Channel AI's phy readout; unknown counts as cannot) */
		const dfsOf = (v) => {
			const p = picked?.ssid == v.ssid ? picked : null;
			const ai = chanai.radio(ctx.ai, v.radio);

			if (!p?.channel || bandOf(v.radio) != '5g' || chanai.dfsOk(ai) || !chanai.isDfs(ai, p.channel, p.mhz)) return null;

			const dfs = (ctx.freqs?.[v.radio] || []).filter((c) => c.channel && chanai.isDfs(ai, c.channel, c.mhz)).map((c) => c.channel).sort((a, b) => a - b);

			return { channel: p.channel, span: chanai.span(dfs) };
		};

		f.text('', set.info(rep ? _('This router extends this WiFi network (repeater): devices on its LAN ports and WiFi get their addresses from the main router.') :
			_('This router joins another WiFi network and uses it for the Internet, like a cable to a modem. It keeps its own network, addresses and firewall behind it.')), { show: (v) => v.mode != 'repeater' });
		if (canRep) {
			f.radios('mode', _('Mode'), 'routed', [ [ 'routed', _('Routed: its own network behind the one it joins') ], [ 'repeater', _('Extend the network it joins (repeater)') ] ], {
				help: _('A repeater puts the devices on this router\'s LAN ports and WiFi on the main router\'s network, with the main router\'s addresses.') });
			f.text('', set.info(_('First this router joins the network as a routed connection, to learn the main router\'s addresses. Once it is connected, this page asks you to finish the switch to a repeater and tells you where to find this router afterwards.')),
				{ show: (v) => v.mode == 'repeater' });
		}
		else if (u && !rep && ctx.extend && repeater.available())
			f.text(_('Mode'), E('span', {}, [ _('Routed'), ' ', E('button', { 'type': 'button', 'class': 'btn', 'click': () => ctx.extend() }, [ _('Extend this network instead…') ]) ]));

		f.radios('radio', _('Band'), r.radio || (radios.find((x) => x.band == '2g') || radios[0])?.name || '',
			radios.map((x) => [ x.name, x.disabled ? _('%s (radio off: turned on with this)').format(bandName(x.name)) : bandName(x.name) ]), {
				help: _('The radio that joins the network. This router\'s own WiFi on that band then uses the same channel as the network it joins.'),
				validate: (v) => v ? null : _('Pick a band.') });

		/* nearby networks: a click fills in the name and the security */
		const list = E('div', {});
		const msg = E('div', { 'class': 'u-fhelp', 'role': 'status' });
		const btn = E('button', { 'type': 'button', 'class': 'btn' }, [ data.icon('scan'), ' ', _('Scan') ]);
		const draw = () => {
			if (!nets) return dom.content(list, '');
			if (!nets.length) return dom.content(list, E('div', { 'class': 'u-muted' }, [ _('No networks found on this band. Move closer, try the other band, or type the name below if the network is hidden.') ]));

			dom.content(list, set.table([
				[ _('Name'), (n) => E('strong', {}, [ n.ssid ]) ],
				[ _('Signal'), (n) => {
					const l = data.signalLevel(n.signal);

					return n.signal == null ? null : E('span', { 'class': l?.tone == 'bad' ? 'u-bad' : null }, [ `${n.signal} dBm${l ? ` · ${l.word}` : ''}` ]);
				} ],
				[ _('Channel'), (n) => n.channel ? String(n.channel) : null ],
				[ _('Security'), (n) => n.enc ? set.SEC_NAME[n.enc] || n.enc : _('Not supported') ]
			], nets, (n) => pick(n)));
		};
		const pick = (n) => {
			picked = n;
			ssid.set(n.ssid);
			if (n.enc) {
				if (!Array.prototype.some.call(enc.ctl.options, (o) => o.value == n.enc))
					enc.ctl.appendChild(E('option', { 'value': n.enc }, [ set.SEC_NAME[n.enc] || n.enc ]));
				enc.ctl.value = n.enc;
			}
			f.changed();
			key.ctl.querySelector('input')?.focus();
		};

		btn.addEventListener('click', () => {
			const radio = f.values().radio;

			if (!radio) return say(msg, _('Pick a band first.'), true);

			btn.disabled = true;
			say(msg, E('span', { 'class': 'spinning' }, [ _('Scanning… this takes a few seconds.') ]));
			wifiwan.scan(radio).then((l) => {
				nets = l;
				say(msg, '');
			}, (e) => {
				console.warn('cortex.wifiwan scan', e);
				nets = null;
				say(msg, _('The scan did not work. Try again in a moment, or type the network name below.'), true);
			}).finally(() => { btn.disabled = false; draw(); });
		});

		f.add({ ctl: E('div', {}, [ btn, msg, list ]),
			help: _('Devices on this band may pause for a moment while it scans.') }, _('Networks Nearby'));

		const ssid = f.input('ssid', _('WiFi Name'), r.ssid, { placeholder: _('Pick one above, or type a hidden network\'s name'), trim: false,
			validate: (v) => set.vSSID(v) });
		const enc = f.select('enc', _('Security'), r.enc, encs.map((e) => [ e, set.SEC_NAME[e] || e ]), {
			validate: (v, all) => picked?.ssid == all.ssid && picked.enc === null ?
				_('This network needs WPA Enterprise (a username) or WEP, which this page does not set up. Use the advanced WiFi settings (LuCI).') : null });
		const key = f.input('key', _('Password'), r.key, { password: true, trim: false, show: (v) => !set.isOpen(v.enc),
			validate: (v, all) => set.vPSK(v, all.enc) });

		f.check('lock', _('Access Point'), !!r.bssid, _('Join only this access point'), {
			show: (v) => !!(picked?.ssid == v.ssid && picked.bssid),
			help: _('For a network with several access points: stay on the one picked above instead of moving to the strongest. Leave it off unless that one works better.') });
		if (!rep)
			f.check('v6', 'IPv6', r.v6, _('Get IPv6 from this network too'));

		/* the notes that depend on the band and the network picked */
		const dfsText = E('span', {});

		f.text('', warn(dfsText), { show: (v) => {
			const d = dfsOf(v);

			if (!d) return false;
			dom.content(dfsText, d.span ?
				_('%s uses channel %d, a radar (DFS) channel. This router\'s %s radio cannot use radar channels, so its own %s WiFi cannot start while it is connected there; the Internet connection itself works. Use the 2.4 GHz band for the connection, or set the main router to a channel outside %s.').format(v.ssid, d.channel, bandName(v.radio), bandName(v.radio), d.span) :
				_('%s uses channel %d, a radar (DFS) channel. This router\'s %s radio cannot use radar channels, so its own %s WiFi cannot start while it is connected there; the Internet connection itself works. Use the 2.4 GHz band for the connection, or set the main router to another channel.').format(v.ssid, d.channel, bandName(v.radio), bandName(v.radio)));
			return true;
		} });
		f.text('', set.info(_('While this router is not connected to that network (wrong password, main router off or out of range), its own WiFi on the same band is off. The LAN ports and the other band keep working.')));
		f.text('', set.info(_('Limits: devices here and on the main router are on separate networks, so casting, printers and device discovery do not work across them. Traffic passes two routers (double NAT): a port forward needs one on the main router too.')),
			{ show: (v) => !rep && v.mode != 'repeater' });
		if (lan)
			f.text('', set.info(_('This router\'s own network is %s. If the main router uses the same addresses, this page offers to move this router\'s network once it is connected.').format(lan)),
				{ show: () => !rep });

		/* a new band: the old scan is for the other radio */
		f.node.addEventListener('cortex-form-change', () => {
			const radio = f.values().radio;

			if (lastRadio != null && radio != lastRadio) {
				nets = null;
				draw();
				say(msg, '');
			}
			lastRadio = radio;
		});

		return {
			form: f,
			save: (v) => {
				wifiwan.save(u, { radio: v.radio, ssid: v.ssid, enc: v.enc, key: v.key, v6: rep ? r.v6 : v.v6,
					bssid: v.lock ? (picked?.ssid == v.ssid && picked.bssid || r.bssid) : '' });
				/* the repeater's extra AP keeps the main network's name and password */
				if (rep && repeater.hasAp()) repeater.syncAp(uci.get('wireless', u.sid), u.lan);
				if (!u) repeater.want(v.mode == 'repeater' ? v.ssid : null);
			}
		};
	},

	/* a note that the WiFi editor needs radios (none on this router) */
	noRadios: () => set.info(_('This router has no WiFi radio, so it cannot join a WiFi network.')),

	/*
	 * The notice for WAN subnets that overlap a local network
	 * (wifiwan.clashes(ifaces)), each with the action that moves the
	 * local network to a free subnet. -> nodes ('' when none)
	 */
	clashBoxes(ifaces) {
		const all = wifiwan.clashes(ifaces);
		/* every WAN subnet: the new LAN subnet must avoid them all */
		const wanNets = (ifaces || []).filter((i) => set.wans().some((w) => w['.name'] == i.interface))
			.flatMap((i) => (i['ipv4-address'] || []).map((a) => `${a.address}/${a.mask}`));

		return all.map((c) => {
			const t = wifiwan.moveTarget(c.lan, wanNets);
			const lanName = data.netLabel(c.lan);

			return warn([
				_('%s got addresses in %s, the same addresses as this router\'s network %s (%s), so traffic cannot go through it. Move one of the two networks: this router\'s, or the main router\'s.').format(data.netLabel(c.wan), c.wanNet, lanName, c.lanNet),
				t ? E('div', { 'class': 'u-slinks' }, [ E('button', { 'type': 'button', 'class': 'btn', 'click': () => this.move(c.lan, t) },
					[ _('Move %s to %s').format(lanName, t.cidr) ]) ]) : ''
			]);
		});
	},

	/* confirm, stage and apply the move of local network lan to t */
	move(lan, t) {
		const was = set.cidr(uci.get('network', lan));
		const go = E('button', { 'class': 'btn cbi-button-positive important' }, [ _('Move') ]);
		const msg = E('p', { 'class': 'u-muted', 'role': 'status' });

		set.pending().then((n) => {
			if (n) dom.content(msg, _('%d other unsaved change(s) are applied together with this one.').format(n));
		});

		go.addEventListener('click', async () => {
			go.disabled = true;
			try {
				wifiwan.stageMove(lan, t);
				await uci.save();
				await set.applyUnchecked();
			}
			catch (e) {
				console.warn('cortex.wifiwan move', e);
				go.disabled = false;
				dom.content(msg, e?.message || _('The router did not answer. Reload this page to try again.'));
				msg.className = 'u-bad';
				return;
			}

			ui.showModal(_('Moving the network'), [
				E('p', {}, [ _('This router is moving to %s. This page follows it as soon as it answers there; sign in again with your administrator password.').format(t.address) ]),
				E('p', { 'class': 'spinning' }, [ _('Waiting for http://%s/ …').format(t.address) ]),
				E('p', { 'class': 'u-muted' }, [ _('If nothing happens within two minutes, unplug and replug this computer\'s cable (or rejoin WiFi), then open http://%s/ yourself.').format(t.address) ])
			]);
			ui.awaitReconnect(t.address);
		});

		ui.showModal(_('Move %s').format(data.netLabel(lan)), [
			E('p', {}, [ _('This router\'s address changes from %s to %s, and its network to %s. Devices get new addresses when they reconnect (replug the cable, or rejoin WiFi). Fixed addresses and port forwards in the old range move along.').format(was || '-', t.address, t.cidr) ]),
			E('p', {}, [ _('This change is applied at once, without the automatic rollback, because the browser cannot confirm it from the old address.') ]),
			msg,
			E('div', { 'class': 'right' }, [ E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]), ' ', go ])
		]);
	}
});
