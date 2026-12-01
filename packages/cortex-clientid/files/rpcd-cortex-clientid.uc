// rpcd ucode plugin: object "cortex.clientid".
//
//   list                               -> { clients: { "AA:BB:..": {...} }, updated, running }
//   refresh   { mac? }                 -> { ok }
//   set_alias { mac, name?, icon?, class?, note? } -> { ok, alias }
//   del_alias { mac }                  -> { ok, removed }
//   schema                             -> { classes, icons }
//   get_settings                       -> { device_icons }
//   set_settings { device_icons: bool } -> { device_icons }
//             "Device icons from ui.com" (uci cortex.ui.device_icons,
//             on unless "0")
//   history   { mac, range: 1h|1d }    -> { mac, range, step, start, rx: [..], tx: [..], span }
//             bytes per slot (1 min / 5 min), oldest first, null = not recorded
//
// Invalid arguments fail with UBUS_STATUS_INVALID_ARGUMENT. set_alias
// replaces name, icon and class as a whole (left out = cleared); a note is
// kept unless given. An alias with nothing left is removed.
//
// The collector daemon writes /tmp/cortex-clientid/clients.json; aliases
// from uci "cortex" (config client: mac, name, icon, class, note) are laid
// over it on every call, so they apply at once and always win.
//
// Entries may carry dev_id, dev_name, dev_vendor_id, dev_vendor and
// dev_match: the client's device in Ubiquiti's public device list, for
// images from static.ui.com (see cortex.clientid.fingerprint).
'use strict';

import { readfile, writefile, access } from 'fs';
import { cursor } from 'uci';
import { connect } from 'ubus';
import { CLASSES, ICONS, valid_icon, valid_class, icon_for, icon_class } from 'cortex.clientid.classify';
import { normmac, clean, is_private_mac } from 'cortex.clientid.wire';

const DATA = '/tmp/cortex-clientid/clients.json';
const CONFIG = '/etc/config/cortex';

function load_aliases(c) {
	const out = {};

	c.load('cortex');
	c.foreach('cortex', 'client', (s) => {
		const mac = normmac(s.mac);

		if (mac)
			out[mac] = {
				section: s['.name'],
				name: clean(s.name, 64),
				icon: valid_icon(s.icon) ? s.icon : null,
				class: valid_class(s.class) ? s.class : null,
				note: clean(s.note, 256)
			};
	});

	return out;
}

function ensure_config() {
	if (!access(CONFIG))
		writefile(CONFIG, '');
}

function blank(mac) {
	return {
		name: null, name_source: null, fqdn: null, vendor: null,
		vendor_source: is_private_mac(mac) ? 'private' : null, class: 'unknown', os: null,
		model: null, icon: 'generic', confidence: 0, services: [], evidence: [],
		ipaddr: null, first_seen: null, last_seen: null
	};
}

function apply_alias(e, a) {
	const out = { ...e };

	out.alias = { name: a.name, icon: a.icon, class: a.class, note: a.note };
	out.note = a.note;

	if (a.name) {
		out.name = a.name;
		out.name_source = 'alias';
	}

	if (a.class)
		out.class = a.class;

	if (a.icon)
		out.icon = a.icon;
	else if (a.class && icon_class(out.icon) != a.class)
		out.icon = icon_for(a.class, out.os, null, out.model);

	if (a.name || a.class || a.icon) {
		out.confidence = 100;

		if (index(out.evidence ?? [], 'alias') < 0)
			out.evidence = [ 'alias', ...(out.evidence ?? []) ];
	}

	return out;
}

function device_icons(c) {
	c.load('cortex');

	return c.get('cortex', 'ui', 'device_icons') != '0';
}

function daemon_call(method, args) {
	const c = connect();

	if (!c)
		return null;

	const r = c.call('cortex-clientid', method, args ?? {});

	c.disconnect();

	return r;
}

const methods = {
	list: {
		call: function() {
			let d = null;

			try { d = json(readfile(DATA) ?? 'null'); }
			catch (e) { d = null; }

			const clients = {};
			const src = d?.clients ?? {};

			for (let mac, e in src) {
				e.alias = null;
				e.note = null;
				clients[uc(mac)] = e;
			}

			const aliases = load_aliases(cursor());

			for (let mac, a in aliases)
				clients[mac] = apply_alias(clients[mac] ?? blank(mac), a);

			return { clients: clients, updated: d?.updated, running: !!d };
		}
	},

	refresh: {
		args: { mac: '' },
		call: function(req) {
			const mac = req.args?.mac ? normmac(req.args.mac) : null;

			if (req.args?.mac && !mac)
				return req.error(UBUS_STATUS_INVALID_ARGUMENT);

			const r = daemon_call('refresh', mac ? { mac: mac } : {});

			return { ok: !!r?.ok };
		}
	},

	set_alias: {
		args: { mac: '', name: '', icon: '', class: '', note: '' },
		call: function(req) {
			const a = req.args ?? {};
			const mac = normmac(a.mac);

			if (!mac)
				return req.error(UBUS_STATUS_INVALID_ARGUMENT);

			const name = clean(a.name, 64);
			const note = clean(a.note, 256);
			const cls = length(a.class) ? a.class : null;
			const icon = length(a.icon) ? a.icon : null;

			if (cls && !valid_class(cls))
				return req.error(UBUS_STATUS_INVALID_ARGUMENT);

			if (icon && !valid_icon(icon))
				return req.error(UBUS_STATUS_INVALID_ARGUMENT);

			ensure_config();

			const c = cursor();
			const cur = load_aliases(c)[mac];
			const keep_note = (a.note == null) ? cur?.note : note;

			// name, icon and class describe the alias as a whole; a note
			// survives updates that do not mention it.
			if (!name && !icon && !cls && !keep_note) {
				if (cur)
					c.delete('cortex', cur.section);

				c.commit('cortex');

				return { ok: true, alias: null };
			}

			const sid = cur?.section ?? c.add('cortex', 'client');

			c.set('cortex', sid, 'mac', mac);

			for (let kv in [ [ 'name', name ], [ 'icon', icon ], [ 'class', cls ], [ 'note', keep_note ] ]) {
				if (kv[1])
					c.set('cortex', sid, kv[0], kv[1]);
				else
					c.delete('cortex', sid, kv[0]);
			}

			c.commit('cortex');

			return { ok: true, alias: { mac: mac, name: name, icon: icon, class: cls, note: keep_note } };
		}
	},

	del_alias: {
		args: { mac: '' },
		call: function(req) {
			const mac = normmac(req.args?.mac);

			if (!mac)
				return req.error(UBUS_STATUS_INVALID_ARGUMENT);

			if (!access(CONFIG))
				return { ok: true };

			const c = cursor();
			let n = 0;

			c.load('cortex');
			c.foreach('cortex', 'client', (s) => {
				if (normmac(s.mac) == mac) {
					c.delete('cortex', s['.name']);
					n++;
				}
			});

			c.commit('cortex');

			return { ok: true, removed: n };
		}
	},

	history: {
		args: { mac: '', range: '' },
		call: function(req) {
			const mac = normmac(req.args?.mac);
			const range = req.args?.range ?? '1h';

			if (!mac || (range != '1h' && range != '1d'))
				return req.error(UBUS_STATUS_INVALID_ARGUMENT);

			const r = daemon_call('history', { mac: mac, range: range });

			return r ?? { mac: mac, range: range, running: false };
		}
	},

	schema: {
		call: function() {
			return { classes: CLASSES, icons: ICONS };
		}
	},

	get_settings: {
		call: function() {
			return { device_icons: device_icons(cursor()) };
		}
	},

	set_settings: {
		args: { device_icons: false },
		call: function(req) {
			const v = req.args?.device_icons;

			if (type(v) != 'bool')
				return req.error(UBUS_STATUS_INVALID_ARGUMENT);

			ensure_config();

			const c = cursor();

			c.load('cortex');

			if (c.get('cortex', 'ui') == null)
				c.set('cortex', 'ui', 'ui');

			c.set('cortex', 'ui', 'device_icons', v ? '1' : '0');
			c.commit('cortex');

			return { device_icons: device_icons(c) };
		}
	}
};

return { 'cortex.clientid': methods };
