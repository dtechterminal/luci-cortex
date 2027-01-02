// rpcd ucode plugin: object "cortex.usb", what the USB port is used for (cortex.usb
// has the rule).
//
//   status          -> { port, uses, wan, job, devices: [ { id, name, kind, offers, use, chosen,
//                      online, link, left, disks } ] }
//   use { id, use } -> { ok } | { ok: false, error: a word }. It only begins: status says how
//                      it ended (job; null: not begun yet)
// Licensed to the public under the Apache License 2.0.
'use strict';

import * as usb from 'cortex.usb';

// nothing here has to outlive a call: rpcd may free this plugin while idle
global.rpcd_idle_unload = true;

return {
	'cortex.usb': {
		status: { call: () => usb.status() },
		use: { args: { id: '', use: '' }, call: (req) => {
			const error = usb.jobs.begin({ id: req.args.id, use: req.args.use });

			return error ? { ok: false, error } : { ok: true };
		} }
	}
};
