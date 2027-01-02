// What luci.http takes from the C library of this name, for a sign-in form.
export const ENCODE_IF_NEEDED = 1, ENCODE_FULL = 2, DECODE_IF_NEEDED = 1, DECODE_PLUS = 2;

export function urlencode(s) { return replace(s, /[^A-Za-z0-9_.~-]/g, (c) => sprintf('%%%02X', ord(c))); };
export function urldecode(s, how) { return replace(how & DECODE_PLUS ? replace(s, /\+/g, ' ') : s, /%([0-9a-fA-F]{2})/g, (m, h) => chr(hex(h))); };

export function urlencoded_parser(cb) {
	let text = '', p;

	p = { TUPLE: 1, NAME: 2, VALUE: 3, ERROR: 4, parse: (chunk) => {
		if (chunk != null) { text += chunk; return true; }
		for (let pair in filter(split(text, '&'), length)) {
			const kv = split(pair, '=', 2);
			cb(p.TUPLE, null, 0);
			cb(p.NAME, kv[0], length(kv[0]));
			cb(p.VALUE, kv[1] ?? '', length(kv[1] ?? ''));
		}
		return true;
	} };
	return p;
};
export function multipart_parser() { die('no multipart here'); };

// a header's value (name: null) or one of its attributes
export function header_attribute(h, name) {
	const parts = map(split(h ?? '', ';'), (s) => trim(s));
	if (name == null) return parts[0];
	for (let p in slice(parts, 1)) if (index(p, name + '=') == 0) return trim(substr(p, length(name) + 1), '"');
	return null;
};
