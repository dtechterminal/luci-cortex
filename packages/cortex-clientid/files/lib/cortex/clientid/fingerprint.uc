// Device fingerprints in the UniFi Network format: map a client to a
// device id of Ubiquiti's public device list, so a browser can show the
// product image from static.ui.com the way the UniFi Network app does.
//
// Nothing of that list ships with the firmware. The collector downloads it
// (at most once a day, into /tmp) from Ubiquiti's own URL; build() turns
// it into a compact index there, and match() runs in a short-lived child
// process (it costs a few MB and about a second), so the daemon itself
// only keeps the answers. Icons are loaded by the browser straight from
// Ubiquiti's server; the router never fetches them.
//
// The index is one gzip'd text file in RAM, which the icon picker searches
// too, a piece at a time, so neither it nor rpcd holds the list:
//   V <id> <name>
//   D <id> <vendor id> <group> <icon> <name> <vendor> <search key>
// TAB separated, vendors first, devices sorted by name. <vendor> is empty for
// the list's "Others". The search key is every word of the name and the
// vendor, each after a space.
//
// Format of devicelist.json (source 0 of the UniFi app):
//   { dev_ids: { "<id>": { name, vendor_id, family_id, dev_type_id, ... } },
//     vendor_ids: { "<id>": "<name>" }, family_ids: {...}, dev_type_ids: {...} }
// Icons: https://static.ui.com/fingerprint/0/<dev_id>_<n>x<n>.png and
// .../0/vendors/<vendor_id>_<n>x<n>.png, n = 25, 51, 101, 129 or 257.
//
// The catalog contains product data and image IDs. Cortex matches it to
// the class, OS, brand and model inferred from locally collected evidence.
'use strict';

import * as fs from 'fs';
import { brand_name, icon_for } from 'cortex.clientid.classify';

// the device image server (cortex/data.js FP_CDN in the UI, checked by the tests)
export const CDN = 'https://static.ui.com/fingerprint/0/';
export const URL = CDN + 'devicelist.json';
export const MAX_BYTES = 16 * 1024 * 1024;
const MAGIC = '#cortex-fp 2';

/* ------------------------------------------------------------ text */

// Lower case alphanumeric tokens; "S8+" -> s8 plus, "Valve's" -> valves,
// "Theatre" -> theater.
export function tokens(s) {
	s = lc(s ?? '');
	s = replace(s, /\+/g, ' plus ');
	s = replace(s, /['’]/g, '');

	const t = filter(split(s, /[^a-z0-9]+/), length);

	for (let i = 0; i < length(t); i++) {
		if (t[i] == 'theatre') t[i] = 'theater';
		else if (t[i] == 'generation') t[i] = 'gen';
	}

	return t;
};

export function key(s) {
	return join(' ', tokens(s));
};

function has_digit(t) {
	return match(t, /[0-9]/) != null;
}

// Words that say little about which product it is: an extra one in a
// candidate's name costs little.
const SOFT = {};

for (let w in [ 'gen', '1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th', 'series', 'edition', 'wifi', 'wi', 'fi',
                'smart', 'device', 'devices', '5g', '4g', 'lte', 'speaker', 'speakers', 'inch', 'the', 'and', 'with', 'model',
                'smarttv', 'tv', 'phone', 'smartphone', 'tablet', 'tab', 'laptop', 'pc', 'desktop', 'printer', 'camera',
                'watch', 'router', 'plug', 'bulb', 'nas', 'console', 'server', 'wireless', 'new', 'version' ])
	SOFT[w] = true;

// Company name noise, for matching vendor names.
const CORP = {};

for (let w in [ 'inc', 'corp', 'corporation', 'co', 'ltd', 'llc', 'gmbh', 'group', 'technologies', 'technology',
                'electronics', 'electronic', 'international', 'holdings', 'communications', 'company', 'limited',
                'sa', 'ag', 'plc', 'the', 'kg', 'bv', 'ab', 'oy', 'as', 'spa', 'srl', 'pte', 'pty' ])
	CORP[w] = true;

function vendor_tokens(name) {
	return filter(tokens(name), (t) => !CORP[t]);
}

/* ------------------------------------------------------------ classes */

// UniFi family / device type name -> class group, first hit wins.
const FAMILY = [
	[ [ 'voip', 'video phone', 'video conferencing' ], 'iot' ],
	[ [ 'watch', 'wearable' ], 'watch' ],
	[ [ 'tablet', 'ebook' ], 'handheld' ],
	[ [ 'smartphone', 'handheld', 'android device', 'apple ios', 'phone', 'pda' ], 'handheld' ],
	[ [ 'desktop', 'laptop', 'computer', 'thin client', 'workstation', 'motherboard', 'virtual machine', 'nas', 'storage', 'server' ], 'computer' ],
	[ [ 'smarttv', 'smart tv', 'iptv', 'projector', 'multimedia', 'set-top', 'speaker', 'soundbar', 'audio', 'av receiver', 'radio' ], 'media' ],
	[ [ 'game console', 'gaming' ], 'console' ],
	[ [ 'printer', 'scanner' ], 'printer' ],
	[ [ 'camera', 'dvr', 'video recorder', 'doorbell' ], 'camera' ],
	[ [ 'router', 'access point', 'switch', 'wireless', 'network', 'firewall', 'gateway', 'antenna', 'controller' ], 'network' ]
];

function family_group(fam, typ) {
	for (let n in [ lc(fam ?? ''), lc(typ ?? '') ])
		for (let r in FAMILY)
			for (let k in r[0])
				if (length(n) && index(n, k) >= 0)
					return r[1];

	return 'iot';
}

// cortex-clientid class -> group (the icon picker's categories; the UI
// mirrors it as cortex/data.js CLASS_GROUP, checked by the tests)
export const GROUP = {
	phone: 'handheld', tablet: 'handheld', watch: 'watch', laptop: 'computer', desktop: 'computer', server: 'computer',
	tv: 'media', streaming: 'media', speaker: 'media', console: 'console', printer: 'printer', camera: 'camera',
	network: 'network', iot: 'iot'
};

const PICKER_ICON = {
	handheld: 'phone', computer: 'desktop', watch: 'watch', media: 'tv',
	console: 'console', printer: 'printer', camera: 'camera', network: 'network', iot: 'iot'
};

// the picker's glyph of a device: its group's, or a closer one by name
function picker_icon(grp, t) {
	const has = (words) => length(filter(words, (w) => index(t, w) >= 0)) > 0;

	if (grp == 'handheld' && has([ 'tablet', 'ipad', 'tab' ]))
		return 'tablet';

	if (grp == 'computer' && has([ 'laptop', 'macbook', 'notebook' ]))
		return 'laptop';

	return PICKER_ICON[grp];
}

/* ------------------------------------------------------------ build */

function clean(s, n) {
	if (type(s) != 'string')
		return null;

	s = trim(replace(s, /[[:cntrl:]]+/g, ' '));

	return length(s) ? substr(s, 0, n) : null;
}

function id_ok(k) {
	return type(k) == 'string' && match(k, /^[0-9]{1,7}$/) != null;
}

// Parse a downloaded devicelist.json and write the index to dst
// (atomically). Returns the number of devices, or null when the file is
// not a device list.
export function build(src, dst) {
	const st = fs.stat(src);

	if (!st || st.size < 64 || st.size > MAX_BYTES)
		return null;

	let d = null;

	try { d = json(fs.readfile(src)); }
	catch (e) { return null; }

	if (type(d?.dev_ids) != 'object')
		return null;

	const fams = d.family_ids ?? {}, typs = d.dev_type_ids ?? {}, vens = d.vendor_ids ?? {};
	const out = fs.popen(sprintf("gzip -c > '%s.new'", replace(dst, "'", '')), 'w');

	if (!out)
		return null;

	const vnames = {}, vwords = {};

	out.write(MAGIC + '\n');

	for (let k, v in vens) {
		const n = clean(v, 64);

		if (id_ok(k) && n) {
			vnames[k] = n;
			vwords[k] = vendor_tokens(n);
			out.write(sprintf('V\t%s\t%s\n', k, n));
		}
	}

	const devs = {};

	for (let k, e in d.dev_ids) {
		const name = clean(e?.name, 96);

		if (id_ok(k) && name)
			devs[sprintf('%s\t%07d', lc(name), k)] = k;
	}

	for (let o in sort(keys(devs))) {
		const k = devs[o], e = d.dev_ids[k], name = clean(e.name, 96), t = tokens(name);
		const vid = (e.vendor_id != null) ? sprintf('%s', e.vendor_id) : '0';
		const grp = family_group(fams[sprintf('%s', e.family_id)], typs[sprintf('%s', e.dev_type_id)]);

		out.write(sprintf('D\t%s\t%s\t%s\t%s\t%s\t%s\t %s\n', k, id_ok(vid) ? vid : '0', grp, picker_icon(grp, t), name,
			vid != '1' ? vnames[vid] ?? '' : '', join(' ', [ ...t, ...(vwords[vid] ?? []) ])));
	}

	const rc = out.close(), n = length(devs);

	if (rc != 0 || n < 10) {
		fs.unlink(dst + '.new');
		return null;
	}

	fs.rename(dst + '.new', dst);

	return n;
};

// The index as a stream after its first line, or null when there is none
// (or it is another version's).
function open_index(path) {
	if (!fs.access(path))
		return null;

	const f = fs.popen(sprintf("gzip -dc '%s' 2>/dev/null", replace(path, "'", '')), 'r');

	if (f && rtrim(f.read('line') ?? '', '\n') == MAGIC)
		return f;

	f?.close();

	return null;
}

/* ------------------------------------------------------------ load */

// The matcher's tables (built in a child process).
export function load(path) {
	const f = open_index(path);

	if (!f)
		return null;

	const db = { devs: [], vendors: {}, post: {}, vkey: {}, vfirst: {}, byname: {} };

	for (let line = f.read('line'); length(line); line = f.read('line')) {
		const p = split(rtrim(line, '\n'), '\t');

		if (p[0] == 'V' && length(p) == 3) {
			db.vendors[p[1]] = p[2];

			const vt = vendor_tokens(p[2]);

			if (length(vt)) {
				db.vkey[join(' ', vt)] ??= p[1];
				(db.vfirst[vt[0]] ??= []);

				if (index(db.vfirst[vt[0]], p[1]) < 0)
					push(db.vfirst[vt[0]], p[1]);
			}
		}
		else if (p[0] == 'D' && length(p) == 8) {
			const t = tokens(p[5]), key = join(' ', t);
			const i = length(db.devs);

			push(db.devs, { id: +p[1], vid: p[2], grp: p[3], name: p[5], t: t });

			// two products of one name: the older entry
			if (db.byname[key] == null || +p[1] < db.devs[db.byname[key]].id)
				db.byname[key] = i;

			const seen = {};

			for (let w in t) {
				if (seen[w])
					continue;

				seen[w] = true;
				push(db.post[w] ??= [], i);
			}
		}
	}

	f.close();

	return length(db.devs) ? db : null;
};

/* ------------------------------------------------------------ picker */

const PIECE = 32768;

// Hand every device whose line holds all of `words` to `take`, as the picker
// shows it, until `take` returns false. Returns false without an index.
// Whole pieces of the list are passed over when a word is not in them.
function each_device(path, words, take) {
	const f = open_index(path);

	if (!f)
		return false;

	const holds = (text) => {
		for (let w in words)
			if (index(text, w) < 0)
				return false;

		return true;
	};

	let rest = '\n', more = true;

	for (let buf = f.read(PIECE); more && length(buf); buf = f.read(PIECE)) {
		buf = rest + buf;

		// a line cut in two goes with the next piece; the newline before
		// it stays with both, so a word can start with one
		const end = rindex(buf, '\n');

		rest = substr(buf, end);
		buf = substr(buf, 0, end + 1);

		if (!holds(buf))
			continue;

		for (let line in split(buf, '\n')) {
			if (substr(line, 0, 1) != 'D' || !holds('\n' + line))
				continue;

			const p = split(line, '\t');

			if (length(p) == 8 && !take({
				dev_id: +p[1], name: p[5], vendor: length(p[6]) ? p[6] : null, category: p[3], icon: p[4]
			}, p[7])) {
				more = false;
				break;
			}
		}
	}

	f.close();

	return true;
}

export function lookup_device(path, id) {
	let hit = null;

	each_device(path, [ sprintf('\nD\t%d\t', id) ], (c) => { hit = c; return false; });

	return hit;
};

export function valid_category(category) {
	return PICKER_ICON[category] != null;
};

// Devices whose name or vendor has a word starting with each word of q, in
// name order: { devices, more }, or null without an index.
export function search(path, q, category, limit) {
	const out = { devices: [], more: false };
	const words = map(tokens(substr(q ?? '', 0, 96)), (w) => ' ' + w);

	limit = min(48, max(1, limit ?? 24));

	return each_device(path, category ? [ ...words, '\t' + category + '\t' ] : words, (c, key) => {
		if (category && c.category != category)
			return true;

		// the name itself can hold a lower-case word the key does not
		for (let w in words)
			if (index(key, w) < 0)
				return true;

		if (length(out.devices) == limit) {
			out.more = true;
			return false;
		}

		push(out.devices, c);

		return true;
	}) ? out : null;
};

/* ------------------------------------------------------------ vendors */

// Wi-Fi module, chip and ODM makers: their name says nothing about the
// product, so they get no vendor logo.
const MODULE_MAKERS = {};

for (let v in [ 'Intel', 'AzureWave', 'Hon Hai', 'Fugui (Foxconn)', 'Lite-On', 'Murata', 'Realtek', 'MediaTek', 'Qualcomm',
                'Broadcom', 'Wistron', 'Compal', 'Quanta', 'Pegatron', 'USI', 'Rivet Networks', 'ASIX', 'Silicon Labs',
                'Nordic Semiconductor', 'Bouffalo Lab', 'Beken', 'Espressif', 'Texas Instruments', 'Microchip', 'Cypress',
                'Infineon', 'Universal Global Scientific', 'Sunplus', 'Amlogic', 'Rockchip', 'Allwinner', 'Askey', 'Arcadyan',
                'Sercomm', 'Gemtek', 'Cameo', 'Liteon', 'Chicony', 'Tuya' ])
	MODULE_MAKERS[v] = true;

// OUI short names that do not lead to the list's company name by itself
const VENDOR_ALIAS = { 'ASUS': 'ASUSTeK', 'HP': 'Hewlett-Packard', 'LG': 'LG Corporation', 'Proxmox Server': 'Proxmox' };

// Vendor id for a company name ("ASUS" -> "ASUSTeK Computer Inc.").
export function vendor_id(db, name) {
	const t = vendor_tokens(VENDOR_ALIAS[name] ?? name);

	if (!length(t))
		return null;

	const k = join(' ', t);

	if (db.vkey[k])
		return db.vkey[k];

	if (length(db.vfirst[t[0]] ?? []) == 1)
		return db.vfirst[t[0]][0];

	// "asus" -> "asustek": a unique vendor whose first word starts with it
	if (length(t[0]) >= 4) {
		let hit = null;

		for (let w, ids in db.vfirst) {
			if (substr(w, 0, length(t[0])) == t[0] && length(ids) == 1) {
				if (hit)
					return null;

				hit = ids[0];
			}
		}

		return hit;
	}

	return null;
};

/* ------------------------------------------------------------ match */

// Generic products by icon key (and brand or OS): our own wording, looked
// up by exact name, so nothing happens when the list has no such entry.
const GENERIC = {
	iphone: [ 'apple iphone' ], ipad: [ 'apple ipad' ], 'apple-watch': [ 'apple watch' ], homepod: [ 'apple homepod' ],
	'apple-tv': [ 'apple tv' ], imac: [ 'apple imac' ], 'mac-mini': [ 'apple mac mini' ],
	macbook: [ 'apple macbook', 'apple macbook air 2017', 'apple macintosh' ],
	'windows-pc': [ 'windows pc' ], 'linux-pc': [ 'linux pc' ], chromebook: [ 'google chromebook' ],
	chromecast: [ 'google chromecast' ], 'google-nest': [ 'google home' ], echo: [ 'amazon echo' ],
	'fire-tv': [ 'amazon fire tv' ], roku: [ 'roku device' ], playstation: [ 'sony playstation' ], xbox: [ 'xbox' ],
	'nintendo-switch': [ 'nintendo switch' ], 'steam-deck': [ 'valves steam deck', 'valve steam deck' ],
	'raspberry-pi': [ 'raspberry pi' ], printer: [ 'generic printer' ],
	'android-tablet': { samsung: [ 'samsung android tab' ], '': [ 'android tablet', 'android device' ] },
	laptop: { Windows: [ 'windows laptop' ], Linux: [ 'linux laptop' ], '': [ 'generic laptop' ] }
};

const SERVICE_GENERIC = { '_home-assistant._tcp': 'home assistant', '_plexmediasvr._tcp': 'plex media server' };

function by_name(db, phrases) {
	for (let p in phrases) {
		const i = db.byname[p];

		if (i != null)
			return db.devs[i];
	}

	return null;
}

// How well candidate c fits the model tokens q (null: not at all). In
// family mode (fam) the query has no numbers, and a candidate's numbered
// words cost no more than filler.
function fit(db, c, q, brand_vid, fam) {
	const ct = {}, used = {}, vt = {};

	for (let w in c.t)
		ct[w] = true;

	for (let w in vendor_tokens(db.vendors[c.vid] ?? ''))
		vt[w] = true;

	let hit = 0, total = 0, loose = 0;

	for (let w in q) {
		const dig = has_digit(w);

		// filler ("2nd gen", "5g") counts a little and is never required
		if (SOFT[w] || match(w, /^[0-9]+(st|nd|rd|th)$/)) {
			total += 0.5;

			if (ct[w]) {
				hit += 0.5;
				used[w] = true;
			}

			continue;
		}

		total += dig ? 2 : 1;

		if (ct[w]) {
			hit += dig ? 2 : 1;
			used[w] = true;
			continue;
		}

		if (!dig)
			continue;

		// "m404" ~ "m404dn", "s23fe" ~ "s23": a short letter suffix either way
		let near = null;

		for (let x in c.t) {
			const a = (length(x) > length(w)) ? x : w, b = (a == x) ? w : x;

			if (substr(a, 0, length(b)) == b && length(a) - length(b) <= 3 && match(substr(a, length(b)), /^[a-z]+$/)) {
				near = x;
				break;
			}
		}

		// every word with a number has to be there
		if (!near)
			return null;

		hit += 2;
		loose++;
		used[near] = true;
	}

	if (!total || hit / total < 0.6)
		return null;

	let hard = 0, soft = 0;

	for (let w in c.t) {
		if (used[w] || vt[w])
			continue;

		if (SOFT[w] || match(w, /^(19|20)[0-9][0-9]$/) || (fam && has_digit(w)))
			soft++;
		else
			hard++;
	}

	let s = hit / total - 0.25 * hard - 0.03 * soft - 0.05 * loose;

	if (brand_vid && c.vid != brand_vid && c.vid != '1' && c.vid != '0')
		s -= 0.3;

	return s;
}

function candidates(db, q) {
	const ws = sort(filter(q, (w) => db.post[w]), (a, b) => length(db.post[a]) - length(db.post[b]));
	const out = {};

	for (let i = 0; i < length(ws) && i < 2; i++) {
		if (length(db.post[ws[i]]) > 600)
			break;

		for (let j in db.post[ws[i]])
			out[j] = true;
	}

	return map(keys(out), (k) => db.devs[+k]);
}

// Exact matches can ignore a vendor prefix and product descriptors such as
// "phone", but must agree on the model and all generation/variant tokens.
function same_model(db, c, q) {
	const vt = vendor_tokens(db.vendors[c.vid] ?? '');
	const words = (t) => filter(t, (w) => index(vt, w) < 0 && (!SOFT[w] || has_digit(w) || w == 'edition'));
	const a = words(q), b = words(c.t);

	return length(a) && join(' ', a) == join(' ', b);
}

function best(db, list, q, brand_vid, grp, fam, exact) {
	let top = null, ts = -99;

	for (let c in list) {
		if (fam && c.grp != grp)
			continue;

		if (exact && !same_model(db, c, q))
			continue;

		let s = fit(db, c, q, brand_vid, fam);

		if (s == null)
			continue;

		if (grp && c.grp == grp)
			s += 0.05;

		// ties: the newer entry (higher id) is the likelier product
		if (s > ts || (s == ts && c.id > top.id)) {
			top = c;
			ts = s;
		}
	}

	return top ? { c: top, s: ts } : null;
}

// A family match borrows a sibling's image, not its name.
function result(db, c, how, name) {
	return { dev_id: c.id, dev_name: name ?? c.name, dev_vendor_id: (c.vid != '0') ? +c.vid : null, dev_vendor: db.vendors[c.vid] ?? null, dev_match: how };
}

// The query for one client: what identify() concluded.
export function query(id) {
	return {
		vendor: id?.vendor ?? null, brand: id?.brand ?? null, class: id?.class ?? null, os: id?.os ?? null,
		icon: id?.icon ?? null, model: id?.model ?? null,
		services: filter(id?.services ?? [], (s) => SERVICE_GENERIC[s] != null)
	};
};

// q: from query(). Returns { dev_id, dev_name, dev_vendor_id, dev_vendor,
// dev_match: model|family|generic|vendor } or null.
export function match(db, q) {
	if (!db || !q || q.class == 'unknown' && !q.model && !q.brand && !q.vendor)
		return null;

	const brand = brand_name(q.brand);
	const brand_vid = brand ? vendor_id(db, brand) : null;
	const grp = GROUP[q.class];

	/* the model; a brand guess (a Cast service says "google" on any TV)
	   only breaks ties, so try once without it */
	if (q.model) {
		const mt = tokens(q.model);
		const alpha = filter(mt, (w) => !has_digit(w) && !SOFT[w]);

		for (let bv in (brand_vid ? [ brand_vid, null ] : [ null ])) {
			if (!length(mt))
				break;

			const list = candidates(db, mt);
			const r = best(db, list, mt, bv, grp, false, true);

			if (r && r.s >= 0.55)
				return result(db, r.c, 'model');

			if (length(alpha) && grp) {
				const close = best(db, filter(list, (c) => c.grp == grp), mt, bv, grp, false);
				const f = close?.s >= 0.55 ? close : best(db, candidates(db, alpha), alpha, bv, grp, true);

				if (f && (f == close || f.s >= 0.9))
					return result(db, f.c, 'family', q.model);
			}
		}
	}

	/* generic product for the kind of device */
	for (let s in q.services ?? []) {
		const c = by_name(db, [ SERVICE_GENERIC[s] ]);

		if (c)
			return result(db, c, 'generic');
	}

	const refined = icon_for(q.class, q.os, q.brand, q.model);
	const icon = GENERIC[q.icon] && q.icon != q.class ? q.icon : refined;
	const maker = brand ?? (MODULE_MAKERS[q.vendor] ? null : q.vendor);

	if (refined == 'android-phone') {
		const generic = maker ? key(maker) : null;
		const c = by_name(db, [
			...(q.brand == 'google' ? [ 'google pixel' ] : []),
			...(generic ? [ generic + ' android phone', generic + ' smartphone', generic + ' android device', generic + ' phone' ] : []),
			'android phone', 'android device'
		]);

		if (c)
			return result(db, c, 'generic', c.vid == '1' && maker ? maker + ' Android Phone' : null);
	}

	if (q.class == 'watch' && icon != 'apple-watch') {
		const choices = q.brand == 'samsung' ? [ 'samsung galaxy watch', 'samsung galaxy watch 4' ] : [];
		const c = by_name(db, [ ...choices, 'generic watch', 'google pixel watch' ]);
		const name = q.os == 'Wear OS' ? 'Wear OS Watch' : 'Smart Watch';

		if (c)
			return { ...result(db, c, 'generic', maker ? maker + ' Watch' : name),
				dev_vendor_id: brand_vid ? +brand_vid : null, dev_vendor: maker };
	}

	let g = GENERIC[icon] ?? GENERIC[q.icon];

	if (type(g) == 'object')
		g = g[q.brand ?? ''] ?? g[q.os ?? ''] ?? g[''];

	if (g) {
		const c = by_name(db, g);

		if (c)
			return result(db, c, 'generic', icon == 'macbook' ? 'Apple MacBook' : null);
	}

	if (q.class == 'tv' || q.class == 'nas' || q.icon == 'nas') {
		const w = maker;
		const c = w ? by_name(db, [ key(w + ' smarttv'), key(w + ' bravia smarttv'), key(w + ' nas') ]) : null;

		if (c)
			return result(db, c, 'generic');
	}

	let vid = brand_vid;

	if (!vid && q.vendor && !MODULE_MAKERS[q.vendor])
		vid = vendor_id(db, q.vendor);

	/* a product named like its maker ("Proxmox", "Raspberry Pi") */
	if (vid) {
		const c = by_name(db, [ join(' ', vendor_tokens(db.vendors[vid])), join(' ', vendor_tokens(VENDOR_ALIAS[q.vendor] ?? q.vendor ?? '')) ]);

		if (c && c.vid == vid && (!grp || c.grp == grp))
			return result(db, c, 'generic');
	}

	/* the brand's logo, as the UniFi app shows for a known vendor */
	if (vid && vid != '1')
		return { dev_id: null, dev_name: null, dev_vendor_id: +vid, dev_vendor: db.vendors[vid] ?? null, dev_match: 'vendor' };

	return null;
};

/* ------------------------------------------------------------ batch */

export const INDEX = 'fp.idx.gz';

// Download the list from Ubiquiti and index it (TLS verified by
// uclient-fetch against the system CA store). Returns the number of
// devices, or null.
export function fetch(dir) {
	const part = dir + '/fp-list.json.part';

	fs.unlink(part);

	const rc = system([ '/bin/uclient-fetch', '-q', '-T', '30', '-O', part, URL ], 180000);
	const n = (rc == 0) ? build(part, dir + '/' + INDEX) : null;

	fs.unlink(part);

	return n;
};

// Matcher process: answer every query in dir/fp-query.json into
// dir/fp-answer.json ({ sig: result|false }).
export function run(dir) {
	let qs = null;

	try { qs = json(fs.readfile(dir + '/fp-query.json') ?? 'null'); }
	catch (e) { qs = null; }

	if (type(qs) != 'object')
		return false;

	const db = load(dir + '/' + INDEX);

	if (!db)
		return false;

	const out = {};

	for (let sig, q in qs)
		out[sig] = match(db, q) ?? false;

	fs.writefile(dir + '/fp-answer.json.new', sprintf('%J', out));

	return fs.rename(dir + '/fp-answer.json.new', dir + '/fp-answer.json');
};
