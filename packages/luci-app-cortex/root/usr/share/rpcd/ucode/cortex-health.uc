// rpcd ucode plugin: object "cortex.health", the dashboard's health line.
//
//   status -> { wans: { iface: [ [ hour, ms | null ] ] }, now, target }
//       the hourly latency per WAN to the health target (target: its
//       name) from the log of /usr/libexec/cortex-health (cortex.health):
//       ms, or null when that WAN was down; an hour with no line was not
//       measured (router off).

'use strict';

import { readfile, stat } from 'fs';
import { LOG, TARGET, parse } from 'cortex.health';

const methods = {
	status: {
		call: function() {
			const wans = {};

			/* after a start, before the first check */
			if (!stat(LOG)) system([ '/usr/libexec/cortex-health', '--load' ], 5000);

			for (let l in split(trim(readfile(LOG) ?? ''), '\n')) {
				const f = parse(l);
				if (f)
					push(wans[f[1]] ??= [], [ f[0], f[2] ]);
			}

			return { wans, now: time(), target: TARGET.name };
		}
	}
};

// nothing here has to outlive a call: rpcd may free this plugin while idle
global.rpcd_idle_unload = true;

return { 'cortex.health': methods };
