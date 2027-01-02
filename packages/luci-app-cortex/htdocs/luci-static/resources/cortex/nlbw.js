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
const PNUM = { IP: 0, ICMP: 1, IGMP: 2, TCP: 6, UDP: 17, GRE: 47, ESP: 50, ICMPV6: 58, SCTP: 132 };

/* the protocols file ("<number> <port> <name>" lines) -> { 'number port': name } */
function parseNames(text) {
	const out = {};

	String(text || '').split('\n').forEach((l) => {
		const m = l.match(/^(\d+)\s+(\d+)\s+(.+)$/);
		if (m) out[`${m[1]} ${m[2]}`] = m[3].trim();
	});

	return out;
}

/* ports of devices that look for each other, for names and for addresses: every network has them, no application does */
const CHATTER = new Set([ 53, 67, 68, 137, 138, 546, 547, 1900, 5353, 5355 ]);
/* something a person uses: ping and its like have no port */
const isApp = (proto, port) => [ PNUM.TCP, PNUM.UDP ].includes(PNUM[String(proto).toUpperCase()] ?? +proto) && +port > 0 && !CHATTER.has(+port);

/* an app's key in the name map: a protocol (name or number) and a port */
const key = (proto, port) => `${PNUM[String(proto).toUpperCase()] ?? proto} ${port}`;

return baseclass.extend({
	ACTION, PROTOCOLS, PNUM, parseNames, isApp,

	/* nlbwmon-action ARGS... as JSON, or null */
	run: (args) => L.resolveDefault(fs.exec_direct(ACTION, args, 'json'), null),
	periods() { return this.run([ 'periods' ]); },
	/* the name map of the protocols file, {} without it */
	names: () => L.resolveDefault(fs.read(PROTOCOLS), '').then(parseNames),
	key,

	/*
	 * Totals that go on between two readings. nlbwmon books every 30 s; the
	 * usage feed (cortex-live) says what every key ("MAC number port") moved
	 * and how much of that is booked. What nlbwmon had when it was read, plus
	 * what a key moved, less what was booked then, is its total now.
	 */
	running: () => {
		const sums = new Map();		/* key -> [ down, up, booked down, booked up ] */
		let base = null, zeros = null;

		return {
			/* a message of the feed; true: nlbwmon has booked, read it again */
			add(m) {
				if (m.all) sums.clear();
				Object.entries(m.c).forEach(([ k, v ]) => sums.set(k, v));

				const again = m.all || m.zeros != zeros;

				zeros = m.zeros;
				/* other sums: what was read before has no place in them */
				if (m.all) base = null;
				return !!again;
			},
			/* rows { mac, proto, port, conns, rx, tx } just read from nlbwmon */
			read(rows) {
				base = { rows: new Map(rows.map((r) => [ `${r.mac} ${key(r.proto, r.port)}`, r ])), booked: new Map(Array.from(sums, ([ k, v ]) => [ k, [ v[2], v[3] ] ])) };
			},
			/* the rows now; null before the first reading */
			rows() {
				if (!base)
					return null;

				const out = new Map(base.rows);

				sums.forEach((v, k) => {
					const b = base.booked.get(k) || [ 0, 0 ], rx = v[0] - b[0], tx = v[1] - b[1], r = out.get(k);

					if (rx <= 0 && tx <= 0)
						return;
					if (r) {
						out.set(k, Object.assign({}, r, { rx: r.rx + Math.max(0, rx), tx: r.tx + Math.max(0, tx) }));
						return;
					}

					const [ mac, num, port ] = k.split(' ');

					out.set(k, { mac, proto: Object.keys(PNUM).find((n) => PNUM[n] == num) ?? num, port: +port, conns: 0, rx: Math.max(0, rx), tx: Math.max(0, tx) });
				});

				return Array.from(out.values());
			}
		};
	}
});
