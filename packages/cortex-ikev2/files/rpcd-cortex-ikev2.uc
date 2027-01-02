// rpcd ucode plugin: object "cortex.ikev2", the IKEv2 VPN of Settings > VPN.
// The page stages the settings as UCI itself, so Apply and its rollback cover
// them; the keys and profiles of the devices come from here (cortex.ikev2).
//
//   status             -> { installed, running, ready, error, types, max, ports,
//                           server: what a profile made now connects to,
//                           shared: the Internet side's IPv4 is a private one,
//                           devices: { sid: { profile, making, made, since,
//                           from, rx, tx, cipher, address } },
//                         sites: { name: { problem, why, since, from, rx, tx, cipher } },
//                         ipsec: the choices and limits for a site-to-site tunnel }
//   make { sid, type } -> { ok, error? }  starts making a profile for a saved device
//   key { tag, key }   -> { ok, error? }  keeps a tunnel's pre-shared key. There
//                         is no way to read one
//   take { sid }       -> { profile }   the profile, once: it holds the key
'use strict';

import * as ikev2 from 'cortex.ikev2';

const methods = {
	status: { call: () => ikev2.status() },

	make: {
		args: { sid: '', type: '' },
		call: function(req) {
			const error = ikev2.make_later(req.args.sid, req.args.type);

			return error ? { ok: false, error } : { ok: true };
		}
	},

	key: {
		args: { tag: '', key: '' },
		call: function(req) {
			const error = ikev2.keep_key(req.args.tag, req.args.key);

			return error ? { ok: false, error } : { ok: true };
		}
	},

	take: { args: { sid: '' }, call: (req) => ({ profile: ikev2.take(req.args.sid) }) }
};

// nothing here has to outlive a call: rpcd may free this plugin while idle
global.rpcd_idle_unload = true;

return { 'cortex.ikev2': methods };
