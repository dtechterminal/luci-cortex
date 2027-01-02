// flash.uc fill|full|again: a history leaves room on the flash for the
// settings (run.sh says with CORTEX_STORE_KEEP how much must stay free). What
// was there stays and can be read, and it goes on when there is room again.
'use strict';

import * as store from 'cortex.store';

const range = (n) => { const l = []; for (let i = 0; i < n; i++) push(l, i); return l; };
const db = store.open('speedtest') ?? die(store.error()), rows = (a, n) => map(range(n), (i) => ({ id: a + i, time: 1767225600 + a + i, down: 1.5, detail: 'x' }));
let why = null;
const add = (l) => { try { db.add(l); why = db.flush(); } catch (e) { why = db.error(); } return why; };
const is = (ok, what) => { if (!ok) { printf('FAIL flash: %s: %J %J\n', what, why, db.info()); exit(1); } };

if (ARGV[0] == 'fill') is(add(rows(1, 90)) == null && db.info().rows == 90, 'room enough');
if (ARGV[0] == 'full') is(add(rows(91, 1)) == 'full' && db.info().rows == 90 && length(db.find([], 100)) == 90, 'no room: nothing new, nothing lost');
if (ARGV[0] == 'again') is(add(rows(91, 1)) == null && db.info().rows == 91, 'room again');
