// rpcd ucode plugin: object "cortex.clientid".
//
//   list                               -> { clients: { "AA:BB:..": {...} }, updated, running, rates, uncounted }
//             rates: { "AA:BB:..": { conns, rx, tx, down, up } } from
//             nlbwmon (bytes this period, bit/s), null while the
//             collector is not sampling it
//             uncounted: what hardware NAT forwards and these counters
//             miss: 'all', 'some' or null (cortex.hwnat)
//             silent: the device no longer answers on the LAN
//             (cortex.clientid.presence)
//   refresh   { mac? }                 -> { ok }
//   set_alias { mac, name?, icon?, class?, note?, vendor?, model? } -> { ok, alias }
//   del_alias { mac }                  -> { ok, removed }
//   schema                             -> { classes, icons }
//   search_devices { q?, category?, limit? } -> { available, devices, more }
//   get_override { mac }               -> { override }
//   set_override { mac, dev_id?, glyph? } -> { ok, override }
//       An omitted dev_id and glyph reset the icon. rpcd requires typed
//       arguments, so callers encode a null selection by omitting dev_id.
//   get_settings                       -> { device_icons }
//   set_settings { device_icons: bool } -> { device_icons }
//             "Device icons from ui.com" (uci cortex.ui.device_icons,
//             on unless "0")
//   history   { mac, range: 1h|1d }    -> { mac, range, step, start, rx: [..], tx: [..], span }
//             bytes per slot (1 min / 5 min), oldest first, null = not recorded
//
// Invalid arguments fail with UBUS_STATUS_INVALID_ARGUMENT. set_alias
// replaces name, icon and class as a whole (left out = cleared); a note,
// vendor and model are kept unless given (vendor and model are typed in
// when detection finds none, and win over it). An alias with nothing left
// is removed.
//
// The collector daemon writes /tmp/cortex-clientid/clients.json; aliases
// from uci "cortex" (config client: mac, name, icon, class, note, vendor,
// model) are laid
// over it on every call, so they apply at once and always win.
//
// Entries may carry dev_id, dev_name, dev_vendor_id, dev_vendor and
// dev_match: the client's device in Ubiquiti's public device list, for
// images from static.ui.com (see cortex.clientid.fingerprint).
'use strict';

import { readfile, writefile, access } from 'fs';
import { cursor } from 'uci';
import { connect } from 'ubus';
import { drive_ranges } from 'cortex.common';
import { CLASSES, ICONS, valid_icon, valid_class, icon_for, icon_class } from 'cortex.clientid.classify';
import { normmac, clean, is_private_mac } from 'cortex.clientid.wire';
import * as fp from 'cortex.clientid.fingerprint';
import { read_override, apply_override } from 'cortex.clientid.override';
import { RUNDIR, CLIENTS as DATA, RATES, icons_on } from 'cortex.clientid.state';
import { SAMPLE_S } from 'cortex.clientid.history';

const CONFIG = '/etc/config/cortex';
const CATALOG = RUNDIR + '/' + fp.INDEX;

/* the collector's live per-MAC rates; null when it has not sampled
   nlbwmon in the last three periods (stopped, or nlbwmon missing) */
function rates() {
	let r = null;

	try { r = json(readfile(RATES) ?? 'null'); }
	catch (e) { r = null; }

	return (type(r?.rates) == 'object' && time() - (r.updated ?? 0) < 3 * SAMPLE_S) ? r : null;
}

function override_section(mac) {
	return 'icon_' + replace(lc(mac), /:/g, '');
}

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
				note: clean(s.note, 256),
				vendor: clean(s.vendor, 64),
				model: clean(s.model, 64)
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
		vendor_source: is_private_mac(mac) ? 'private' : null, private_mac: is_private_mac(mac), class: 'unknown', os: null,
		model: null, icon: 'generic', confidence: 0, services: [], evidence: [],
		ipaddr: null, first_seen: null, last_seen: null, silent: false
	};
}

function apply_alias(e, a) {
	const out = { ...e };

	out.alias = { name: a.name, icon: a.icon, class: a.class, note: a.note, vendor: a.vendor, model: a.model };
	out.note = a.note;

	if (a.vendor) {
		out.vendor = a.vendor;
		out.vendor_source = 'alias';
	}

	if (a.model)
		out.model = a.model;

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

	return icons_on(c.get('cortex', 'ui', 'device_icons'));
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

			const c = cursor();
			const aliases = load_aliases(c);

			for (let mac, a in aliases)
				clients[mac] = apply_alias(clients[mac] ?? blank(mac), a);

			c.foreach('cortex', 'client_icon', (s) => {
				const mac = normmac(s.mac), override = read_override(s);

				if (mac && override)
					clients[mac] = apply_override(clients[mac] ?? blank(mac), override);
			});

			const r = rates();

			return { clients: clients, updated: d?.updated, running: !!d, rates: r?.rates, uncounted: r?.uncounted, day: r?.day };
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
		args: { mac: '', name: '', icon: '', class: '', note: '', vendor: '', model: '' },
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
			const keep_vendor = (a.vendor == null) ? cur?.vendor : clean(a.vendor, 64);
			const keep_model = (a.model == null) ? cur?.model : clean(a.model, 64);

			// name, icon and class describe the alias as a whole; a note
			// survives updates that do not mention it.
			if (!name && !icon && !cls && !keep_note && !keep_vendor && !keep_model) {
				if (cur)
					c.delete('cortex', cur.section);

				c.commit('cortex');

				return { ok: true, alias: null };
			}

			const sid = cur?.section ?? c.add('cortex', 'client');

			c.set('cortex', sid, 'mac', mac);

			for (let kv in [ [ 'name', name ], [ 'icon', icon ], [ 'class', cls ], [ 'note', keep_note ], [ 'vendor', keep_vendor ], [ 'model', keep_model ] ]) {
				if (kv[1])
					c.set('cortex', sid, kv[0], kv[1]);
				else
					c.delete('cortex', sid, kv[0]);
			}

			c.commit('cortex');

			return { ok: true, alias: { mac: mac, name: name, icon: icon, class: cls, note: keep_note, vendor: keep_vendor, model: keep_model } };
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
			const range = req.args?.range ?? '1h', longer = drive_ranges(cursor());

			if (!mac || !(range in [ '1h', '1d', ...longer ]))
				return req.error(UBUS_STATUS_INVALID_ARGUMENT);

			/* from the USB drive. One can be slow: rpcd answers others meanwhile */
			if (range in longer) {
				const bus = connect();

				return bus.defer('cortex-flow-history', 'chart', { kind: 'traffic', mac, range },
					(rc, d) => req.reply({ mac, range, longer, ...(rc || !d ? { error: 'slow' } : d) }));
			}

			const r = daemon_call('history', { mac: mac, range: range });

			return { ...(r ?? { mac: mac, range: range, running: false }), longer };
		}
	},

	/* the last 24 hours of a WiFi client's signal, retries and access points (cortex.clientid.air) */
	air: {
		args: { mac: '' },
		call: function(req) {
			const mac = normmac(req.args?.mac);

			return mac ? daemon_call('air', { mac }) ?? { running: false } : req.error(UBUS_STATUS_INVALID_ARGUMENT);
		}
	},

	/* the last 24 hours of a radio, by one of its access points; without one the mean of each radio */
	radio: {
		args: { ap: '' },
		call: function(req) {
			const ap = req.args?.ap ?? '';

			return match(ap, /^[A-Za-z0-9_.-]*$/) ? daemon_call('radio', { ap }) ?? { running: false } : req.error(UBUS_STATUS_INVALID_ARGUMENT);
		}
	},

	/* the last 24 hours of each port: damaged packets, lost links, score (cortex.clientid.links) */
	links: {
		call: () => daemon_call('links') ?? { ports: {} }
	},

	schema: {
		call: function() {
			return { classes: CLASSES, icons: ICONS };
		}
	},

	search_devices: {
		args: { q: '', category: '', limit: 0 },
		call: function(req) {
			const a = req.args ?? {};

			if (a.category && !fp.valid_category(a.category))
				return req.error(UBUS_STATUS_INVALID_ARGUMENT);

			const found = device_icons(cursor()) ? fp.search(CATALOG, a.q, a.category, a.limit) : null;

			return { available: !!found, ...(found ?? { devices: [], more: false }) };
		}
	},

	get_override: {
		args: { mac: '' },
		call: function(req) {
			const mac = normmac(req.args?.mac);

			if (!mac)
				return req.error(UBUS_STATUS_INVALID_ARGUMENT);

			const s = cursor().get_all('cortex', override_section(mac));

			return { override: read_override(s) };
		}
	},

	set_override: {
		args: { mac: '', dev_id: 0, glyph: '' },
		call: function(req) {
			const { mac: addr, dev_id, glyph } = req.args ?? {};
			const mac = normmac(addr);

			if (!mac || (glyph != null && (!valid_class(glyph) || !valid_icon(glyph))) ||
			    (dev_id != null && (glyph != null || dev_id < 1 || dev_id > 9999999)))
				return req.error(UBUS_STATUS_INVALID_ARGUMENT);

			const c = cursor(), sid = override_section(mac);
			const item = dev_id != null && device_icons(c) ? fp.lookup_device(CATALOG, dev_id) : null;

			if (dev_id != null && !item)
				return req.error(UBUS_STATUS_INVALID_ARGUMENT);

			const old = c.get_all('cortex', sid);
			const override = item || glyph ? {
				dev_id: item ? '' + item.dev_id : null, name: item?.name, vendor: item?.vendor,
				glyph: item?.icon ?? glyph
			} : null;

			if (!override && !old)
				return { ok: true, override: null };

			ensure_config();
			c.load('cortex');

			if (old && !c.delete('cortex', sid))
				return req.error(UBUS_STATUS_UNKNOWN_ERROR);

			if (override) {
				if (!c.set('cortex', sid, 'client_icon') || !c.set('cortex', sid, 'mac', mac))
					return req.error(UBUS_STATUS_UNKNOWN_ERROR);

				for (let key, value in override)
					if (value && !c.set('cortex', sid, key, value))
						return req.error(UBUS_STATUS_UNKNOWN_ERROR);
			}

			if (!c.commit('cortex'))
				return req.error(UBUS_STATUS_UNKNOWN_ERROR);

			return { ok: true, override: read_override(override) };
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

// nothing here has to outlive a call: rpcd may free this plugin while idle
global.rpcd_idle_unload = true;

return { 'cortex.clientid': methods };
