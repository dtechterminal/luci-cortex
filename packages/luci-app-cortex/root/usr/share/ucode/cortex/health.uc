// The hourly Internet health check under the dashboard chart, one place
// for the probe (/usr/libexec/cortex-health) and the rpcd plugin
// (cortex.health): the log, its line format and the probe target.
// LOG is in memory; once a day it goes to the flash (cortex.healthstore).
// LOG_OLD is where it was before: read as well while it has hours to show, and
// left alone, so that an older version finds it (keep.d, tests/health).
//
// A line: <start of the hour, epoch> <interface> <average ms | down>
'use strict';

export const LOG = '/var/run/cortex-health.log';
export const LOG_OLD = '/etc/cortex/health.log';
export const KEEP = 31 * 86400;

// whom each WAN pings, and how often per check; the dashboard names it
// from cortex.health status (target)
export const TARGET = { name: 'Cloudflare', host: '1.1.1.1', count: 5 };

// a WAN with addresses of its own, so it can ping: not one with proto
// none (Bridge mode, cortex/bridge.js and data.js BRIDGE_PROTO: a router
// behind this one dials the Internet, and an hourly "down" would be an
// outage that is not one) nor pppoept (passthrough, data.js
// PASSTHROUGH_PROTO: the address is the router's behind this one)
export function measurable(proto) {
	return proto != 'none' && proto != 'pppoept';
};

// a line that is passed on: nothing here can ping through it, but whether it is
// connected is known. A connected hour is written with 0 ms
export function passed(proto) {
	return proto == 'pppoept';
};

// the device of the default route (/proc/net/route, the lowest metric), or null
export function default_dev(text) {
	let best = null;

	for (let l in split(text ?? '', '\n')) {
		const f = split(trim(l), /\s+/);

		if (length(f) > 7 && f[1] == '00000000' && f[7] == '00000000' && (!best || +f[6] < best[1]))
			best = [ f[0], +f[6] ];
	}
	return best?.[0];
};

// a log line; ms null = down
export function format(hour, iface, ms) {
	return sprintf('%d %s %s', hour, iface, ms == null ? 'down' : sprintf('%.1f', ms));
};

// a log line -> [ hour, iface, ms | null ], or null when it is not one
export function parse(l) {
	const f = split(l ?? '', ' ');

	if (length(f) < 3 || !match(f[1], /^[A-Za-z0-9_]+$/))
		return null;

	return [ +f[0], f[1], f[2] == 'down' ? null : +f[2] ];
};
