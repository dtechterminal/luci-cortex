// The hourly Internet health check under the dashboard chart, one place
// for the probe (/usr/libexec/cortex-health) and the rpcd plugin
// (cortex.health): the log file, its line format and the probe target.
// lib/upgrade/keep.d/luci-app-cortex keeps LOG (checked by tests/health).
//
// A line: <start of the hour, epoch> <interface> <average ms | down>
'use strict';

export const LOG = '/etc/cortex/health.log';

// whom each WAN pings, and how often per check; the dashboard names it
// from cortex.health status (target)
export const TARGET = { name: 'Cloudflare', host: '1.1.1.1', count: 5 };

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
