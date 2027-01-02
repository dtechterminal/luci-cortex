'use strict';
'require baseclass';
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

	return E('span', { 'class': 'u-chips-ro' }, [ ...all.slice(0, most).map((m) => set.chip(host(m) || m, 'plain', { 'data-tip': host(m) ? m : null })),
		all.length > most ? set.chip(`+${all.length - most}`, 'plain', { 'data-tip': all.slice(most, most + 20).join(', ') }) : '' ]);
}

return baseclass.extend({ KINDS, KNAME, kindOf, members, values });
