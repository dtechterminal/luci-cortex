// Offline OUI vendor lookup.
//
// The firmware image holds three tables built from the IEEE registries (see
// tools/update-oui.py --tables): oui6.tsv, oui7.tsv and oui9.tsv for the
// MA-L, MA-M and MA-S/IAB prefixes, each line "<PREFIX>\t<vendor>", sorted.
// lookup() binary-searches them where they are. squashfs keeps them
// compressed, and what a lookup reads is page cache the kernel can drop, so
// no table is held in memory or copied to /tmp.
'use strict';

import * as fs from 'fs';
import { is_private_mac } from 'cortex.clientid.wire';

export const DIR = '/usr/share/cortex-clientid';
const LENS = [ 9, 7, 6 ];

function section_path(dir, l) {
	return sprintf('%s/oui%d.tsv', dir, l);
}

// Identifies the tables (their sizes and dates), or null when one is missing:
// vendors remembered from other tables are looked up again.
export function stamp(dir) {
	const out = [];

	for (let l in LENS) {
		const st = fs.stat(section_path(dir, l));

		if (!st)
			return null;

		push(out, sprintf('%d-%d', st.size, st.mtime));
	}

	return join('.', out);
};

// Exact match of a fixed-length key in a sorted "KEY\tvalue" file.
function search(path, keylen, k) {
	const f = fs.open(path, 'r');

	if (!f)
		return null;

	let lo = 0, hi = f.seek(0, 2) ? f.tell() : 0;

	while (hi - lo > 256) {
		const mid = lo + ((hi - lo) >> 1);

		f.seek(mid, 0);

		const buf = f.read(96) ?? '';
		const nl = index(buf, '\n');
		const cand = (nl >= 0) ? substr(buf, nl + 1, keylen) : '';

		if (length(cand) < keylen) {
			hi = mid;
			continue;
		}

		if (cand <= k)
			lo = mid + nl + 1;
		else
			hi = mid;
	}

	f.seek(lo, 0);

	const chunk = f.read(hi - lo + 128) ?? '';

	f.close();

	for (let line in split(chunk, '\n'))
		if (substr(line, 0, keylen) == k && substr(line, keylen, 1) == '\t')
			return substr(line, keylen + 1);

	return null;
}

// { vendor, source } for a MAC: source "oui", "private" (locally
// administered, i.e. randomised) or null when the prefix is unknown.
export function lookup(dir, mac) {
	const hex = uc(replace(mac ?? '', /[^0-9A-Fa-f]/g, ''));

	if (length(hex) != 12)
		return { vendor: null, source: null };

	if (is_private_mac(mac))
		return { vendor: null, source: 'private' };

	for (let l in LENS) {
		const v = search(section_path(dir, l), l, substr(hex, 0, l));

		if (v)
			return { vendor: v, source: 'oui' };
	}

	return { vendor: null, source: null };
};
