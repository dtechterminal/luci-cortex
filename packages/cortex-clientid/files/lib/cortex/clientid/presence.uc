// Is a quiet LAN device still there? A lease says nothing about it, and a
// wired computer can be silent for longer than the bridge remembers it. But
// every IPv4 host answers an ARP request, also one whose firewall drops a ping.
// The collector asks those it has not heard for HEARD_S, once per round (the
// neighbour poll, every minute). A device that leaves ASKS of them without an
// answer is "silent": gone, switched off, or asleep without its network card.
// It is not asked any more then; it is back as soon as the bridge sees it.
'use strict';

import { u8, u16, ip4, ip4bytes, be16 } from 'cortex.clientid.wire';

export const HEARD_S = 300;  // as long as the bridge keeps an address
export const ASKS = 3;

export const ETH_P_ARP = 0x0806;

// Classic BPF on the network header: ARP replies only
export const BPF = [
	[ 0x28, 0, 0, 6 ],         // ldh [6]            operation
	[ 0x15, 0, 1, 2 ],         // jeq #2             reply, else drop
	[ 0x06, 0, 0, 64 ],        // accept
	[ 0x06, 0, 0, 0 ]          // drop
];

function macbytes(m) {
	return chr(...map(split(m, ':'), (h) => int(h, 16)));
}

// "Who has ip?", from our own MAC and address; null when one is not valid
export function request(mac, own, ip) {
	const from = ip4bytes(own), to = ip4bytes(ip);

	if (!from || !to || !match(mac ?? '', /^[0-9A-Fa-f]{2}(:[0-9A-Fa-f]{2}){5}$/))
		return null;

	return be16(1) + be16(0x0800) + chr(6, 4) + be16(1) + macbytes(mac) + from + macbytes('00:00:00:00:00:00') + to;
};

// The address an ARP reply speaks for, null for anything else. Not its MAC:
// a WiFi extender answers for the devices behind it with its own.
export function answer(p) {
	if (u16(p, 0) != 1 || u16(p, 2) != 0x0800 || u8(p, 4) != 6 || u8(p, 5) != 4 || u16(p, 6) != 2)
		return null;

	return ip4(p, 14);
};

// The device was heard at `at` (monotonic seconds). True when it was silent.
export function heard(r, at) {
	const was = !!r.silent;

	r.heard = max(r.heard ?? at, at);
	r.asked = 0;
	r.silent = false;

	return was;
};

// One round for a device with an address: 'ask' it now, 'silent' when it has
// just become so, null when there is nothing to do.
export function round(r, now) {
	if (r.silent || (r.heard != null && now - r.heard < HEARD_S))
		return null;

	if ((r.asked ?? 0) >= ASKS) {
		r.silent = true;

		return 'silent';
	}

	r.asked = (r.asked ?? 0) + 1;

	return 'ask';
};
