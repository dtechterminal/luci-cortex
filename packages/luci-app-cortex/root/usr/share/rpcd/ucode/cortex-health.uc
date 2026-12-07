// rpcd ucode plugin: object "cortex.health", the dashboard's health line.
//
//   status -> { wans: { iface: [ [ hour, ms | null ] ] }, now }
//       the hourly Cloudflare latency per WAN from /etc/cortex/health.log
//       (written by /usr/libexec/cortex-health): ms, or null when that WAN
//       was down; an hour with no line was not measured (router off).

'use strict';

import { readfile } from 'fs';

const methods = {
	status: {
		call: function() {
			const wans = {};

			for (let l in split(trim(readfile('/etc/cortex/health.log') ?? ''), '\n')) {
				const f = split(l, ' ');
				if (length(f) < 3 || !match(f[1], /^[A-Za-z0-9_]+$/))
					continue;
				push(wans[f[1]] ??= [], [ +f[0], f[2] == 'down' ? null : +f[2] ]);
			}

			return { wans, now: time() };
		}
	}
};

return { 'cortex.health': methods };
