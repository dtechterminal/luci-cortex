'use strict';
'require baseclass';
'require fs';

/*
 * The bandwidth monitor (nlbwmon), as the Dashboard and Insights read it:
 * the nlbwmon-action helper of luci-app-nlbwmon (periods, download), its
 * protocol/port name list and the IP protocol numbers nlbwmon names. The
 * paths are also in the rpcd ACL (acl.d/luci-app-cortex.json).
 * Licensed to the public under the Apache License 2.0.
 */

const ACTION = '/usr/libexec/nlbwmon-action';
const PROTOCOLS = '/usr/share/nlbwmon/protocols';
const PNUM = { ICMP: 1, IGMP: 2, TCP: 6, UDP: 17, GRE: 47, ESP: 50, ICMPV6: 58, SCTP: 132 };

/* the protocols file ("<number> <port> <name>" lines) -> { 'number port': name } */
function parseNames(text) {
	const out = {};

	String(text || '').split('\n').forEach((l) => {
		const m = l.match(/^(\d+)\s+(\d+)\s+(.+)$/);
		if (m) out[`${m[1]} ${m[2]}`] = m[3].trim();
	});

	return out;
}

return baseclass.extend({
	ACTION, PROTOCOLS, PNUM, parseNames,

	/* nlbwmon-action ARGS... as JSON, or null */
	run: (args) => L.resolveDefault(fs.exec_direct(ACTION, args, 'json'), null),
	periods() { return this.run([ 'periods' ]); },
	/* the name map of the protocols file, {} without it */
	names: () => L.resolveDefault(fs.read(PROTOCOLS), '').then(parseNames),
	/* an app's key in that map: a protocol (name or number) and a port */
	key: (proto, port) => `${PNUM[String(proto).toUpperCase()] ?? proto} ${port}`
});
