// SPDX-License-Identifier: GPL-2.0-only
//
// cortex.report: redaction for the router's issue report. The report goes
// into a PUBLIC GitHub issue, so everything that identifies the owner, the
// line or a device is replaced by a numbered token before anyone sees it:
//
//   1. secret values (the redactor's list): every UCI option whose name is
//      sensitive (passwords, keys, user names, SSIDs, serials, host names...),
//      the GPON serial, DHCP client names. Replaced wherever they appear,
//      longest first, as <kind-N>.
//   2. patterns: MAC addresses, public and CGNAT IPv4, IPv6 (global ones keep
//      their first 32 bits, the provider's block; link-local and ULA lose
//      everything after the prefix), e-mail addresses, phone numbers
//      (+ and 7-15 digits, or the digit user part of a sip:/tel: URI),
//      GPON-serial-shaped tokens, base64 keys (WireGuard), SIP digest
//      credentials and password=/user arguments.
//   3. whole lines: DHCP lines (they name the LAN's clients).
//
// The same value always gets the same token within one report, so the
// report stays readable ("<v4-2> answered, then <v4-2> stopped").
'use strict';

/* UCI option names whose values are private */
export const SENSITIVE = regexp('^(password|passwd|pass|key|psk|sae_password|secret|token|' +
	'private_key|preshared_key|public_key|username|user|auth_user|ssid|serial|ploam_password|' +
	'hostname|macaddr|mac|lookup_host|endpoint_host|display_name|callerid_name|callerid_number|' +
	'identity|anonymous_identity|email|url|acs_url|connreq_username|connreq_password|' +
	'cr_username|cr_password|ca_cert|client_cert|priv_key|wpa_psk|key[0-9]|' +
	'domain|param_enc|param_opt|update_url|rpc_secret|clientid|vendorid|reqopts)$');

/* configs where "name" names a device (dhcp hosts, client aliases) */
export const NAME_IS_PRIVATE = [ 'dhcp', 'cortex-clientid', 'cortex' ];

/* values that are too generic to replace everywhere (they stay, masked only
 * in the UCI dump itself) */
const GENERIC = [ 'root', 'admin', 'user', 'guest', 'auto', 'none', 'true', 'false', 'lan',
	'wan', 'any', 'default', 'yes', 'no', 'on', 'off', 'disabled', 'enabled', 'OpenWrt',
	'openwrt', 'G-2425G', 'nokia', 'Nokia', 'udp', 'tcp', 'tls' ];

/* public resolvers stay: they say which DNS was used, not who asked */
const PUBLIC_OK = [ '8.8.8.8', '8.8.4.4', '1.1.1.1', '1.0.0.1', '9.9.9.9', '149.112.112.112',
	'208.67.222.222', '208.67.220.220' ];

export function sensitive_option(config, opt) {
	/* the SIP domain is the provider's, like the registrar (not private) */
	if (config == 'g2425g-voice' && opt == 'domain') return false;
	if (match(opt, SENSITIVE)) return true;
	if (opt == 'name' && (config in NAME_IS_PRIVATE)) return true;
	/* g2425g-voice: the account's user part is the phone number */
	if (config == 'g2425g-voice' && opt in [ 'user', 'auth_user', 'username', 'contact_user' ]) return true;
	return false;
}

function ipv4_kind(s) {
	let o = map(split(s, '.'), (x) => +x);

	if (length(o) != 4) return null;
	for (let i = 0; i < 4; i++) {
		let p = split(s, '.')[i];
		if (o[i] > 255 || length(p) > 3 || (length(p) > 1 && substr(p, 0, 1) == '0')) return null;
	}
	if (o[0] == 10 || o[0] == 127 || o[0] == 0 || o[0] >= 224) return 'keep';
	if (o[0] == 172 && o[1] >= 16 && o[1] <= 31) return 'keep';
	if (o[0] == 192 && o[1] == 168) return 'keep';
	if (o[0] == 169 && o[1] == 254) return 'keep';
	/* documentation ranges */
	if ((o[0] == 192 && o[1] == 0 && o[2] == 2) || (o[0] == 198 && o[1] == 51 && o[2] == 100) ||
	    (o[0] == 203 && o[1] == 0 && o[2] == 113)) return 'keep';
	if (s in PUBLIC_OK) return 'keep';
	/* CGNAT: per subscriber, inside the provider */
	if (o[0] == 100 && o[1] >= 64 && o[1] <= 127) return 'cgnat';
	if (o[0] == 255) return 'keep';
	return 'public';
}

/* [ 8 groups as numbers ] of an IPv6 address, or null */
function ipv6_groups(s) {
	let extra = [];
	let t = match(s, /^(.*:)([0-9]{1,3}(\.[0-9]{1,3}){3})$/);

	if (t) {
		/* trailing dotted quad: the last two groups */
		if (ipv4_kind(t[2]) == null) return null;
		let o = map(split(t[2], '.'), (x) => +x);
		extra = [ o[0] * 256 + o[1], o[2] * 256 + o[3] ];
		s = (substr(t[1], -2) == '::') ? t[1] : substr(t[1], 0, -1);
	}

	let parse = function(h) {
		let out = [];

		if (h == '') return out;
		for (let g in split(h, ':')) {
			if (!match(g, /^[0-9A-Fa-f]{1,4}$/)) return null;
			push(out, hex(g));
		}
		return out;
	};

	let halves = split(s, '::');
	let want = 8 - length(extra);

	if (length(halves) > 2) return null;

	let a = parse(halves[0]);

	if (a == null) return null;
	if (length(halves) == 1)
		return (length(a) == want) ? [ ...a, ...extra ] : null;

	let b = parse(halves[1]);

	if (b == null || length(a) + length(b) >= want) return null;

	let mid = [];
	for (let i = length(a) + length(b); i < want; i++) push(mid, 0);

	return [ ...a, ...mid, ...b, ...extra ];
}

export function ipv6_kind(s) {
	let g = ipv6_groups(s);

	if (g == null) return null;

	let zero = true;
	for (let i = 0; i < 7; i++) if (g[i] != 0) zero = false;
	if (zero && (g[7] == 0 || g[7] == 1)) return 'keep';	/* :: and ::1 */
	if (g[0] == 0x2001 && g[1] == 0x0db8) return 'keep';	/* documentation */
	if ((g[0] & 0xff00) == 0xff00) return 'keep';		/* multicast */
	if ((g[0] & 0xffc0) == 0xfe80) return 'link';
	if ((g[0] & 0xfe00) == 0xfc00) return 'ula';
	if (g[0] == 0 && g[1] == 0 && g[2] == 0 && g[3] == 0 && g[4] == 0 && g[5] == 0xffff) return 'mapped';
	return 'global';
}

/*
 * redactor(secrets) -> { text(s) -> s, counts }
 *   secrets: [ [ value, kind ], ... ]; short and generic values are skipped
 */
export function redactor(secrets) {
	let ids = {}, counts = {}, next = {};
	let list = [];

	let token = (kind, value) => {
		let k = `${kind}\x01${value}`;

		if (!ids[k]) {
			next[kind] = (next[kind] ?? 0) + 1;
			ids[k] = `<${kind}-${next[kind]}>`;
		}
		counts[kind] = (counts[kind] ?? 0) + 1;
		return ids[k];
	};

	let seen = {};

	/* list entries: [ needle, kind, the value the token is keyed on ] */
	let add = (v, kind, key) => {
		if (length(v) < 4 || v in GENERIC || seen[v]) return;
		seen[v] = true;
		push(list, [ v, kind, key ?? v ]);
	};

	for (let s in secrets ?? []) {
		let v = trim('' + (s[0] ?? ''));
		let kind = s[1] ?? 'secret';
		let at = index(v, '@');

		/* user@domain (a SIP auth user): only the user part is private, the
		 * provider's domain stays readable */
		if (at > 0 && kind != 'secret' && kind != 'email' && match(substr(v, at + 1), /^[A-Za-z0-9.-]+$/))
			v = substr(v, 0, at);

		/* a phone number: one token for it with and without its +, the same
		 * one the phone pattern below gives */
		if (kind != 'secret' && match(v, /^\+?[0-9]{6,15}$/)) {
			let digits = ltrim(v, '+');

			add('+' + digits, 'phone', digits);
			add(digits, 'phone', digits);
			continue;
		}
		add(v, kind);
	}
	/* longest first, so a value inside another one does not split it */
	list = sort(list, (x, y) => length(y[0]) - length(x[0]));

	let literal = (s, needle, rep) => {
		let out = '', i, from = 0;

		while ((i = index(substr(s, from), needle)) >= 0) {
			out += substr(s, from, i) + rep;
			from += i + length(needle);
		}
		return out + substr(s, from);
	};

	let line_rules = function(l) {
		/* SIP digest credentials */
		l = replace(l, /^((Proxy-)?Authorization:).*$/i, (m, h) => `${h} <redacted>`);
		l = replace(l, /((username|response|cnonce|opaque)=")[^"]*"/g, (m, h) => `${h}<redacted>"`);
		/* pppd/netifd arguments, key=value secrets */
		l = replace(l, /((^|[^A-Za-z_])(password|passwd|secret|psk|key_password)( |=|: )("[^"]*"|'[^']*'|[^ ,;]+))/gi,
			(m, all, pre, name, sep) => `${pre}${name}${sep}<redacted>`);
		l = replace(l, /((^|[ ])user ("[^"]*"|'[^']*'|[^ ]+))/g, (m, all, pre) => `${pre}user <redacted>`);
		return l;
	};

	let text = function(s) {
		s = '' + (s ?? '');

		/* 3. lines that name LAN clients */
		s = join('\n', filter(split(s, '\n'), (l) =>
			!match(l, /dnsmasq-dhcp|DHCPACK|DHCPREQUEST|DHCPOFFER|DHCPDISCOVER|DHCPINFORM|DHCPRELEASE/)));

		/* 1. known values */
		for (let e in list)
			if (index(s, e[0]) >= 0)
				s = literal(s, e[0], token(e[1], e[2]));

		/* 2. patterns */
		s = join('\n', map(split(s, '\n'), line_rules));

		s = replace(s, /[0-9A-Fa-f]{2}([:-][0-9A-Fa-f]{2}){5}/g, (m) => token('mac', lc(replace(m, '-', ':'))));

		s = replace(s, /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, function(m) {
			let at = index(m, '@');
			let localpart = substr(m, 0, at);

			/* sip:<num>@domain: the user part is handled as a phone number */
			if (match(localpart, /^\+?[0-9]{6,15}$/))
				return token('phone', ltrim(localpart, '+')) + substr(m, at);
			return token('email', lc(m));
		});

		s = replace(s, /\+[0-9]{7,15}/g, (m) => token('phone', substr(m, 1)));
		s = replace(s, /((sips?|tel):)([0-9]{6,15})/g, (m, scheme, x, num) => scheme + token('phone', num));
		/* bare numbers of other people in the phone's call trace: a SIP
		 * display name ("5550100000" <sip:...>) */
		s = replace(s, /"([0-9]{6,15})"/g, (m, num) => '"' + token('phone', num) + '"');

		/* GPON serial: 4 letters (vendor) + 8 hex digits */
		s = replace(s, /(^|[^A-Za-z0-9])([A-Z]{4}[0-9A-Fa-f]{8})($|[^A-Za-z0-9])/g,
			(m, a, ser, b) => a + token('gpon-serial', ser) + b);

		/* SSH key fingerprints (dropbear's log: whose key logged in) */
		s = replace(s, /(SHA256:)([A-Za-z0-9+\/]{43})/g, (m, pre, fp) => pre + token('ssh-key', fp));
		s = replace(s, /(MD5:)?([0-9a-f]{2}:){15}[0-9a-f]{2}/g, (m) => token('ssh-key', m));

		/* WireGuard and other base64 keys */
		s = replace(s, /[A-Za-z0-9+\/]{42,43}=/g, (m) => token('key', m));

		/* IPv6 (before IPv4: v4-mapped and trailing dotted quads) */
		s = replace(s, /[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*/g, function(m) {
			/* trim what cannot end an address, e.g. "addr:port." in prose */
			let core = m, tail = '';
			while (length(core) && substr(core, -1) == '.') { core = substr(core, 0, -1); tail = '.' + tail; }

			let k = ipv6_kind(core);

			if (k == null || k == 'keep') return m;

			let g = split(core, ':');

			if (k == 'global')
				return `${lc(g[0])}:${lc(g[1] ?? '')}:${token('v6', lc(core))}` + tail;
			if (k == 'link')
				return `fe80::${token('ll', lc(core))}` + tail;
			if (k == 'ula')
				return token('ula', lc(core)) + tail;
			return token('v6', lc(core)) + tail;
		});

		/* "version 3.1.0.4", "v1.2.3.4": versions, not addresses */
		s = replace(s, /([Vv]ersion[ :=]+|[Vv])?([0-9][0-9.]*[0-9])/g, function(m, pre, ip) {
			let k = pre ? null : ipv4_kind(ip);

			if (k == null || k == 'keep') return m;
			return token(k == 'cgnat' ? 'cgnat' : 'v4', ip);
		});

		return s;
	};

	return { text, counts };
}

/* the UCI dump with sensitive options masked: lines "config.section.option='value'" */
export function uci_dump(c, configs) {
	let out = [];

	for (let conf in configs) {
		if (!c.load(conf)) continue;
		c.foreach(conf, null, function(s) {
			let sec = s['.anonymous'] ? `@${s['.type']}[${s['.index']}]` : s['.name'];

			push(out, `${conf}.${sec}=${s['.type']}`);
			for (let k in sort(keys(s))) {
				if (substr(k, 0, 1) == '.') continue;

				let v = s[k];
				let masked = sensitive_option(conf, k);
				let show = (x) => masked ? (x == '' ? "''" : `'<redacted>'`) : `'${x}'`;

				if (type(v) == 'array')
					push(out, `${conf}.${sec}.${k}=${join(' ', map(v, show))}`);
				else
					push(out, `${conf}.${sec}.${k}=${show(v)}`);
			}
		});
	}

	return join('\n', out) + '\n';
}

/* [ [ value, kind ] ] from every sensitive UCI option */
export function uci_secrets(c, configs) {
	let out = [];

	for (let conf in configs) {
		if (!c.load(conf)) continue;
		c.foreach(conf, null, function(s) {
			for (let k, v in s) {
				if (substr(k, 0, 1) == '.' || !sensitive_option(conf, k)) continue;

				let kind = match(k, /pass|key|psk|secret|token|cert/) ? 'secret' :
					(k == 'ssid' ? 'ssid' : (k in [ 'mac', 'macaddr' ] ? 'mac' :
					(k == 'hostname' || k == 'name' ? 'name' : (k == 'serial' ? 'gpon-serial' : 'id'))));

				for (let x in (type(v) == 'array' ? v : [ v ]))
					push(out, [ x, kind ]);
			}
		});
	}

	return out;
}
