// rpcd ucode plugin: object "cortex.crypt", the encrypted USB drives of Settings >
// Storage (cortex.crypt has the rules).
//
//   status                                     -> { available, drives, disks, job, pw_min, pw_max, name_max, name_re }
//   encrypt { device, size, name, password, auto }  erases the drive. size in bytes, as a
//                                              text: rpcd takes no number over 2 GB for one
//   unlock { uuid, password, auto }, lock { uuid }, password { uuid, password, new },
//   auto { uuid, on, password }, forget { uuid }
//                                              -> { ok } | { ok: false, error: a word }
//
// Each but status only begins: it takes seconds, and status says how it ended (job; null: not begun yet).
// Licensed to the public under the Apache License 2.0.
'use strict';

import * as crypt from 'cortex.crypt';

function begin(what, a) {
	a = { ...a, what };
	delete a.ubus_rpc_session;

	const error = crypt.refused(a) ?? crypt.jobs.begin(a);

	return error ? { ok: false, error } : { ok: true };
}

const method = (what, args) => ({ args, call: (req) => begin(what, req.args) });

// nothing here has to outlive a call: rpcd may free this plugin while idle
global.rpcd_idle_unload = true;

return {
	'cortex.crypt': {
		status: { call: () => crypt.status() },
		encrypt: method('encrypt', { device: '', size: '', name: '', password: '', auto: true }),
		unlock: method('unlock', { uuid: '', password: '', auto: true }),
		lock: method('lock', { uuid: '' }),
		password: method('password', { uuid: '', password: '', new: '' }),
		auto: method('auto', { uuid: '', on: true, password: '' }),
		forget: method('forget', { uuid: '' })
	}
};
