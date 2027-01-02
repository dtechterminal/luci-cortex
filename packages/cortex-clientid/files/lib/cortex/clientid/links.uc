// How sound the link of each network port was in the last 24 hours, in RAM:
// damaged packets that came in, and how often the link went down, per hour.
//
// sample() takes the kernel's counters once a minute. A port takes about 2 KB.
// Nothing is written to flash.
//
//   const l = create();
//   sample(l, now, read());
//   query(l) -> { lan1: { since, packets, errors, downs, total, up, cable, link, score } }
//     since: when the counting began, at most 24 hours ago
//     total: damaged packets since the router started
//     up: when the link came up, null when that was before the counting
//     cable, link: 0 (as it should be) to 100; score: the worse of the two
'use strict';

import * as fs from 'fs';

export const EVERY = 60;	// s between two samples
const HOUR = 3600, HOURS = 24, PORTS = 16;
const NET = '/sys/class/net';

const FEW = 10;			// damaged packets in a day that say nothing yet
// A link that went down so often in a day has at least this score, and each time
// more adds the third number. The page's words begin at 20, 40 and 60: up to 4
// times is what a computer does that sleeps, from 20 on it is poor.
const DOWNS = [ [ 20, 60, 2 ], [ 10, 40, 2 ], [ 5, 20, 4 ] ];

// The switch of these routers counts damaged packets as rx_crc_errors only,
// other drivers put them into rx_errors, too.
const COUNTERS = {
	packets: [ 'statistics/rx_packets' ], errors: [ 'statistics/rx_errors', 'statistics/rx_crc_errors' ],
	downs: [ 'carrier_down_count' ], ups: [ 'carrier_up_count' ]
};

// the counters of all sockets: what has a device behind it and is no WiFi
export function read(root) {
	const out = {}, net = `${root ?? ''}${NET}`;

	for (let dev in fs.lsdir(net) ?? []) {
		if (!fs.access(`${net}/${dev}/device`) || fs.access(`${net}/${dev}/phy80211`))
			continue;
		if (length(out) >= PORTS)
			break;
		out[dev] = {};
		for (let k, files in COUNTERS)
			out[dev][k] = max(...map(files, (f) => +(trim(fs.readfile(`${net}/${dev}/${f}`) ?? '') || 0)));
	}

	return out;
};

export function create() {
	return { ports: {}, last: null };
};

// how much a counter went on; one that is lower than before began anew
const more = (now, was) => now >= was ? now - was : now;

export function sample(l, now, ports) {
	const hour = int(now / HOUR);

	// the clock was set back: what is there has no place any more
	if (l.last != null && hour < int(l.last / HOUR))
		l.ports = {};
	l.last = now;

	for (let dev, c in ports) {
		const p = l.ports[dev] ??= { since: now, up: null, hours: [], was: c };
		let h = p.hours[length(p.hours) - 1];

		if (h?.hour != hour) {
			h = { hour, packets: 0, errors: 0, downs: 0 };
			push(p.hours, h);
			p.hours = filter(p.hours, (x) => x.hour > hour - HOURS);
		}
		for (let k in [ 'packets', 'errors', 'downs' ])
			h[k] += more(c[k], p.was[k]);
		if (c.ups != p.was.ups)
			p.up = now;
		p.was = c;
	}

	for (let dev in keys(l.ports))
		if (!ports[dev])
			delete l.ports[dev];
};

// One damaged packet in a million is what a good cable may have; each time ten
// times more adds 20.
function cable(errors, packets) {
	let m = errors * 1000000.0 / max(1, errors + packets), n = 0;

	if (errors < FEW || m < 1)
		return 0;
	for (; m >= 10; m /= 10)
		n += 20;

	return min(100, int(n + 20 * (m - 1) / 9 + 0.5));
}

function stability(downs) {
	for (let d in DOWNS)
		if (downs >= d[0])
			return min(100, d[1] + (downs - d[0]) * d[2]);

	return 0;
}

export function query(l) {
	const out = {};

	for (let dev, p in l.ports) {
		const s = { since: max(p.since, (int(l.last / HOUR) - HOURS + 1) * HOUR), packets: 0, errors: 0, downs: 0, total: p.was.errors, up: p.up };

		for (let h in p.hours)
			for (let k in [ 'packets', 'errors', 'downs' ])
				s[k] += h[k];
		s.cable = cable(s.errors, s.packets);
		s.link = stability(s.downs);
		s.score = max(s.cable, s.link);
		out[dev] = s;
	}

	return out;
};
