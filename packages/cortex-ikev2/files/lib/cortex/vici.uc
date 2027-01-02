// cortex.vici: listens to strongSwan's daemon on its own socket (VICI), for the
// messages that say why a tunnel does not come up. Only that: settings and
// commands go through swanctl.
//
// A packet is its length (4 bytes), a kind (1 byte), a name and a message:
// https://github.com/strongswan/strongswan/blob/master/src/libcharon/plugins/vici/README.md
//
// Licensed to the public under the Apache License 2.0.

'use strict';

import * as socket from 'socket';

const REGISTER = 3, CONFIRM = 5, EVENT = 7;
const LIMIT = 512 * 1024;	// strongSwan's own

const int16 = (s, i) => ord(s, i) * 256 + ord(s, i + 1);

// the keys and values of a message's first level; sections and lists are passed over
export function parse(s) {
	const r = {};
	let i = 0, depth = 0;

	while (i < length(s)) {
		const kind = ord(s, i++);

		if (kind == 2 || kind == 6) {
			depth--;
			continue;
		}
		if (kind == 5) {
			i += 2 + int16(s, i);
			continue;
		}
		if (!(kind in [ 1, 3, 4 ]))
			break;

		const n = ord(s, i), name = substr(s, i + 1, n);

		i += 1 + n;
		if (kind != 3) {
			depth++;
			continue;
		}

		const v = int16(s, i);

		if (!depth)
			r[name] = substr(s, i + 2, v);
		i += 2 + v;
	}
	return r;
};

// calls got(message) for each event of this name and tick() every few seconds; returns when the daemon is gone
export function listen(path, name, got, tick) {
	const s = socket.create(socket.AF_UNIX, socket.SOCK_STREAM);

	if (!s?.connect({ family: socket.AF_UNIX, path }))
		return false;

	const body = chr(REGISTER, length(name)) + name;
	let all = '';

	s.send(chr(0, 0, 0, length(body)) + body);
	while (true) {
		const ready = socket.poll(2000, [ s, socket.POLLIN ]);

		if (ready?.[0]?.[1]) {
			const part = s.recv(65536);

			if (!length(part))
				break;
			all += part;
		}
		while (length(all) >= 4) {
			const n = int16(all, 0) * 65536 + int16(all, 2);

			if (n < 1 || n > LIMIT)
				return false;
			if (length(all) < 4 + n)
				break;

			const kind = ord(all, 4), k = ord(all, 5);

			if (kind == EVENT)
				got(parse(substr(all, 6 + k, n - 2 - k)));
			else if (kind != CONFIRM)
				return false;
			all = substr(all, 4 + n);
		}
		tick();
	}
	s.close();
	return true;
};
