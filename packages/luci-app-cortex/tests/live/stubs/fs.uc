'use strict';

import { world } from 'world';

const W = world(), F = W.files;

export function readfile(p) { return p in F ? F[p] : null; };
export function writefile(p, d) { F[p] = d; return length(d); };
export function rename(a, b) { F[b] = F[a]; delete F[a]; return true; };
export function unlink(p) { delete F[p]; return true; };
export function mkdir() { return true; };
export function access(p) { return length(filter(keys(F), (f) => f == p || index(f, p + '/') == 0)) > 0; };
export function stat(p) { return p in F ? { size: length(F[p]) } : null; };
export function popen() { return null; };
export function glob() { return []; };

export function lsdir(d) {
	const r = {};

	for (let p in F)
		if (index(p, d + '/') == 0)
			r[split(substr(p, length(d) + 1), '/')[0]] = true;

	return keys(r);
};

export function open(p) {
	if (p != '/dev/urandom') {
		let at = 0;

		return p in F ? { seek: (n) => { at = n; return true; }, read: (n) => substr(F[p], at, n), close: () => true } : null;
	}

	const first = W.ids = (W.ids ?? 0) + 1;

	return { read: (n) => substr(chr(first) + '\x02\x03\x04\x05\x06\x07\x08', 0, n), close: () => true };
};
