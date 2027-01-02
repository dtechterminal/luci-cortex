'use strict';
'require baseclass';
'require uci';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.e as E';

/*
 * Objects (Settings > Objects, the Network Lists of the Overview): named groups
 * of devices, addresses or networks, kept as ipset sections of the firewall.
 * Licensed to the public under the Apache License 2.0.
 */

const KINDS = [ [ 'mac', _('Devices') ], [ 'ip', _('IP Addresses') ], [ 'net', _('Networks') ] ];
const KNAME = Object.fromEntries(KINDS);

/* the set's kind from its first match: "src_mac" -> mac */
const kindOf = (s) => (/(mac|net|ip)$/.exec(L.toArray(s.match)[0] || '') || [ , 'ip' ])[1];
const members = (s) => data.splitList(s.entry);

/* the first members as chips, devices by their name; leases: of the DHCP server */
function values(s, leases, most = 4) {
	const all = members(s), host = (m) => kindOf(s) == 'mac' && leases?.find((l) => l.macaddr?.toLowerCase() == m.toLowerCase())?.hostname;

	if (s.loadfile)
		return _('From file %s').format(s.loadfile);
	if (!all.length)
		return null;

	return set.few(all.map((m) => host(m) ? [ host(m), m ] : m), most);
}

/* the policy that keeps an object from the Internet, as Objects makes it: refuses what comes from the
   object in any zone and wants to go there, and nothing else */
const OFFLINE = { src: '*', dest: 'wan', proto: 'all', target: 'REJECT' };
const offline = (s) => uci.sections('firewall', 'rule').find((r) => r.ipset == `${s.name} src` && Object.entries(OFFLINE).every(([ k, v ]) => r[k] == v));

return baseclass.extend({ KINDS, KNAME, kindOf, members, values, OFFLINE, offline });
