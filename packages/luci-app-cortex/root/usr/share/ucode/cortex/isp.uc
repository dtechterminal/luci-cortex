// cortex.isp: the ISP lookup's files and rules, shared by the rpcd object
// cortex.isp (rpcd/ucode/cortex-isp.uc) and the helper that does the
// lookup (/usr/libexec/cortex-isp).
//
// Cache layout. This is a contract: the firmware's voice generator
// (g2425g-voice, voice-generate.uc) reads these files to choose codecs by
// provider, so the names and the JSON fields (asn, name) stay as they are.
//   /tmp/cortex/isp.json              the uplink's answer
//   /tmp/cortex/isp-<device>.json     another WAN's, looked up through it
//   /tmp/cortex/isp-@passed.json     a line that is passed on to another router (PASSED)
//   .running next to each: a lookup is under way (marker, removed at the end)
//   .attempt next to each: the key of the last attempt (its mtime: when)
//
// The ASN names: asn-names.tsv (built by tools/asn/gen-asn-names.py) and,
// for an AS that is not in it, the organisation shortened by short_name()
// with the word lists in asn-words.txt, the generator's own rules.
//
// Licensed to the public under the Apache License 2.0.
'use strict';

import { readfile } from 'fs';

export const DIR = '/tmp/cortex';

/* an answer is fresh for a day; a failed one is retried after 10 minutes,
   and so is an attempt for the same key */
export const MAX_AGE = 86400, RETRY = 600;

/* the helper gives up on the network after TIMEOUT seconds; a marker older
   than RUNNING belongs to a helper that died */
export const TIMEOUT = 10, RUNNING = 60;

export const NAMES = '/usr/share/cortex/asn-names.tsv', WORDS = '/usr/share/cortex/asn-words.txt';

/* the files of the uplink's lookup (no device) or of a WAN's */
export function paths(dev) {
	const base = dev ? `${DIR}/isp-${dev}` : `${DIR}/isp`;

	return { out: `${base}.json`, run: `${base}.running`, attempt: `${base}.attempt` };
}

/* A line that is passed on to another router (Passthrough): this router cannot
   ask through it, so who it belongs to is asked by its IPv6 prefix. Only its
   first 32 bits are used: the provider's part, the same for very many
   customers. "2001:db8:2:100::/56" -> "20010db8"; null for what is no address of
   the Internet. PASSED is no name that a device can have. */
export const PASSED = '@passed';

export function provider_part(prefix) {
	const a = iptoarr(split(prefix ?? '', '/')[0]);

	return length(a) == 16 && (a[0] & 0xe0) == 0x20 ? sprintf('%02x%02x%02x%02x', ...slice(a, 0, 4)) : null;
};

/* Team Cymru's names for DNS (TXT): who announces these addresses, and what an
   AS is called. part: provider_part() */
export const origin_name = (part) => match(part ?? '', /^[0-9a-f]{8}$/) ? `${join('.', reverse(split(part, '')))}.origin6.asn.cymru.com` : null;
export const as_name = (asn) => `AS${+asn}.asn.cymru.com`;

/* their answers, as nslookup prints them: "64496 64497 | 2001:db8::/32 | ZZ | ..." -> 64496;
   "64496 | ZZ | ... | EXAMPLE-AS - Example Net Ltd, ZZ" -> "Example Net Ltd" */
export function origin_asn(text) {
	return +(match(text ?? '', /"([0-9]+)[ 0-9]*\|/)?.[1] ?? 0) || null;
};

export function as_org(text) {
	const m = match(text ?? '', /"[0-9]+ *\|[^|"]*\|[^|"]*\|[^|"]*\| *([^"]+)"/);

	return m ? replace(replace(m[1], /, [A-Z][A-Z]$/, ''), /^([A-Z0-9-]+ - |[A-Z0-9]+-[A-Z0-9-]+ )/, '') : null;
};

/* the answers and attempt files that go when the lookup is turned off */
export const CLEAN = /^isp(-.*)?\.(json|attempt)$/;

/* asn-words.txt: "<list> word word ..." lines -> { tail: { word: true }, legal: { ... } },
   or null without the file */
export function asn_words(path) {
	const text = readfile(path ?? WORDS);

	if (text == null)
		return null;

	const out = { tail: {}, legal: {} };

	for (let l in split(text, '\n')) {
		const w = filter(split(trim(l), /[ \t]+/), length);

		if (length(w) > 1 && w[0] in out)
			for (let x in slice(w, 1))
				out[w[0]][lc(x)] = true;
	}

	return out;
}

const isupper = (x) => x == uc(x) && x != lc(x);

/* an AS organisation -> the brand, as gen-asn-names.py short() does it:
   "HATHWAY CABLE AND DATACOM LIMITED" -> "Hathway",
   "Bharti Airtel Ltd AS for GPRS Service" -> "Bharti Airtel".
   Without the word lists the organisation is returned as it is. */
export function short_name(org, words) {
	if (!words)
		return org ?? '';

	const all = filter(split(replace(org ?? '', /[.,()]/g, ' '), /[ \t\r\n]+/), length);
	const tail = (w) => length(w) > 1 && words.tail[lc(w[-1])];
	let w = [ ...all ];

	while (tail(w))
		pop(w);

	/* cut at the first legal-form word after the first word */
	for (let i = 1; i < length(w); i++)
		if (words.legal[lc(w[i])]) {
			w = slice(w, 0, i);
			break;
		}

	while (tail(w))
		pop(w);

	/* a lone acronym stays as written (IAXN); a lone short word takes the
	   next one back ("K" -> "K Net") */
	if (length(w) == 1 && !(isupper(w[0]) && length(w[0]) >= 2 && length(w[0]) <= 5) && length(w[0]) <= 4 && length(all) > 1)
		w = slice(all, 0, 2);
	if (length(w) == 1 && length(w[0]) <= 5)
		return w[0];

	return join(' ', map(w, (x) => isupper(x) && length(x) > 2 ? substr(x, 0, 1) + lc(substr(x, 1)) : x));
}
