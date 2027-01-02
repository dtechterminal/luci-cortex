// cortex.pagereports: what the browser would have blocked on a page (the rules
// are in the theme's header.ut), as the pages tell it.
// A short list in memory (/var/run): gone after a restart, never on the flash, and
// nothing is sent anywhere. What a page sends is a stranger's text: a few
// fields, cut short, printable ASCII only, and a limited number per minute.
// Read it with: cortex-page-reports
'use strict';

import { readfile, writefile, rename, unlink, stat } from 'fs';

export const DIR = '/var/run';
export const MAX = 40;      // different reports
export const RATE = 30;     // new ones and repeats, per minute
export const BATCH = 10;    // per call
const SIZE = 64 * 1024;     // a bigger file is not ours

/* printable ASCII, n characters at most */
export function clean(s, n) {
	return type(s) == 'string' ? substr(replace(substr(s, 0, n), /[^ -~]/g, '?'), 0, n) : '';
};

/* an address without what may be private in it: no query, no #part */
const address = (s) => type(s) == 'string' ? clean(split(split(substr(s, 0, 200), '?')[0], '#')[0], 200) : '';
const count = (n) => type(n) == 'int' && n > 0 && n < 10000000 ? n : 0;

export function open(dir) {
	const file = `${dir ?? DIR}/cortex-page-reports.json`;
	let left = 0;	/* not kept since the last write */

	const read = () => {
		const st = stat(file);
		let d = null;

		try { d = st?.type == 'file' && st.size <= SIZE ? json(readfile(file)) : null; } catch (e) {}
		return type(d?.items) == 'array' ? d : { minute: 0, n: 0, more: 0, items: [] };
	};

	return {
		file,
		list: () => { const d = read(); return { max: MAX, more: d.more + left, items: d.items }; },
		clear: () => { left = 0; return unlink(file) ?? false; },
		/* the reports of a page; now: seconds. -> how many were kept */
		add: (reports, now) => {
			if (type(reports) != 'array')
				return 0;

			const d = read(), minute = int(now / 60);
			let kept = 0;

			if (d.minute != minute) {
				d.minute = minute;
				d.n = 0;
			}

			left += max(length(reports) - BATCH, 0);
			for (let r in slice(reports, 0, BATCH)) {
				const rule = clean(r?.rule, 40);

				if (!match(rule, /^[a-z][a-z-]+$/))
					continue;
				if (d.n >= RATE) {
					left++;
					continue;
				}
				d.n++;

				const x = { rule, blocked: address(r.blocked), page: address(r.page), source: address(r.source), line: count(r.line), sample: clean(r.sample, 40) };
				const same = filter(d.items, (i) => i.rule == x.rule && i.blocked == x.blocked && i.page == x.page && i.source == x.source && i.line == x.line)[0];

				if (same) {
					same.count++;
					same.last = now;
				}
				else if (length(d.items) < MAX)
					push(d.items, { ...x, count: 1, first: now, last: now });
				else {
					left++;
					continue;
				}
				kept++;
			}

			if (kept) {
				d.more += left;
				if (writefile(`${file}.new`, sprintf('%J', d)) && rename(`${file}.new`, file))
					left = 0;
				else
					d.more -= left;
			}

			return kept;
		}
	};
};
