'use strict';
'require baseclass';
'require cortex.data as data';

/*
 * The Internet connections of a router as the pages show them (dashboard,
 * Topology): which there are, and what each is called. k: what a page knows,
 * { snap, isp (cortex.isp status, the uplink's), isps (cortex.isp wans) }.
 * Licensed to the public under the Apache License 2.0.
 */

/* the uplink's short name: Fibre, WiFi Repeater (cortex/repeater.js), or its network */
const KIND = { fibre: _('Fibre'), wifi: _('WiFi'), repeater: _('WiFi Repeater') };
const upName = (u) => u.passed ? KIND.fibre : u.kind == 'wifi' ? data.netLabel(u.iface?.interface) : KIND[u.kind] ?? data.netLabel(u.iface?.interface);

/* the device whose counters a WAN has: on fibre that of its PPP session, if any */
const wanDev = (w) => data.isPon(w.device) ? w.l3_device || w.device : w.device || w.l3_device;

/* the line that is passed to a router behind; each WAN once, not the IPv6 companion of another
   one nor one that was switched off; and the LAN, where this router goes online through it */
function connections(s) {
	const names = new Set(s.wans.map((w) => w.interface)), p = s.passthrough ?? s.bridge, own = s.uplink?.iface;

	return [
		...(p ? [ { interface: p.iface, passed: p, up: p.up, device: (p.pon ?? p.device).split('.')[0] } ] : []),
		...s.wans.filter((w) => !names.has(w.interface.replace(/_?6$/, '')) || !/6$/.test(w.interface)).filter((w) => w.up || w.autostart !== false),
		...(own && !names.has(own.interface) ? [ own ] : [])
	];
}

const isUplink = (w, s) => !!w && w.interface == s.uplink?.iface?.interface;

/* the one this router goes online by; one that is passed on comes first */
function main(s) {
	const l = connections(s);

	return l.find((w) => w.passed) ?? l.find((w) => isUplink(w, s)) ?? l[0] ?? null;
}

/* the provider of a WAN: { asn, name } or null */
function isp(w, k) {
	const i = w.passed ? k.isps?.['@passed'] : isUplink(w, k.snap) ? k.isp?.enabled && k.isp : [ w.interface, `${w.interface}_6`, `${w.interface}6` ].map((n) => k.isps?.[n]).find((x) => x?.name);

	return i?.name ? i : null;
}

/* the provider's name; with the network's where two have the same provider */
function name(w, k) {
	const n = isp(w, k)?.name, own = isUplink(w, k.snap) ? upName(k.snap.uplink) : w.passed ? upName(w) : data.netLabel(w.interface);

	return !n ? own : connections(k.snap).some((x) => x.interface != w.interface && isp(x, k)?.name == n) ? _('%s (%s)').format(n, own) : n;
}

/* on its tab: the provider, where that tells the connections apart */
function short(w, k) {
	const n = isp(w, k)?.name;

	return n && connections(k.snap).every((x) => x.interface == w.interface || isp(x, k)?.name != n) ? n : w.passed ? upName(w) : data.netLabel(w.interface);
}

/* asks for the providers of all of them; null when there is one connection, whose
   provider is the uplink's */
function ask(s) {
	const all = connections(s);

	return all.length < 2 ? null : data.ispWans(all.filter((w) => !w.passed).flatMap((w) => [ w.interface, `${w.interface}_6`, `${w.interface}6` ]));
}

/* which connection comes in at a port of the router: the WAN on it, or the line passed on */
function at(p, s) {
	const own = (w) => [ w.device, w.l3_device, w.passed?.pon ].some((d) => d && String(d).split('.')[0] == p.device);

	return connections(s).find(own) ?? null;
}

/* the sockets of the router: its network ports, and the fibre's where it has one */
function sockets(s) {
	const f = connections(s).find((w) => data.isPon(w.passed?.pon || w.device)), dev = f && (f.passed?.pon || f.device).split('.')[0];

	return [ ...s.ports, ...(f && !s.ports.some((p) => p.device == dev) ? [ {
		device: dev, label: data.portLabel(dev), fibre: true, role: 'wan', up: !!f.up, speed: null, duplex: null, clients: [], stats: s.devices[dev]?.stats || {} } ] : []) ];
}

/* the colour of a socket; light in the fibre counts as a fast one */
const tone = (p) => p.fibre ? p.up ? 'ge' : 'down' : data.portTone(p);

return baseclass.extend({ at, sockets, tone, KIND, upName, wanDev, connections, main, isUplink, isp, name, short, ask });
