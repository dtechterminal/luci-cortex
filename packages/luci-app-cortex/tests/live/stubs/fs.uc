'use strict';

import { world } from 'world';

const F = world().files;

export function readfile(p) { return p in F ? F[p] : null; };
export function writefile(p, d) { F[p] = d; return length(d); };
export function rename(a, b) { F[b] = F[a]; delete F[a]; return true; };
export function unlink(p) { delete F[p]; return true; };
export function mkdir() { return true; };
export function access() { return false; };
export function stat() { return null; };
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
	return p == '/dev/urandom' ? { read: (n) => substr('\x01\x02\x03\x04\x05\x06\x07\x08', 0, n), close: () => true } : null;
};
