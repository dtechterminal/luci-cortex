'use strict';
'require baseclass';
'require cortex.data as data';
'require cortex.net as net';
'require cortex.ui as cui';
'require cortex.filterbox as fb';
'require cortex.e as E';

/*
 * What the pages with clients share (Clients, Topology): the filters with
 * their counts, a few words and cells, and the door to the side panel
 * (cortex/clientpanel.js). Licensed to the public under the Apache License 2.0.
 */

const EXP_TIP = _('Estimate, not a measurement: wired clients are rated by their port link, WiFi clients by signal strength.');

/* "36 (5 GHz, 80 MHz)" */
function channelOf(c) {
	const r = c.wireless?.iface.radio;

	return r ? data.chanText(r.channel, r.band, c.mhz) : null;
}

/* the tone of an experience word: data.SIGNAL_TIERS has the words and
   tones, anything else rated (Poor) is bad */
function expTone(e) {
	const t = data.SIGNAL_TIERS.filter((x) => x[1] == e)[0];

	return t ? `u-${t[2]}` : e ? 'u-bad' : '';
}

const CLASS_NAME = data.CLASS_NAME;
/* what connects others: a device of its own on Devices and Topology */
const NETWORK = [ 'router', 'switch', 'ap' ];
const ONLINE = _('Online'), OFFLINE = _('Offline'), BLOCKED = _('Blocked');
const FIXED = _('Fixed'), DYNAMIC = _('Dynamic'), OWN = _('Set on Device');

/* Filter groups: { id, title, of(client) -> value, values or null, fixed: values
   that stay listed at zero (WiFi with the radios off), box: with a search }.
   Those without any value are left out. A blocked client can be online too. */
const STATUS = { id: 'status', title: _('Status'), of: (c) => c.blocked ? [ BLOCKED, c.online ? ONLINE : OFFLINE ] : c.online ? ONLINE : OFFLINE, fixed: [ ONLINE, BLOCKED, OFFLINE ] };
const GROUPS = {
	main: [
		STATUS,
		{ id: 'conn', title: _('Connection'), of: (c) => c.wireless ? _('WiFi') : c.via ? _('Wired') : null, fixed: [ _('WiFi'), _('Wired') ] },
		{ id: 'port', title: _('Ports'), of: (c) => c.port ? c.via : null },
		{ id: 'ssid', title: _('WiFi Broadcasts'), of: (c) => c.wireless?.iface.ssid },
		{ id: 'net', title: _('VLANs'), of: (c) => c.network },
		{ id: 'vendor', title: _('Vendors'), of: (c) => c.vendor, box: true },
		{ id: 'type', title: _('Device Type'), of: (c) => c.model || c.dev?.name || CLASS_NAME[c.ident?.class], box: true },
		{ id: 'speed', title: _('Link Speeds'), of: (c) => c.wireless ? null : c.tech },
		{ id: 'cfg', title: _('Configuration'), of: (c) => c.host ? _('Fixed IP') : _('Default') }
	],
	ip: [
		{ ...STATUS, of: (c) => c.online ? ONLINE : OFFLINE, fixed: [ ONLINE, OFFLINE ] },
		{ id: 'lease', title: _('Lease Type'), of: (c) => leaseType(c), fixed: [ FIXED, DYNAMIC ] }
	]
};
GROUPS.observability = GROUPS.main;
/* what is ticked when the page opens */
const START = { main: () => ({ status: [ ONLINE ] }) };

/* who gave a client its address: a reservation, the router's DHCP, or itself */
function leaseType(c) {
	return c.host?.ip ? FIXED : !c.lease ? OWN : c.lease.expires > 0 ? DYNAMIC : FIXED;
}

/* where it is connected, as a link to that port or radio */
function viaCell(c) {
	if (!c.via)
		return null;

	const w = c.wireless, label = w ? w.iface.radio.band : c.via;
	const href = w ? L.url('admin/settings/wifi') : `${L.url('admin/ports')}${c.port ? `#port=${encodeURIComponent(c.port)}` : ''}`;

	return E('a', { 'class': 'u-via', 'href': href, 'click': (ev) => ev.stopPropagation() }, [ data.icon(w ? 'wifi' : 'ethernet-port'), E('span', {}, [ label ]) ]);
}

/* what the router keeps about clients (after uci.load of dhcp and firewall), and
   the end of the address for two of one name */
function mark(list, stored) {
	const names = {};

	list.forEach((c) => {
		if (stored) {
			c.host = data.hostOf(c.mac);
			c.blocked = !!data.blockOf(c.mac);
		}
		names[c.display] = (names[c.display] || 0) + 1;
	});
	list.forEach((c) => c.twin = names[c.display] > 1 ? c.mac.slice(-5).toLowerCase() : null);

	return list;
}

/* The filters of a page. id: what their groups are remembered under (folded or not);
 * picked: { group: [ value ] }; changed(): somebody ticked something. */
class Filters {
	constructor(id, groups, picked, changed) {
		Object.assign(this, { id, groups, changed, picked: picked || {} });
		this.boxes = {};
	}

	get any() { return Object.keys(this.picked).length > 0; }

	has(g, c) {
		const on = this.picked[g.id];

		return !on || [ g.of(c) ].flat().some((v) => on.includes(v));
	}

	/* the clients that pass */
	pass(list) {
		return list.filter((c) => this.groups.every((g) => this.has(g, c)));
	}

	pick(id, values, on) {
		const f = (this.picked[id] || []).filter((x) => !values.includes(x)).concat(on ? values : []);

		if (f.length) this.picked[id] = f; else delete this.picked[id];
		this.changed();
	}

	/* the groups with their counts over a list, so that they add up */
	nodes(list) {
		return this.groups.map((g) => {
			const counts = {}, picked = this.picked[g.id] || [];

			(g.fixed || []).forEach((k) => counts[k] = 0);
			list.forEach((c) => [ g.of(c) ].flat().forEach((v) => { if (v != null && v !== '') counts[v] = (counts[v] || 0) + 1; }));
			picked.forEach((k) => counts[k] ??= 0);

			const keys = Object.keys(counts);

			if (!keys.length)
				return '';
			if (!g.box)
				return cui.group(`${this.id}.${g.id}`, g.title, (g.fixed ? keys : keys.sort((a, b) => a.localeCompare(b, undefined, { numeric: true })))
					.map((k) => cui.check(k, counts[k], picked.includes(k), (on) => this.pick(g.id, [ k ], on))), { extra: g.extra });

			const box = this.boxes[g.id] ??= {};

			box.options = keys.map((k) => ({ value: k, label: k, n: counts[k] })).sort((a, b) => b.n - a.n || a.label.localeCompare(b.label));
			box.list ??= new fb.FilterBox({ title: g.title, options: () => box.options, values: () => this.picked[g.id] || [], pick: (v, on) => this.pick(g.id, v, on) });
			box.list.draw();

			return box.group ??= cui.group(`${this.id}.${g.id}`, g.title, [ box.list.node ]);
		});
	}
}

/* The door to the side panel, whose code comes with the first client somebody
 * opens; the address (#client=<MAC>) says whose it is. host: see clientpanel.js,
 * and base() -> the page's own #address, moved(): the address changed to no client's. */
class Door {
	constructor(host) {
		this.host = host;

		const onHash = () => {
			if (!this.asked()) host.moved?.();
			this.sync();
		};

		window.addEventListener('hashchange', onHash);
		net.onLeave(() => { this.gone = true; window.removeEventListener('hashchange', onHash); });
		window.setTimeout(() => this.sync(), 0);
	}

	asked() { return /(?:^#|&)client=([0-9A-Fa-f:]{17})(?:&|$)/.exec(location.hash)?.[1].toUpperCase(); }
	get isOpen() { return !!this.panel?.panel.isOpen; }

	get() {
		return this.coming ??= L.require('cortex.clientpanel').then((m) => this.gone ? null : this.panel = new m.ClientPanel(this.host));
	}

	select(mac) { return this.get().then((p) => p?.select(mac)); }
	sync() { return this.asked() ? this.get().then((p) => this.asked() && p?.open(this.asked())) : this.close(); }
	close() { this.panel?.panel.close(); }
	refresh() { this.panel?.refresh(); }
	rates() { this.panel?.rates(); }
}

return baseclass.extend({ EXP_TIP, NETWORK, ONLINE, OFFLINE, BLOCKED, DYNAMIC, GROUPS, STATUS, START, channelOf, expTone, leaseType, viaCell, mark, Filters, Door });
