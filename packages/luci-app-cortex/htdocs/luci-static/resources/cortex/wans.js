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
const upName = (u) => u.kind == 'fibre' || u.passed ? _('Fibre') : u.kind == 'repeater' ? _('WiFi Repeater') : data.netLabel(u.iface?.interface);

/* the device whose counters a WAN has: on fibre that of its PPP session, if any */
const wanDev = (w) => /^pon\d/.test(w.device || '') ? w.l3_device || w.device : w.device || w.l3_device;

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

return baseclass.extend({ upName, wanDev, connections, isUplink, isp, name, short, ask });
