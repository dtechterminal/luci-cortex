// cortex.ipsec: the site-to-site tunnels with IPsec (IKEv2) of Settings > VPN.
// Everything about them is here: names, choices, defaults, limits, what is
// wrong with one in words, and what strongSwan gets. cortex.ikev2 runs the
// daemon for these and for the VPN of phones and computers; this module starts
// nothing and only reads.
//
// A tunnel is a UCI interface <PREFIX><n> with proto PROTO. Its pre-shared key
// is never in UCI, which pages and reports read: UCI names a file in KEYDIR
// (option cortex_key), so a change of the key waits for Apply as all others do.
//
// Licensed to the public under the Apache License 2.0.

'use strict';

import { readfile } from 'fs';

export const PROTO = 'ipsec', PREFIX = 'ipsec', MAX = 16;
const NAME = /^ipsec[0-9]{1,3}$/, TAG = /^[0-9a-f]{16}$/;
// what a packet of an Internet line with PPPoE has left inside ESP in UDP over IPv6
export const MTU = 1380, MTU_MIN = 1280, MTU_MAX = 1438;
export const KEY_MIN = 8, KEY_MAX = 128;

/* What a person can choose, with strongSwan's words. DES, MD5, SHA-1 and groups
   under 14 are not there at all. chip: what the crypto engine of our routers
   (EIP-93) can do; whether this router has it, /proc/crypto says (chip()) */
export const ENC = [ [ 'aes128', 'AES-128' ], [ 'aes256', 'AES-256' ], [ 'aes128gcm16', 'AES-128-GCM' ], [ 'aes256gcm16', 'AES-256-GCM' ] ];
export const HASH = [ [ 'sha256', 'SHA-256' ], [ 'sha384', 'SHA-384' ], [ 'sha512', 'SHA-512' ] ];
export const DH = [ [ 'modp2048', '14 (2048 bit)' ], [ 'modp3072', '15 (3072 bit)' ], [ 'modp4096', '16 (4096 bit)' ], [ 'ecp256', '19 (ECP 256)' ],
	[ 'ecp384', '20 (ECP 384)' ], [ 'ecp521', '21 (ECP 521)' ], [ 'x25519', '31 (Curve25519)' ] ];
export const DEFAULTS = { ike_enc: 'aes256', ike_hash: 'sha256', ike_dh: 'modp2048', esp_enc: 'aes128', esp_hash: 'sha256', esp_dh: 'modp2048',
	ike_life: 28800, esp_life: 3600, dpd: 30, mtu: MTU };
export const LIFE_MIN = 300, LIFE_MAX = 86400, DPD_MIN = 5, DPD_MAX = 3600;

/* Automatic: every other maker's box has one of these. First what the engine
   does in one go, for the data with AES-128: it does 492 Mbit/s with that and
   366 with AES-256. Last in ESP: no new key exchange for the data's keys, as a
   difference there shows only hours later, when the keys are renewed */
const AUTO_IKE = [ 'aes256-sha256-modp2048-ecp256-x25519-modp3072-modp4096-ecp384', 'aes128-sha256-modp2048-ecp256-x25519-modp3072',
	'aes256-sha512-sha384-modp2048-ecp256-modp4096-ecp384', 'aes256gcm16-aes128gcm16-prfsha256-prfsha384-modp2048-ecp256-x25519-ecp384' ];
const AUTO_ESP = [ 'aes128-sha256-modp2048-ecp256-x25519-modp3072-modp4096-ecp384-modpnone', 'aes256-sha256-modp2048-ecp256-x25519-modp3072-modp4096-ecp384-modpnone',
	'aes256-sha512-sha384-modp2048-ecp256-modpnone', 'aes256gcm16-aes128gcm16-modp2048-ecp256-x25519-ecp384-modpnone' ];

const gcm = (e) => index(e, 'gcm') >= 0;
const has = (list, v) => length(filter(list, (x) => x[0] == v)) > 0;
export const words = (v) => type(v) == 'array' ? v : filter(split(v ?? '', /[ \t,]+/), length);

// --- networks ----------------------------------------------------------------

// { a: bytes, bits, text } of "192.0.2.0/24", "192.0.2.1" or "2001:db8::/48"; null when it is none
export function net(s) {
	const m = match(s ?? '', /^([0-9A-Fa-f:.]+)(\/([0-9]{1,3}))?$/), a = m && iptoarr(m[1]);

	if (!a)
		return null;

	const bits = m[3] != null ? +m[3] : length(a) * 8;

	if (bits > length(a) * 8)
		return null;
	for (let i = 0; i < length(a); i++) {
		const n = bits - 8 * i;

		a[i] &= n >= 8 ? 0xff : n <= 0 ? 0 : 0xff & (0xff << (8 - n));
	}
	return { a, bits, text: `${arrtoip(a)}/${bits}` };
};

// have they addresses in common?
export function overlap(x, y) {
	const bits = min(x.bits, y.bits);

	return length(x.a) == length(y.a) && net(`${arrtoip(x.a)}/${bits}`).text == net(`${arrtoip(y.a)}/${bits}`).text;
};

// --- the settings ------------------------------------------------------------

const number = (v, d, lo, hi) => match(v ?? '', /^[0-9]{1,6}$/) && +v >= lo && +v <= hi ? +v : d;

export function read(c) {
	const list = [];

	c.foreach('network', 'interface', (s) => {
		if (s.proto != PROTO || !match(s['.name'], NAME) || length(list) >= MAX)
			return;

		const t = { name: s['.name'], on: s.disabled != '1' && s.auto != '0', title: s.cortex_name ?? '', remote: s.cortex_remote ?? '', key: s.cortex_key ?? '',
			starts: s.cortex_start != '0', local_id: s.cortex_local_id ?? '', remote_id: s.cortex_remote_id ?? '',
			local: words(s.local_nets), remotes: words(s.remote_nets), nets: s.cortex_selectors ?? 'list', manual: s.cortex_manual == '1',
			dpd: s.cortex_dpd == '0' ? 0 : number(s.cortex_dpd, DEFAULTS.dpd, DPD_MIN, DPD_MAX), mtu: number(s.mtu, MTU, MTU_MIN, MTU_MAX) };

		for (let k in [ 'ike_life', 'esp_life' ])
			t[k] = number(s[`cortex_${k}`], DEFAULTS[k], LIFE_MIN, LIFE_MAX);
		for (let k, l in { ike_enc: ENC, ike_hash: HASH, ike_dh: DH, esp_enc: ENC, esp_hash: HASH, esp_dh: DH })
			t[k] = has(l, s[`cortex_${k}`]) || k == 'esp_dh' && s.cortex_esp_dh == 'none' ? s[`cortex_${k}`] : DEFAULTS[k];
		push(list, t);
	});
	return list;
};

// the interface's number is the tunnel's mark, next to the one of the devices' VPN
export function number_of(name) {
	return match(name ?? '', NAME) ? int(substr(name, length(PREFIX))) : null;
};

const HOST = /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/, HOST_MAX = 253;
const host = (v) => index(v, ':') >= 0 ? !!iptoarr(v) : length(v) <= HOST_MAX && !!match(v, HOST);
// the page checks with the same two (status)
export const ID_RE = '^[A-Za-z0-9._@:-]+$', ID_MAX = 128, KEY_RE = '^[!-~]([ -~]*[!-~])?$';
const is_id = (v) => length(v) <= ID_MAX && !!match(v, regexp(ID_RE));
// what the other side calls itself when nothing is said: the address or name we connect to
const remote_id = (t) => t.remote_id || t.remote;

/* What keeps a tunnel from being used: a word for the page, or null. others: the
   other tunnels; net: cortex.ikev2 around(), with own: [[network, name]];
   shared: the Internet side's IPv4 is a private one (CGNAT) */
export function problem(t, others, at, shared, key) {
	const l = map(t.local, net), r = map(t.remotes, net);

	if (!length(l) || !length(r) || length(filter([ ...l, ...r ], (x) => !x || x.bits < 8)))
		return 'nets';
	for (let x in r) {
		if (length(filter(l, (y) => overlap(x, y))))
			return 'overlap_self';
		if (length(filter(at?.own ?? [], (o) => overlap(x, net(o[0])))))
			return 'overlap_own';
	}
	if (t.remote != '' && !host(t.remote))
		return 'remote';
	// its own packets would go into the tunnel that they carry
	if (length(filter(r, (x) => { const a = net(t.remote); return a && overlap(x, a); })))
		return 'remote_inside';
	if (t.remote == '' && shared)
		return 'both_shared';
	if (!is_id(remote_id(t)))
		return 'remote_id';
	if (t.local_id != '' && !is_id(t.local_id) || t.local_id == '' && shared)
		return 'local_id';
	for (let o in others)
		if (o.name != t.name && o.on) {
			if (length(filter(map(o.remotes, net), (y) => y && length(filter(r, (x) => overlap(x, y))))))
				return 'overlap_other';
			if (lc(remote_id(o)) == lc(remote_id(t)))
				return 'same_id';
		}
	return match(t.key, TAG) && key ? null : 'key';
};

// --- what strongSwan gets ------------------------------------------------------

function proposals(t) {
	if (!t.manual)
		return { ike: join(',', AUTO_IKE), esp: join(',', AUTO_ESP) };
	return { ike: join('-', [ t.ike_enc, gcm(t.ike_enc) ? `prf${t.ike_hash}` : t.ike_hash, t.ike_dh ]),
		esp: join('-', filter([ t.esp_enc, gcm(t.esp_enc) ? null : t.esp_hash, t.esp_dh == 'none' ? null : t.esp_dh ], length)) };
}

/* The pairs of networks of each part of the tunnel. list: all in one, as IKEv2
   has it. pairs: one part for each pair, for boxes that take one network a side.
   any: everything, for boxes that only route; the routes say what goes in */
function selectors(t) {
	const l = map(t.local, (x) => net(x).text), r = map(t.remotes, (x) => net(x).text), six = (x) => index(x, ':') >= 0;

	if (t.nets == 'any')
		return [ [ [ '0.0.0.0/0', '::/0' ], [ '0.0.0.0/0', '::/0' ] ] ];
	if (t.nets != 'pairs')
		return [ [ l, r ] ];

	const all = [];

	for (let x in l)
		for (let y in r)
			if (six(x) == six(y))
				push(all, [ [ x ], [ y ] ]);
	return all;
}

export function children(t) {
	return map(selectors(t), (x, i) => i ? `${t.name}-${i}` : t.name);
};

// { connection, secret } for one tunnel without a problem; id: its mark
export function connection(t, id, key) {
	const p = proposals(t), starts = t.starts && t.remote != '';
	const names = children(t);
	const parts = map(selectors(t), (x, i) => `			${names[i]} {
				local_ts = ${join(',', x[0])}
				remote_ts = ${join(',', x[1])}
				esp_proposals = ${p.esp}
				if_id_in = ${id}
				if_id_out = ${id}
				rekey_time = ${t.esp_life}s
				start_action = ${starts ? 'start' : 'none'}
				dpd_action = clear
			}`);

	return {
		connection: `	${t.name} {
		version = 2
		remote_addrs = ${t.remote || '%any'}
		proposals = ${p.ike}
		unique = replace
		keyingtries = 0
		dpd_delay = ${t.dpd}s
		rekey_time = ${t.ike_life}s
		local {
			auth = psk${t.local_id ? `
			id = ${t.local_id}` : ''}
		}
		remote {
			auth = psk
			id = ${remote_id(t)}
		}
		children {
${join('\n', parts)}
		}
	}`,
		// in hex: whatever the key has in it, it is a key and nothing else
		secret: `	ike-${t.name} {
		id = ${remote_id(t)}
		secret = 0x${key}
	}` };
};

// --- what goes on ---------------------------------------------------------------

/* Why a tunnel does not come up, from the daemon's own messages: a word for the
   page (cortex/ipsec.js has the sentences) */
const WHY = [
	[ /unable to resolve /, 'name' ],
	[ /MAC mismatched|AUTHENTICATION_FAILED/, 'key' ],
	[ /no matching peer config found|IDr .* but require|constraint check failed/, 'id' ],
	[ /TS_UNACCEPTABLE|traffic selectors .*unacceptable|no acceptable traffic selectors|no matching CHILD_SA config/, 'nets' ],
	[ /NO_PROPOSAL_CHOSEN.*no CHILD_SA built|no acceptable proposal found/, 'esp' ],
	[ /NO_PROPOSAL_CHOSEN|received proposals unacceptable|INVALID_KE_PAYLOAD notify error/, 'ike' ],
	[ /giving up after|peer not responding|retransmit [2-9] of request/, 'silent' ]
];

export function why(text) {
	for (let w in WHY)
		if (match(text, w[0]))
			return w[1];
	return null;
};

/* The engine, and what of ENC and HASH it does in one go: { name, esp: [[enc,
   hash]] }; null for a router without one. */
export function chip() {
	const esp = [];
	let name = null;

	for (let p in split(readfile(getenv('IKEV2_CRYPTO') ?? '/proc/crypto') ?? '', '\n\n')) {
		const m = match(p, /driver[ \t]*:[ \t]*authenc\(hmac\((sha[0-9]+)-([a-z]+[0-9]*)\),cbc\(aes-([a-z]+[0-9]*)\)\)/);

		if (!m || m[2] != m[3] || m[2] in [ 'lib', 'generic', 'ce', 'neon', 'asm' ])
			continue;
		name = m[2] == 'eip93' ? 'EIP-93' : uc(m[2]);
		if (has(HASH, m[1]))
			push(esp, [ 'aes128', m[1] ], [ 'aes256', m[1] ]);
	}
	return name ? { name, esp } : null;
};
