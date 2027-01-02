// rpcd ucode plugin: object "cortex.crypt", the encrypted USB drives of Settings >
// Storage (cortex.crypt has the rules).
//
//   status                                     -> { available, drives, disks, job, pw_min, pw_max, name_max, name_re }
//   encrypt { device, size, name, password, auto }  erases the drive
//   unlock { uuid, password, auto }, lock { uuid }, password { uuid, password, new },
//   auto { uuid, on, password }, forget { uuid }
//                                              -> { ok } | { ok: false, error: a word }
//
// Each but status only begins: it takes seconds, and status says how it ended (job; null: not begun yet).
// Licensed to the public under the Apache License 2.0.
'use strict';

import { popen } from 'fs';
import * as crypt from 'cortex.crypt';

// the password goes through a pipe, and the service has it before this returns
function begin(what, a) {
	a = { ...a, what };
	delete a.ubus_rpc_session;

	const error = crypt.refused(a) ?? (crypt.job()?.state == 'running' ? 'running' : null);

	if (error)
		return { ok: false, error };

	crypt.begun();

	const p = popen(`{ ${crypt.PROGRAM} job <&3 >/dev/null 2>&1 & } 3<&0`, 'w'), text = sprintf('%J', a);
	const n = p?.write(text);

	p?.close();
	return n == length(text) ? { ok: true } : { ok: false, error: 'failed' };
}

const method = (what, args) => ({ args, call: (req) => begin(what, req.args) });

// nothing here has to outlive a call: rpcd may free this plugin while idle
global.rpcd_idle_unload = true;

return {
	'cortex.crypt': {
		status: { call: () => crypt.status() },
		encrypt: method('encrypt', { device: '', size: 0, name: '', password: '', auto: true }),
		unlock: method('unlock', { uuid: '', password: '', auto: true }),
		lock: method('lock', { uuid: '' }),
		password: method('password', { uuid: '', password: '', new: '' }),
		auto: method('auto', { uuid: '', on: true, password: '' }),
		forget: method('forget', { uuid: '' })
	}
};
