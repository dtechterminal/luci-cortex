'use strict';
'require baseclass';
'require cortex.dom as dom';
'require uci';
'require cortex.modal as ui';
'require rpc';
'require cortex.data as data';
'require cortex.net as net';
'require cortex.e as E';

/*
 * Building blocks for the Cortex settings pages (WiFi, Networks, Internet,
 * Security, System): bordered boxes, list tables, a two-column form with
 * validation and dependent rows, and the editor page with its action bar.
 * Editors only stage UCI changes; applying goes through LuCI's own
 * ui.changes.apply() (Save & Apply with rollback). Licensed to the public
 * under the Apache License 2.0.
 */

const callFreqs = rpc.declare({ object: 'iwinfo', method: 'freqlist', params: [ 'device' ], expect: { 'results': [] } });
const callPowers = rpc.declare({ object: 'iwinfo', method: 'txpowerlist', params: [ 'device' ], expect: { 'results': [] } });
/* the interface dump, the radios and the built-in ports come from data.js
 * (data.ifaces(), radios(), ports()): one request per page load */
const callChanges = rpc.declare({ object: 'uci', method: 'changes', expect: { 'changes': {} } });
/* the setup wizard and Settings > System share these */
const callTimezones = rpc.declare({ object: 'luci', method: 'getTimezones', expect: { '': {} } });
const callSetPassword = rpc.declare({ object: 'luci', method: 'setPassword', params: [ 'username', 'password' ], expect: { result: false } });
const callReboot = rpc.declare({ object: 'system', method: 'reboot', expect: { result: 0 } });

/* the address helpers are data.js's */
const IP4 = data.IP4;
const ip2n = data.ip2n;
const n2ip = data.n2ip;
const v6expand = data.v6expand;

let nextHelpId = 0;

/*
 * Network protocols, one list each. Upstream connections (WAN_PROTO; a
 * static interface can be either), VPNs and tunnels are not local
 * networks. Unencrypted tunnels count as tunnels, not VPNs, for now.
 */
const WAN_PROTO = /^(dhcp|dhcpv6|pppoe|pppoa|3g|qmi|ncm|mbim|wwan|modemmanager|static)$/;
const VPN_PROTO = /^(wireguard|amneziawg|openvpn|l2tp|pptp|vpnc|openconnect|strongswan|ikev2|ipsec)$/;
const TUNNEL_PROTO = /^(6in4|6to4|6rd|dslite|map|gre|vxlan)$/;
const isLocalProto = (p) => p == 'static' || !(p == data.PASSTHROUGH_PROTO || WAN_PROTO.test(p || '') || VPN_PROTO.test(p || '') || TUNNEL_PROTO.test(p || ''));

/* the connection types the Internet editors manage, and their short names */
const EDITABLE_PROTO = [ 'dhcp', 'static', 'pppoe' ];
const PROTO_LABEL = { dhcp: 'DHCP', static: _('Static IP'), pppoe: 'PPPoE', dhcpv6: 'DHCPv6', [data.PASSTHROUGH_PROTO]: _('PPPoE passthrough') };

/* the option on a section a mode switch adds (the WiFi repeater's relay
 * interface, Bridge mode's bridge device) that lists the values it replaced,
 * so undoing it puts them back (cortex/repeater.js, cortex/bridge.js) */
const SAVED_OPT = 'cortex_saved';

/* the firewall zone of the Internet side; fw4 zone names are at most 11 characters */
const WAN_ZONE = 'wan';
const ZONE_NAME_MAX = 11;

const isWanZone = (z) => (typeof z == 'string' ? z : z?.name) == WAN_ZONE;
const zonesOf = (n) => uci.sections('firewall', 'zone').filter((z) => L.toArray(z.network).indexOf(n) >= 0);
/* the dhcp sections of network n: those with `option interface n`, and
   one named after n that has no interface option (networks.js removes
   that with the network, so every lookup sees the same sections) */
const dhcpsOf = (n) => uci.sections('dhcp', 'dhcp').filter((d) => (d.interface || d['.name']) == n);
const vIfName = (v) => /^[a-zA-Z0-9_]{1,15}$/.test(v || '') ? null : _('Use 1-15 letters, digits or underscores.');

/* dnsmasq's DHCP pool defaults (OpenWrt), what an empty option means */
/* DHCP options the pages edit: number -> dnsmasq's name */
const DHCP_OPT = { 3: 'router', 6: 'dns-server', 43: 'vendor-encap', 44: 'netbios-ns', 66: 'tftp-server', 67: 'bootfile-name' };
/* an entry of option n ("3,192.0.2.1", "option:router,..."; "3" alone: send none) */
const isDhcpOpt = (n, e) => new RegExp(`^(${n}|option:${DHCP_OPT[n]})(,|$)`).test(e);

const DHCP_DEFAULTS = { start: 100, limit: 150, leasetime: '12h' };

const VLAN_MIN = 1, VLAN_MAX = 4094;
/* WAN MTU: the TR-069 data model's bounds (g2425g-cwmp) */
const MTU_MIN = 576, MTU_MAX = 9000;
/* router admin password */
const ADMIN_PW_MIN = 8;

/* Wi-Fi security: the personal (passphrase) modes, the open ones, and an
 * "encryption" value without its +cipher suffix */
const PERSONAL_SEC = [ 'psk2', 'sae-mixed', 'sae' ];
const OPEN_ENC = [ 'none', 'owe' ];
const enc = (s) => String(s?.encryption || 'none').split('+')[0];
/* bytes of a string in UTF-8 (SSIDs and passphrases count bytes) */
const utf8len = (s) => new TextEncoder().encode(String(s ?? '')).length;
/* 64 hex digits are a raw PSK in these modes (hostapd wpa_psk) */
const RAW_PSK = [ 'psk', 'psk2', 'psk-mixed', 'sae-mixed' ];

/* the short name of each wireless "encryption" value, for every page that
 * shows one (Overview, WiFi, setup summary) */
const SEC_NAME = { psk: 'WPA', psk2: 'WPA2', 'psk-mixed': 'WPA/WPA2', sae: 'WPA3', 'sae-mixed': 'WPA2/WPA3', owe: _('Enhanced Open'), none: _('Open'),
	wpa: 'WPA Enterprise', wpa2: 'WPA2 Enterprise', wpa3: 'WPA3 Enterprise', 'wpa3-mixed': 'WPA2/WPA3 Enterprise' };

/* the GPON identity override (/etc/config/g2425g-gpon, section identity):
 * form key -> UCI option; upper-cased on save: the serial and the OUI */
const GPON_ID_CONF = 'g2425g-gpon';
const GPON_ID_OPT = { serial: 'serial', ploam: 'ploam_password', hwver: 'hw_version', oui: 'oui', loid: 'loid', loidpw: 'loid_password' };
const GPON_ID_UPPER = [ 'serial', 'oui' ];

/* JioFiber: IPoE on VLAN vlan. Jio knows the line by the replaced box (a
 * Sercomm ONT such as the JCOW414), all from the MAC on its label: GPON
 * serial vendor + the MAC's last 8 hex digits, OUI its first 6, hardware
 * version hwver; DHCPv4 from that MAC, Option 60 the MAC, Option 61 "01" +
 * the MAC, hostname hostname; DHCPv6 starts after DHCPv4. Values from the README's JioFiber section
 * (g2425g-openwrt #90, tested on a JioFiber line); jioFiber() applies them. */
const JIO = { vlan: '1015', vendor: 'SCOM', hwver: '0001', hostname: '*', clientid: '01' };

function quiet(p, fb) {
	return Promise.resolve(p).catch(() => fb);
}

const Form = baseclass.extend({
	__init__(onchange) {
		this.rows = [];
		this.onchange = onchange;
		this.node = E('div', { 'class': 'u-form' });
	},

	/* help behind the "i" of every row's label */
	tips: false,

	/* f: { key, label, help, helpPopover, icon, show(values), validate(v, values), get(), set(v), ctl }
	   icon: a sprite icon name, drawn in a tile in front of the row */
	add(f, label) {
		const err = E('div', { 'class': 'u-ferr' });
		const hint = f.help && E('div', { 'class': 'u-fhelp' }, Array.isArray(f.help) ? f.help : [ f.help ]);
		const heading = E('div', { 'class': 'u-flabel' }, [ label || '' ]);
		const popover = hint && (f.helpPopover ?? this.tips) && typeof label == 'string' && label && 'showPopover' in HTMLElement.prototype;
		if (popover) {
			const id = `u-field-help-${++nextHelpId}`;
			hint.id = id;
			hint.setAttribute('popover', 'auto');
			heading.appendChild(E('button', {
				'type': 'button', 'class': 'u-help-trigger', 'popovertarget': id,
				'aria-label': _('Help for %s').format(label)
			}, [ data.icon('info') ]));
			heading.appendChild(hint);
		}
		const ctl = E('div', { 'class': 'u-fctl' }, [ f.ctl, !popover && hint ? hint : '', err ]);

		f.err = err;
		f.row = f.icon ?
			E('div', { 'class': `u-frow u-frow-ic${f.cls ? ` ${f.cls}` : ''}` }, [
				E('span', { 'class': 'u-frow-icon' }, [ data.icon(f.icon) ]), E('div', { 'class': 'u-frow-main' }, [ heading, ctl ]) ]) :
			E('div', { 'class': `u-frow${f.cls ? ` ${f.cls}` : ''}` }, [ heading, ctl ]);
		/* unsaved: the value is a suggestion, so the form has a change to save */
		f.init = f.unsaved ? null : JSON.stringify(f.get ? f.get() : null);
		this.rows.push(f);
		this.node.appendChild(f.row);

		return f;
	},

	changed() {
		this.refresh();
		this.onchange?.(this);
		this.node.dispatchEvent(new Event('cortex-form-change'));
	},

	input(key, label, val, o) {
		o = o || {};

		const i = E('input', { 'type': o.password ? 'password' : (o.type || 'text'), 'class': 'cbi-input-text', 'value': val ?? '',
			'aria-label': typeof label == 'string' && label ? label : null, 'placeholder': o.placeholder || '',
			'autocomplete': o.password ? 'new-password' : 'off', 'input': () => this.changed() });
		const ctl = o.password ? E('div', { 'class': 'u-pw' }, [ i, E('button', {
			'type': 'button', 'class': 'u-pw-reveal', 'aria-label': _('Show password'), 'aria-pressed': 'false',
			'click': (ev) => {
				const show = i.type === 'password';
				i.type = show ? 'text' : 'password';
				ev.currentTarget.setAttribute('aria-pressed', String(show));
				dom.content(ev.currentTarget, data.icon(show ? 'eye-off' : 'eye'));
			}
		}, [ data.icon('eye') ]) ]) : i;

		return this.add(Object.assign({ key, ctl, get: () => o.trim === false ? i.value : i.value.trim(), set: (v) => { i.value = v ?? ''; } }, o), label);
	},

	select(key, label, val, choices, o) {
		const s = E('select', { 'class': 'cbi-input-select', 'aria-label': typeof label == 'string' && label ? label : null,
			'change': () => this.changed() },
			choices.map(([ v, t ]) => E('option', { 'value': v, 'selected': String(v) == String(val ?? '') ? '' : null }, [ t ])));

		return this.add(Object.assign({ key, ctl: s, get: () => s.value }, o), label);
	},

	/* o.toggle: a switch at the end of the line instead of a checkbox in front */
	check(key, label, val, text, o) {
		const c = E('input', { 'type': 'checkbox', 'checked': val ? '' : null, 'change': () => this.changed() });
		const ctl = o?.toggle ?
			E('label', { 'class': 'u-fcheck u-ftoggle' }, [ E('span', {}, [ text || '' ]), (c.className = 'u-toggle', c.setAttribute('role', 'switch'), c) ]) :
			E('label', { 'class': 'u-fcheck' }, [ c, text ? E('span', {}, [ text ]) : '' ]);

		return this.add(Object.assign({ key, ctl, get: () => c.checked }, o), label);
	},

	/* checkboxes for several values: choices [[v, text]], val: [v...] */
	multi(key, label, val, choices, o) {
		const boxes = choices.map(([ v, t ]) => [ v, E('input', { 'type': 'checkbox', 'checked': (val || []).indexOf(v) >= 0 ? '' : null, 'change': () => this.changed() }), t ]);

		return this.add(Object.assign({ key, ctl: E('div', { 'class': 'u-fradios', 'role': 'group', 'aria-label': label }, boxes.map(([ , c, t ]) => E('label', { 'class': 'u-fcheck' }, [ c, E('span', {}, [ t ]) ]))),
			get: () => boxes.filter((b) => b[1].checked).map((b) => b[0]) }, o), label);
	},

	/* an ordered pick list (codec preference): choices [[v, text, note]];
	 * the ticked ones in val come first, in val's order, then the rest in
	 * choices order. Up/down move a row; the value is the ticked rows in
	 * the order shown. note: a short muted remark after the text. */
	order(key, label, val, choices, o) {
		const picked = (val || []).filter((v) => choices.some((c) => c[0] == v));
		const rest = choices.map((c) => c[0]).filter((v) => picked.indexOf(v) < 0);
		const byV = {};
		const list = E('ol', { 'class': 'u-forder', 'aria-label': label });
		const move = (li, dir) => {
			const to = dir < 0 ? li.previousElementSibling : li.nextElementSibling;

			if (!to) return;
			list.insertBefore(li, dir < 0 ? to : to.nextElementSibling);
			sync();
			li.querySelector(dir < 0 ? '.u-forder-up' : '.u-forder-dn')?.focus();
			this.changed();
		};
		/* no "up" on the first row, no "down" on the last */
		const sync = () => Array.prototype.forEach.call(list.children, (li, i, all) => {
			li.querySelector('.u-forder-up').hidden = i == 0;
			li.querySelector('.u-forder-dn').hidden = i == all.length - 1;
		});

		choices.forEach(([ v, t, note ]) => {
			const box = E('input', { 'type': 'checkbox', 'checked': picked.indexOf(v) >= 0 ? '' : null, 'change': () => this.changed() });
			const li = E('li', { 'data-v': v }, [
				E('label', { 'class': 'u-fcheck' }, [ box, E('span', {}, [ t ]), note ? E('span', { 'class': 'u-forder-note' }, [ note ]) : '' ]),
				E('span', { 'class': 'u-forder-btns' }, [
					E('button', { 'type': 'button', 'class': 'u-forder-up', 'aria-label': _('Move %s up').format(t), 'data-tip': _('Move up'),
						'click': (ev) => move(ev.currentTarget.closest('li'), -1) }, [ data.icon('chevron-up') ]),
					E('button', { 'type': 'button', 'class': 'u-forder-dn', 'aria-label': _('Move %s down').format(t), 'data-tip': _('Move down'),
						'click': (ev) => move(ev.currentTarget.closest('li'), 1) }, [ data.icon('chevron-down') ])
				])
			]);

			byV[v] = li;
		});
		picked.concat(rest).forEach((v) => list.appendChild(byV[v]));
		sync();

		return this.add(Object.assign({ key, ctl: list,
			get: () => Array.prototype.filter.call(list.children, (li) => li.querySelector('input').checked).map((li) => li.getAttribute('data-v')) }, o), label);
	},

	/* choices: [[v, text, disabled]] */
	radios(key, label, val, choices, o) {
		const name = `r${Math.random().toString(36).slice(2, 8)}`;
		const rs = choices.map(([ v, t, dis ]) => [ v, E('input', { 'type': 'radio', 'name': name, 'value': v, 'checked': String(v) == String(val) ? '' : null,
			'disabled': dis ? '' : null, 'change': () => this.changed() }), t ]);

		return this.add(Object.assign({ key, ctl: E('div', { 'class': 'u-fradios', 'role': 'radiogroup', 'aria-label': label }, rs.map(([ , r, t ]) => E('label', { 'class': `u-fcheck${r.disabled ? ' u-fdis' : ''}` }, [ r, E('span', {}, [ t ]) ]))),
			get: () => (rs.filter((r) => r[1].checked)[0] || [ '' ])[0] }, o), label);
	},

	/* choice cards: choices [[v, title, description, icon, disabled]]; one
	   radio group, so arrow keys and screen readers work as for radios */
	cards(key, label, val, choices, o) {
		const name = `c${Math.random().toString(36).slice(2, 8)}`;
		const rs = choices.map(([ v, title, desc, icon, dis ]) => {
			const r = E('input', { 'type': 'radio', 'name': name, 'value': v, 'checked': String(v) == String(val) ? '' : null,
				'disabled': dis ? '' : null, 'change': () => this.changed() });

			return [ v, r, E('label', { 'class': `u-card${dis ? ' u-fdis' : ''}` }, [ r,
				icon ? E('span', { 'class': 'u-card-ic' }, [ data.icon(icon) ]) : '',
				E('span', { 'class': 'u-card-txt' }, [ E('strong', {}, [ title ]), desc ? E('span', {}, [ desc ]) : '' ]),
				E('span', { 'class': 'u-card-tick' }, [ data.icon('check') ]) ]) ];
		});

		return this.add(Object.assign({ key, ctl: E('div', { 'class': 'u-cards', 'role': 'radiogroup', 'aria-label': typeof label == 'string' ? label : null }, rs.map((r) => r[2])),
			get: () => (rs.filter((r) => r[1].checked)[0] || [ '' ])[0] }, o), label);
	},

	/* segmented chips (channel width) */
	chips(key, label, val, choices, o) {
		let cur = String(val);
		const take = (index) => {
			cur = String(choices[index][0]);
			buttons.forEach((button, i) => {
				button.setAttribute('aria-checked', String(i === index));
				button.tabIndex = i === index ? 0 : -1;
			});
			buttons[index].focus();
			this.changed();
		};
		const active = choices.findIndex(([ v ]) => String(v) === cur);
		const buttons = choices.map(([ , text ], index) => E('button', { 'type': 'button', 'role': 'radio',
			'aria-checked': String(index === active), 'tabindex': index === Math.max(active, 0) ? 0 : -1,
			'click': () => take(index), 'keydown': (ev) => {
				const move = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[ev.key];
				if (move) {
					ev.preventDefault();
					take((index + move + choices.length) % choices.length);
				}
			}
		}, [ text ]));
		const box = E('div', { 'class': 'u-chips', 'role': 'radiogroup', 'aria-label': label }, buttons);

		return this.add(Object.assign({ key, ctl: box, get: () => cur }, o), label);
	},

	/* static content row */
	text(label, node, o) {
		return this.add(Object.assign({ ctl: E('div', { 'class': 'u-fstatic' }, [ node ]) }, o), label);
	},

	head(title, o) {
		const h = E('div', { 'class': 'u-fhead' }, [ title ]);

		this.node.appendChild(h);
		this.rows.push(Object.assign({ row: h }, o));

		return h;
	},

	/* "Advanced" switch: rows added after it with { adv: true } follow it */
	fold(title) {
		this.advOpen = false;

		this.foldButton = E('button', { 'type': 'button', 'class': 'u-fold', 'aria-expanded': 'false', 'click': () => {
			this.advOpen = !this.advOpen;
			this.refresh();
		} }, [ title || _('Advanced'), data.icon('chevron-down') ]);

		this.node.appendChild(E('div', { 'class': 'u-frow u-frow-fold' }, [ E('div', { 'class': 'u-flabel' }), this.foldButton ]));
	},

	values() {
		const v = {};

		this.rows.forEach((f) => { if (f.key && f.get) v[f.key] = f.get(); });

		return v;
	},

	refresh() {
		const v = this.values();
		this.foldButton?.setAttribute('aria-expanded', String(this.advOpen));

		this.rows.forEach((f) => {
			const on = (!f.show || f.show(v)) && (!f.adv || this.advOpen);

			f.row.hidden = !on;
			f.off = !(!f.show || f.show(v));
		});
	},

	dirty() {
		return this.rows.some((f) => f.key && f.get && JSON.stringify(f.get()) != f.init);
	},

	markClean(values) {
		this.rows.forEach((f) => {
			if (f.key && f.get)
				f.init = JSON.stringify(values[f.key]);
		});
	},

	/* Marks invalid rows; returns true when all visible rows are valid. */
	validate() {
		const v = this.values();
		let ok = true;

		this.rows.forEach((f) => {
			const msg = (!f.off && f.validate) ? f.validate(v[f.key], v) : null;

			if (!f.err)
				return;

			dom.content(f.err, msg || '');
			f.row.classList.toggle('u-invalid', !!msg);

			if (msg && ok && f.adv && !this.advOpen) {
				this.advOpen = true;
				this.refresh();
			}

			ok = ok && !msg;
		});

		if (!ok)
			this.node.querySelector('.u-invalid')?.scrollIntoView({ block: 'center', behavior: 'smooth' });

		return ok;
	}
});

return baseclass.extend({
	Form: Form,
	IP4: IP4,
	isIp6: data.isIp6,
	isIp: data.isIp,
	HOST: data.HOSTNAME,
	ip2n: ip2n,
	v6expand: v6expand,
	n2ip: n2ip,
	splitList: data.splitList,
	isMainTable: data.isMainTable,
	quiet: quiet,
	SEC_NAME: SEC_NAME,

	WAN_PROTO, VPN_PROTO, TUNNEL_PROTO, isLocalProto, EDITABLE_PROTO, PROTO_LABEL,
	WAN_ZONE, ZONE_NAME_MAX, SAVED_OPT, DHCP_DEFAULTS, VLAN_MIN, VLAN_MAX, MTU_MIN, MTU_MAX, ADMIN_PW_MIN,
	PERSONAL_SEC, OPEN_ENC, enc, utf8len,
	personal: (e) => PERSONAL_SEC.indexOf(e) >= 0,
	isOpen: (e) => OPEN_ENC.indexOf(e) >= 0,

	/* WiFi name: 1-32 bytes */
	vSSID: (v) => v && utf8len(v) <= 32 ? null : _('Enter a WiFi name of 1–32 bytes.'),
	/* passphrase: 8-63 bytes, or 64 hex digits where that is a raw PSK */
	vPSK: (v, e) => (RAW_PSK.indexOf(e) >= 0 && /^[a-fA-F0-9]{64}$/.test(v || '')) || (utf8len(v) >= 8 && utf8len(v) <= 63) ? null :
		_('Enter a password of 8–63 bytes.'),
	vVlan: (v) => /^[0-9]+$/.test(String(v ?? '')) && +v >= VLAN_MIN && +v <= VLAN_MAX ? null : _('Enter a VLAN ID from %d to %d.').format(VLAN_MIN, VLAN_MAX),
	vMtu: (v) => !v || (/^[0-9]+$/.test(v) && +v >= MTU_MIN && +v <= MTU_MAX) ? null : _('Enter %d-%d.').format(MTU_MIN, MTU_MAX),
	vAdminPw: (v) => String(v ?? '').length >= ADMIN_PW_MIN ? null : _('Use at least %d characters.').format(ADMIN_PW_MIN),
	vHost: (v, opt) => (opt && !v) || data.HOSTNAME.test(v || '') ? null : _('Letters, digits and hyphens (not at the start or end), up to 63 characters.'),

	/* set.css and app.css: resolves once both have loaded (or failed) */
	useStyles() {
		return Promise.all([ data.loadCss('set'), data.useStyles() ]);
	},

	/* luci getTimezones, the admin password and reboot; the country list is
	 * cortex/country.js's */
	timezones: () => quiet(callTimezones(), {}),
	/* the header's mark of a router without a password goes with it: other
	   pages may follow without a page load (menu-cortex.js) */
	setPassword: (user, pw) => callSetPassword(user, pw).then((ok) => {
		if (ok && pw && user == 'root')
			document.querySelectorAll('#u-nopw, .u-setpw').forEach((e) => e.remove());

		return ok;
	}),
	reboot: () => callReboot(),

	/* data.loadOpt(): optional UCI configs, loaded together */
	loadOpt: (names) => data.loadOpt(names),

	ifaces: () => data.ifaces(),
	leases: () => data.leases(),
	radios: () => data.radios(),
	freqs: (dev) => quiet(callFreqs(dev), []),
	powers: (dev) => quiet(callPowers(dev), []),
	ports: () => data.ports(),

	/* netmask "255.255.255.0" <-> prefix 24 */
	mask2bits(m) {
		const n = ip2n(m);

		return (n == null) ? (/^\d+$/.test(m) ? +m : null) : n.toString(2).replace(/0+$/, '').length;
	},

	bits2mask: (b) => n2ip(b ? (0xffffffff << (32 - b)) >>> 0 : 0),

	/* "a.b.c.d/nn" from an interface's ipaddr/netmask (either style) */
	cidr(s) {
		const ip = L.toArray(s?.ipaddr)[0];

		if (!ip) return null;
		if (ip.indexOf('/') > 0) return ip;

		return `${ip}/${this.mask2bits(s.netmask || '255.255.255.0') ?? 24}`;
	},

	vCidr(v) {
		const m = /^([\d.]+)\/(\d+)$/.exec(v || '');

		return (m && IP4.test(m[1]) && +m[2] >= 8 && +m[2] <= 30) ? null : _('Enter an address with prefix length, e.g. 192.168.10.1/24.');
	},

	vIp: (v, req) => (!v && !req) || IP4.test(v) ? null : _('Enter a valid IPv4 address.'),
	vPort: (v, req) => (!v && !req) || /^\d{1,5}(-\d{1,5})?$/.test(v) && v.split('-').every((p) => +p >= 1 && +p <= 65535) ? null : _('Enter a port or range (1-65535).'),
	vName: vIfName,
	/* a new network's name: vName() and not taken yet */
	vNewNet: (v) => vIfName(v) || (uci.get('network', v) ? _('This name is already in use.') : null),
	/* a network interface name (Linux IFNAMSIZ: 15) */
	vIfName: vIfName,

	/* Bordered box with an optional heading, collapse chevron and link row. */
	box(title, icon, body, links, id) {
		const shut = id && !!data.store(`cortex.box.${id}`);
		const node = E('section', { 'class': `u-sbox${shut ? ' shut' : ''}` });
		const content = E('div', { 'class': 'u-sbox-inner', 'inert': shut ? '' : null }, [].concat(body, [ this.links(links) ]));

		if (title)
			node.appendChild(E('div', { 'class': 'u-sbox-h' }, [
				icon ? data.icon(icon) : '', E('span', {}, [ title ]),
				id ? E('button', { 'type': 'button', 'class': 'u-sbox-fold', 'aria-label': shut ? _('Expand') : _('Collapse'),
					'aria-expanded': String(!shut), 'click': (ev) => {
					const s = node.classList.toggle('shut');
					content.inert = s;
					ev.currentTarget.setAttribute('aria-expanded', String(!s));
					ev.currentTarget.setAttribute('aria-label', s ? _('Expand') : _('Collapse'));
					data.store(`cortex.box.${id}`, s);
				} }, [ data.icon('chevron-up') ]) : ''
			]));

		node.appendChild(E('div', { 'class': 'u-sbox-b' }, [ content ]));

		return node;
	},

	/* "Create New | Manage" */
	links(items) {
		items = (items || []).filter(Boolean);

		return items.length ? E('div', { 'class': 'u-slinks' }, items.map(([ t, fn ]) => typeof fn == 'string' ?
			E('a', { 'href': fn }, [ t ]) : E('button', { 'type': 'button', 'class': 'u-link', 'click': fn }, [ t ]))) : '';
	},

	/* cols: [[title, fn(row) -> node|string, cls]], onclick(row) */
	table(cols, rows, onclick, empty) {
		if (!rows.length && empty)
			return E('div', { 'class': 'u-sempty' }, [ empty ]);

		return E('div', { 'class': 'u-stbl-wrap' }, E('table', { 'class': 'u-stbl' }, [
			E('thead', {}, E('tr', {}, cols.map(([ t, , c ]) => E('th', { 'class': c || null }, [ t ])))),
			E('tbody', {}, rows.map((r) => E('tr', { 'class': onclick ? 'u-click' : null, 'tabindex': onclick ? 0 : null,
				'click': onclick ? () => onclick(r) : null,
				'keydown': onclick ? (ev) => { if (ev.key == 'Enter') onclick(r); } : null
			}, cols.map(([ t, fn, c ]) => E('td', { 'class': c || null, 'data-h': typeof t == 'string' && t || null }, [ fn(r) ?? '-' ])))))
		]));
	},

	/*
	 * A page of several subjects: a column of cards on the left, one picked, and
	 * what belongs to it beside them (a row above it on a small screen).
	 * items: [ { id, label, text, icon, way } ], way: [ 'This device', '>', ... ],
	 * a small drawing of who talks to whom ('>' one way, '=' both ways).
	 */
	cards(items, cur, pick, body) {
		const way = (w) => E('span', { 'class': 'u-sc-way', 'aria-hidden': 'true' }, w.map((t) => E('span', { 'class': t == '>' ? 'one' : t == '=' ? 'two' : 'box' }, [ /[>=]/.test(t) ? '' : t ])));

		const el = E('div', { 'class': 'u-split' }, [
			E('div', { 'class': 'u-sc', 'role': 'tablist' }, items.map((c) => E('button', { 'type': 'button', 'role': 'tab', 'class': c.id == cur ? 'on' : null, 'aria-selected': String(c.id == cur), 'click': () => c.id != cur && pick(c.id) }, [
				E('strong', {}, [ c.icon ? data.icon(c.icon) : '', c.label ]), E('span', { 'class': 'u-sc-t' }, [ c.text ]), c.way ? way(c.way) : '' ]))),
			E('div', { 'class': 'u-split-b' }, body)
		]);

		/* in the row of a phone: the one picked is in sight */
		requestAnimationFrame(() => { const b = el.querySelector('.u-sc .on'), r = b?.parentNode; if (r && r.scrollWidth > r.clientWidth) r.scrollLeft = b.offsetLeft - 48; });
		return el;
	},

	/* widths of a table's columns, in parts of the grid of 1300 px (set.css .u-grid) */
	W: { xs: 'c100', s: 'c150', m: 'c200', l: 'c250', xl: 'c450' },
	/* an address that may be longer than its column */
	long: (text) => text ? E('span', { 'class': 'u-clip', 'data-tip': text.length > 28 ? text : null }, [ text ]) : null,

	chip: data.chip,
	/* the first of several values as chips, the others behind "+3". A value: a text or [ text, tooltip ] */
	few(all, most = 2) {
		const l = all.map((v) => [].concat(v));

		return E('span', { 'class': 'u-chips-ro' }, [ ...l.slice(0, most).map(([ t, tip ]) => data.chip(t, 'plain', { 'data-tip': tip ?? (t.length > 24 ? t : null) })),
			l.length > most ? data.chip(`+${l.length - most}`, 'plain', { 'data-tip': l.slice(most, most + 20).map((v) => v[0]).join(', ') }) : '' ]);
	},

	/*
	 * A setting that is made elsewhere, or that this router does not have: its
	 * label with the reason as a tip, and the control as it stands, switched off.
	 */
	row(label, ctl, tip, cls) {
		return E('div', { 'class': `u-frow${cls ? ` ${cls}` : ''}` }, [
			E('div', { 'class': 'u-flabel' }, [ label, tip ? E('button', { 'type': 'button', 'class': 'u-help-trigger', 'data-tip': tip, 'aria-label': _('Help for %s').format(label) }, [ data.icon('info') ]) : '' ]),
			E('div', { 'class': 'u-fctl' }, [].concat(ctl)) ]);
	},

	radio: (items, cur) => E('div', { 'class': 'u-fradios' }, items.map(([ v, t ]) =>
		E('label', { 'class': 'u-fcheck u-fdis' }, [ E('input', { 'type': 'radio', 'disabled': '', 'checked': v == cur ? '' : null }), E('span', {}, [ t ]) ]))),

	check: (on, text, tip) => E('label', { 'class': 'u-fcheck u-fdis', 'data-tip': tip || null }, [
		E('input', { 'type': 'checkbox', 'disabled': '', 'checked': on ? '' : null }), text ? E('span', {}, [ text ]) : '' ]),

	status(on, txt) {
		return E('span', { 'class': 'u-stat' }, [ E('span', { 'class': `u-dot${on ? ' ok' : ''}` }), ' ', txt || (on ? _('Enabled') : _('Disabled')) ]);
	},

	/*
	 * Editor page: back link, title, form and the action bar.
	 * o: { back, title, form, creating, setup, applyLabel, save() -> promise (stages UCI), remove() }
	 * o.untilDirty: a new form shows no action until something is entered
	 */
	editor(o) {
		const msg = E('span', { 'class': 'u-ebar-msg', 'role': 'status' });
		const fail = (e) => { dom.content(msg, e?.message || String(e)); msg.className = 'u-ebar-msg u-bad'; };
		let saving = false;
		let creating = !!o.creating;
		const isPending = () => creating || o.form.dirty();
		/* The bar stays empty while an existing form is untouched and offers
		   Cancel and Apply Changes once it differs. A new form offers its
		   primary action at once (o.untilDirty: once edited) and Save for
		   Later in the setup flows or once something was entered. */
		const syncActions = () => {
			const dirty = o.form.dirty();
			o.form.node.inert = saving;
			for (const button of [ cancel, headerBack, remove ]) {
				if (button)
					button.disabled = saving;
			}
			for (const [ b, on ] of [ [ cancel, dirty && !creating ], [ save, creating && (!!o.setup || dirty) ], [ apply, creating && !o.untilDirty || dirty ] ]) {
				const focused = document.activeElement === b;
				b.hidden = !on;
				b.disabled = saving;
				if (b.hidden && focused)
					headerBack?.focus();
			}
			bar.hidden = cancel.hidden && save.hidden && apply.hidden && !msg.firstChild;
		};
		const stage = async (operation) => {
		if (saving)
			return;

			saving = true;
			syncActions();
			try {
				await operation();
			}
			catch (e) {
				fail(e);
			}
			finally {
				saving = false;
				syncActions();
			}
		};
		const refreshChanges = async (leaving) => {
			try {
				await ui.changes.init();
				return true;
			}
		catch {
				const notice = _('Changes were staged. Reload this page to refresh Unsaved Changes before applying.');
				if (leaving)
					ui.addNotification(null, E('p', {}, [ notice ]), 'warning');
				else
					fail(new Error(notice));
				return false;
			}
		};
		const submit = (applyNow) => {
			if (saving || !isPending())
				return;
			if (!o.form.validate()) {
				fail(new Error(_('Check the highlighted fields.')));
				return;
			}

			const values = o.form.values();
			return stage(async () => {
				await net.hold(o.save(values));
				await uci.save();
				const leave = o.saved || (creating ? o.back : null);
				creating = false;
				o.form.markClean(values);
				const ready = await refreshChanges(!!leave);

				if (ready && !applyNow)
					ui.addNotification(null, E('p', {}, [ _('Saved for later. Open Unsaved Changes when you are ready to apply.') ]), 'info');
				leave?.();
				if (ready && applyNow)
					ui.changes.apply(true);
			});
		};
		const cancel = E('button', { 'type': 'button', 'class': 'btn', 'click': o.back }, [ o.flat ? _('Reset') : _('Cancel') ]);
		const headerBack = o.flat ? null : E('button', { 'type': 'button', 'class': 'u-back', 'click': o.back, 'aria-label': _('Back') }, [ data.icon('chevron-left') ]);
		const save = E('button', { 'type': 'button', 'class': 'btn', 'click': () => submit(false) }, [ _('Save for Later') ]);
		const apply = E('button', { 'type': 'button', 'class': 'btn cbi-button-positive important', 'click': () => submit(true) },
			[ o.applyLabel || _('Apply Changes') ]);
		const bar = E('div', { 'class': 'u-ebar' }, [ msg, cancel, save, apply ]);
		const remove = o.remove ? E('button', { 'type': 'button', 'class': 'u-link u-bad', 'click': () => {
			ui.showModal(o.removeLabel || _('Remove'), [
				E('p', {}, [ o.removeText || _('Remove this entry?') ]),
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]), ' ',
					E('button', { 'class': 'btn cbi-button-negative important', 'click': () => {
						ui.hideModal();
						return stage(async () => {
							await net.hold(o.remove());
							await uci.save();
							await refreshChanges(true);
							o.back();
						});
					} }, [ o.removeLabel || _('Remove') ])
				])
			]);
		} }, [ o.removeLabel || _('Remove') ]) : null;

		o.form.refresh();
		o.form.node.addEventListener('cortex-form-change', syncActions);
		syncActions();

		return E('div', { 'class': o.setup ? 'u-editor u-setup-editor' : 'u-editor' }, [
			o.title ? E('div', { 'class': 'u-ehead' }, [
				headerBack || '',
				E('h2', {}, [ o.title ])
			]) : '',
			o.note ? E('div', { 'class': 'u-sinfo' }, [ data.icon('info'), E('span', {}, [ o.note ]) ]) : '',
			o.form.node,
			remove ? E('div', { 'class': 'u-frow' }, [ E('div', { 'class': 'u-flabel' }), remove ]) : '',
			bar
		]);
	},

	/* Network roles, shared by the overview and the editors (firewall
	 * and dhcp must be loaded). */
	zonesOf: zonesOf,
	zoneOf: (n) => zonesOf(n)[0],
	dhcpsOf: dhcpsOf,
	dhcpOf: (n) => dhcpsOf(n)[0],
	/* IGMP/MLD snooping of a bridge. '0' when off, so the firmware's default (uci-defaults) leaves it off
	   after an upgrade; the querier: as said, else on where nobody chose */
	putSnooping(sid, on, querier) {
		this.put('network', sid, 'igmp_snooping', on ? '1' : '0');
		if (on && (querier != null || uci.get('network', sid, 'multicast_querier') == null))
			this.put('network', sid, 'multicast_querier', querier ?? true ? '1' : '0');
	},

	/* does DHCP section d give out IPv4 addresses? */
	dhcpOn: (d) => !!d && d.ignore != '1' && d.dhcpv4 != 'disabled',
	wanZone: () => uci.sections('firewall', 'zone').filter((z) => z.name == WAN_ZONE)[0],
	isWanZone: isWanZone,

	/* the local networks: not upstream, VPN or tunnel, not in the wan zone,
	   not a repeater's relay bridge (data.RELAY_PROTO: it has no address),
	   not a passthrough's LAN port (the router behind has the address) */
	lans() {
		const pt = data.passthroughWan(uci.sections('network'))?.own || [];

		return uci.sections('network', 'interface').filter((s) => s['.name'] != 'loopback' && pt.indexOf(s['.name']) < 0 &&
			isLocalProto(s.proto) && s.proto != data.RELAY_PROTO && !isWanZone(zonesOf(s['.name'])[0]));
	},

	/* the Internet connections: wan-zone interfaces with an upstream protocol */
	wans() {
		const zn = L.toArray(this.wanZone()?.network);

		return uci.sections('network', 'interface').filter((s) => zn.indexOf(s['.name']) >= 0 && WAN_PROTO.test(s.proto || ''));
	},

	/* "lan" + the taken names (a Set, an array, or else uci network) -> the
	   first free "lan0", "lan1", ... from start (default 0) */
	nextIfName(prefix, taken, start) {
		const has = (n) => taken ? (taken.has ? taken.has(n) : taken.indexOf(n) >= 0) : !!uci.get('network', n);

		for (let i = start ?? 0; ; i++)
			if (!has(`${prefix}${i}`))
				return `${prefix}${i}`;
	},

	/* DHCP pool of a dhcp section on the network number net:
	 * { first, size, last }. An unset or empty option uses DHCP_DEFAULTS;
	 * a set one is kept, '0' too, as dnsmasq's `config_get start ... 100` does */
	dhcpPool(net, d) {
		const opt = (v, def) => v == null || v === '' || isNaN(+v) ? def : +v;
		const first = net + opt(d?.start, DHCP_DEFAULTS.start), size = opt(d?.limit, DHCP_DEFAULTS.limit);

		return { first, size, last: first + size - 1 };
	},

	/* the first value of DHCP option n in a dhcp section, its arguments joined with j ('' when unset) */
	dhcpOpt: (d, n, j) => L.toArray(d?.dhcp_option).filter((e) => isDhcpOpt(n, e)).map((e) => e.split(',').slice(1).join(j || ','))[0] || '',

	/* replace the DHCP options in vals ({ number: value, '' removes }); every other entry stays as it is */
	putDhcpOpt(sid, vals) {
		const ns = Object.keys(vals);

		if (ns.length)
			this.put('dhcp', sid, 'dhcp_option', L.toArray(uci.get('dhcp', sid, 'dhcp_option')).filter((e) => !ns.some((n) => isDhcpOpt(n, e)))
				.concat(ns.filter((n) => vals[n]).map((n) => `${n},${vals[n]}`)));
	},

	/* an address at the same place in another subnet ([ ip, bits ] each), at most
	   its last usable one; an address outside the old subnet stays */
	moveIp(ip, from, to) {
		if (!IP4.test(ip) || !data.inCidr(ip, from.join('/')))
			return ip;

		return n2ip(data.netOf(to[0], +to[1]) + Math.min(ip2n(ip) - data.netOf(from[0], +from[1]), 2 ** (32 - to[1]) - 2));
	},

	/* the form's DHCP range (its two rows) moves along when the subnet changes;
	   subnet(values) -> [ ip, bits ], or null while it is not a valid one */
	rangeFollows(f, rows, subnet) {
		let last = subnet(f.values());

		f.node.addEventListener('cortex-form-change', () => {
			const now = subnet(f.values());

			if (!now || now.join('/') == last?.join('/'))
				return;
			if (last)
				rows.forEach((r) => r.set(this.moveIp(r.get(), last, now)));
			last = now;
		});
	},

	/* first/last address -> dnsmasq's start and limit options (strings) */
	dhcpOpts(net, startIp, endIp) {
		const a = ip2n(startIp), b = ip2n(endIp);

		return { start: a != null ? String(a - net) : String(DHCP_DEFAULTS.start),
			limit: a != null && b != null ? String(b - a + 1) : String(DHCP_DEFAULTS.limit) };
	},

	/* "192.168.1.0/24" for a static interface */
	subnet(s) {
		const m = /^([\d.]+)\/(\d+)$/.exec(this.cidr(s) || '');

		if (!m) return null;

		const b = +m[2];

		return `${n2ip(b ? (ip2n(m[1]) & ((0xffffffff << (32 - b)) >>> 0)) >>> 0 : 0)}/${b}`;
	},

	/*
	 * The GPON identity override, for Settings › Internet and the setup
	 * wizard: blank fields mean the ONU's own value (from its flash); the
	 * fibre link uses the override the next time it registers. The formats
	 * are the firmware's (omcid identity.c, cwmp.uc onu_override()).
	 */
	GPON_ID_CONF: GPON_ID_CONF,

	/* the override as saved, by form key ('' where unset) */
	gponId() {
		const s = uci.get(GPON_ID_CONF, 'identity') || {};

		return Object.fromEntries(Object.keys(GPON_ID_OPT).map((k) => [ k, s[GPON_ID_OPT[k]] || '' ]));
	},

	/* is any part of the override filled in? (values by form key) */
	gponIdSet: (v) => Object.keys(GPON_ID_OPT).some((k) => !!v?.[k]),

	/* the override's rows; o.show(values) hides them, o.need(values) makes
	   a serial or PLOAM password required */
	gponIdFields(f, id, o) {
		o = o || {};

		const show = o.show;
		const own = _('Use the ONU\'s own');

		/* with o.need, the serial is the point of the form: no "use the ONU's own" */
		f.input('serial', _('ONU Serial Number'), id.serial, { show, placeholder: o.need ? _('From the old box\'s label') : _('Use the ONU\'s own serial'),
			help: o.need ? _('Vendor ID (4 letters or digits) and 8 hexadecimal digits, as your provider registered it.') :
				_('Vendor ID (4 letters or digits) and 8 hexadecimal digits, as your provider registered it. Leave empty to use the ONU\'s own.'),
			validate: (v, a) => !v ? (o.need?.(a) && !a.ploam ? _('Enter the serial number of the fibre box this router replaces.') : null) :
				/^[A-Za-z0-9]{4}[0-9A-Fa-f]{8}$/.test(v) ? null : _('Four letters or digits, then 8 hexadecimal digits.') });
		f.input('ploam', _('PLOAM Password / Registration ID'), id.ploam, { show, password: true, trim: false, placeholder: own,
			help: _('Up to 10 characters (GPON) or 36 characters (XG-PON registration ID), or the same in hexadecimal digits.'),
			validate: (v) => !v || /^[\x20-\x7e]{1,36}$/.test(v) || /^[0-9A-Fa-f]{1,72}$/.test(v) ? null : _('Up to 36 characters or 72 hexadecimal digits.') });
		f.input('hwver', _('Hardware Version'), id.hwver, { show, placeholder: own,
			help: _('Only when this router replaces another ONT: that unit\'s Hardware Version, as its status page or label shows it. Some providers set up no service until it matches. It is also sent to the provider over TR-069.'),
			validate: (v) => !v || /^[A-Za-z0-9._-]{1,14}$/.test(v) ? null : _('Up to 14 letters, digits, dots, dashes or underscores.') });
		f.input('oui', _('OUI'), id.oui, { show, placeholder: own,
			help: _('Only when this router replaces another ONT: the first 6 hexadecimal digits of that unit\'s MAC address (its label or status page). Your provider\'s TR-069 server knows the unit by this, its serial and its product class.'),
			validate: (v) => !v || /^[0-9A-Fa-f]{6}$/.test(v) ? null : _('6 hexadecimal digits, without separators.') });
		f.input('loid', _('LOID'), id.loid, { show, placeholder: _('Not used'),
			help: _('Only if your provider registers fibre connections by logical ONU ID.'),
			validate: (v) => !v || /^[\x21-\x7e]{1,24}$/.test(v) ? null : _('Up to 24 characters, no spaces.') });
		f.input('loidpw', _('LOID Password'), id.loidpw, { show, password: true, trim: false, placeholder: _('Not used'),
			validate: (v) => !v || /^[\x20-\x7e]{1,12}$/.test(v) ? null : _('Up to 12 characters.') });
	},

	/* values by form key as they are saved: every key, the serial and the
	   OUI upper-cased */
	gponIdNorm: (v) => Object.fromEntries(Object.keys(GPON_ID_OPT).map((k) =>
		[ k, GPON_ID_UPPER.indexOf(k) >= 0 ? String(v?.[k] || '').toUpperCase() : String(v?.[k] || '') ])),

	JIO,

	/*
	 * JioFiber from the replaced box's label MAC m: { id: the GPON identity
	 * by form key, wan: wan.save()'s connection values }; null: m is not a MAC.
	 */
	jioFiber(m) {
		if (!data.MAC_RE.test(String(m || '').trim()))
			return null;

		const mac = String(m).trim().toLowerCase();
		const hex = mac.replace(/:/g, '');

		return {
			id: { serial: JIO.vendor + hex.slice(4).toUpperCase(), oui: hex.slice(0, 6).toUpperCase(), hwver: JIO.hwver },
			wan: { proto: 'dhcp', tagged: true, vlan: JIO.vlan, macaddr: mac, hostname: JIO.hostname,
				vendorid: mac.toUpperCase(), clientid: JIO.clientid + hex, v6after4: true }
		};
	},

	/* the label MAC when GPON identity id (gponId()) and connection w
	   (wan.read()) are set up as jioFiber() does, else null */
	jioMac(id, w) {
		const j = this.jioFiber(w?.macaddr);

		return j && String(id?.serial || '').toUpperCase() == j.id.serial && w.tagged && w.vlan == JIO.vlan &&
			w.proto == 'dhcp' && w.clientid == j.wan.clientid ? j.wan.macaddr : null;
	},

	/* stage the override (values by form key; empty clears that part) */
	gponIdStage(v) {
		const n = this.gponIdNorm(v);

		if (!uci.get(GPON_ID_CONF, 'identity'))
			uci.add(GPON_ID_CONF, 'identity', 'identity');

		for (const k in GPON_ID_OPT)
			this.put(GPON_ID_CONF, 'identity', GPON_ID_OPT[k], n[k]);
	},

	/* uci.set/unset that only records a change when the value differs */
	put(conf, sid, opt, val) {
		const cur = uci.get(conf, sid, opt);
		const empty = val == null || val === '' || (Array.isArray(val) && !val.length);

		if (empty)
			return cur != null ? uci.unset(conf, sid, opt) : null;

		if (cur != null && L.toArray(cur).join('\n') === L.toArray(val).join('\n') && Array.isArray(cur) == Array.isArray(val))
			return null;

		if (cur != null && !Array.isArray(cur) && Array.isArray(val) && val.length == 1 && cur === val[0])
			return null;

		uci.set(conf, sid, opt, val);
	},

	info(text) {
		return E('div', { 'class': 'u-sinfo' }, [ data.icon('info'), E('span', {}, [ text ]) ]);
	},

	/*
	 * Apply the saved changes without LuCI's rollback, for a change of the
	 * LAN address: the browser could not confirm the apply from the old
	 * address, so it would roll back. -> Promise; rejects with a plain
	 * message when the router refuses. Then follow the router with
	 * ui.awaitReconnect(newAddress).
	 */
	applyUnchecked() {
		return L.Request.request(L.url('admin/uci/apply_unchecked'), { method: 'post', query: { sid: L.env.sessionid, token: L.env.token } }).catch((e) => e).then((r) => {
			if (r?.status != 204 && r?.status != 200)
				throw new Error(_('The router did not accept the changes (%s).').format(r?.status ?? r?.message ?? '?'));
		});
	},

	/* Pending UCI changes for these configs, as a count. */
	pending(configs) {
		return quiet(callChanges(), {}).then((c) => (configs || Object.keys(c)).reduce((n, k) => n + (c[k] || []).length, 0));
	}
});
