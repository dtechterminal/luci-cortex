'use strict';

import { stat, writefile, readfile } from 'fs';
import { open, MAX, RATE, BATCH } from 'cortex.pagereports';

let fails = 0;
const is = (what, got, want) => {
	if (sprintf('%J', got) == sprintf('%J', want)) return print(`ok   ${what}\n`);
	print(`FAIL ${what}: ${got}, not ${want}\n`);
	fails++;
};
const r = (n) => ({ rule: 'img-src', blocked: `https://example.net/${n}.png`, page: '/cgi-bin/luci/admin/clients', source: '', line: 0, sample: '' });
const t = 1800000000, s = open(DIR);

is('empty', s.list(), { max: MAX, more: 0, items: [] });
is('one is kept', s.add([ r(1) ], t), 1);
is('the same one again is counted', [ s.add([ r(1) ], t + 1), length(s.list().items), s.list().items[0].count, s.list().items[0].first, s.list().items[0].last ], [ 1, 1, 2, t, t + 1 ]);

/* what is no report, and what is hostile */
for (let x in [ null, 5, 'x', {}, [ null ], [ 1 ], [ {} ], [ [] ], [ { rule: 5 } ], [ { rule: 'a b' } ], [ { rule: "img\nsrc" } ] ])
	is(`no report: ${x}`, s.add(x, t + 60), 0);
s.add([ { rule: 'script-src-elem', blocked: 'inline', page: `/x${chr(27)}[2J${chr(7)}${chr(10)}${chr(255)}?token=secret#a`, source: 'https://192.0.2.1/a.js?v=5', line: -4, sample: sprintf('%0500d', 7) } ], t + 60);
const h = s.list().items[1];
is('only printable text, no query, cut short', [ h.page, h.source, h.line, length(h.sample) ], [ '/x?[2J???', 'https://192.0.2.1/a.js', 0, 40 ]);
s.add([ { rule: 'img-src', blocked: { a: 1 }, page: [ 1 ], source: 1.5, line: 'x', sample: true } ], t + 60);
is('other types are empty', slice(values(s.list().items[2]), 0, 6), [ 'img-src', '', '', '', 0, '' ]);

is('nothing after a NUL gets through as it is', match(s.add([ { rule: 'font-src', page: `/a${chr(0)}${chr(27)}` } ], t + 60) && s.list().items[3].page, /[^ -~]/), null);

/* the limits */
const many = map(json(`[${join(',', map(split(sprintf('%0100d', 0), ''), () => '0'))}]`), (x, i) => r(100 + i));
is('a call', [ s.add(many, t + 120), s.list().more ], [ BATCH, 90 ]);
let kept = 0;
for (let i = 0; i < 50; i++) kept += s.add([ r(300 + i) ], t + 121);
is('a minute', kept, RATE - BATCH);
for (let m = 3; m < 200; m++) for (let i = 0; i < 4; i++) s.add([ { ...r(1000 + m * 10 + i), page: sprintf('%0500d', m), source: sprintf('%0500d', m), sample: sprintf('%0500d', m) } ], t + m * 60);
is('the list is full', length(s.list().items), MAX);
is('one that is known still counts', [ s.add([ r(1) ], t + 99999), s.list().items[0].count ], [ 1, 3 ]);
print(`     the file of a full list: ${stat(s.file).size} bytes, ${s.list().more} more not kept\n`);
is('the file stays small', stat(s.file).size < 32 * 1024, true);

/* a broken or foreign file is no reason to fail */
for (let b in [ '', '{', '[]', '{"items":5}', 'null' ]) {
	writefile(s.file, b);
	is(`a file with ${b || 'nothing'}`, [ length(s.list().items), s.add([ r(1) ], t) ], [ 0, 1 ]);
}
s.clear();
is('cleared', s.list().items, []);
s.add([ { rule: 'script-src-elem', blocked: 'inline', page: "/x\x1b[2J", source: '', line: 3, sample: "\x1b]0;x\x07" } ], t);

const acl = json(readfile(`${PKG}/root/usr/share/rpcd/acl.d/luci-app-cortex.json`))['luci-app-cortex'];
is('a page may only add', [ acl.read.ubus['cortex.pagereports'], acl.write?.ubus?.['cortex.pagereports'] ], [ [ 'add' ], null ]);
exit(fails ? 1 : 0);
