// whole.uc: the whole file is checked when it is not the one that this module
// left (the note in RAM), and not at each open.
'use strict';

import * as store from 'cortex.store';
import * as fs from 'fs';

const ROOT = getenv('CORTEX_STORE_ROOT'), DRIVE = `${ROOT}/drive`, FILE = `${DRIVE}/.dttos/traffic.db`, NOTE = `${ROOT}/var/run/cortex-store/traffic.whole`;
const range = (n) => { const l = []; for (let i = 0; i < n; i++) push(l, i); return l; };
let fails = 0;
const is = (ok, what, got) => { if (!ok) { fails++; printf('FAIL whole: %s: %J\n', what, got); } };
const open = () => store.open('traffic', { mount: DRIVE }) ?? die(store.error());
/* a page in the middle, which opening alone does not read; the file's time stays when `quiet` */
const damage = (quiet) => {
	system([ 'touch', '-r', FILE, `${ROOT}/time` ]);
	const f = fs.open(FILE, 'r+');
	f.seek(4096 * 12); f.write('\xff\xff\xff\xff\xff\xff\xff\xff'); f.close();
	if (quiet) system([ 'touch', '-r', `${ROOT}/time`, FILE ]);
};
const aside = () => fs.lstat(`${FILE}.bad`) != null;
const fill = () => {
	const db = open();
	db.clear();
	db.add(map(range(3000), (i) => ({ id: i + 1, time: 1767225600 + i, mac: `02:00:00:00:00:${i % 64}`, rx: i, tx: i })));
	is(db.flush() == null, 'written', db.error());
	db.close();
};

fill();
const note = fs.readfile(NOTE);
is(length(note) > 10, 'what this module wrote is noted', note);
open().close();
is(fs.readfile(NOTE) == note, 'reading changes nothing', fs.readfile(NOTE));

damage(true); open().close();
is(!aside(), 'the file it left: not checked again');
damage(false); open().close();
is(aside(), 'somebody wrote to it: checked, and set aside');

fill(); damage(true); fs.unlink(NOTE); open().close();
is(aside(), 'no note (the router was restarted): checked');

fill(); damage(true); fs.writefile(`${FILE}-journal`, 'not finished'); open().close();
is(aside(), 'a write that was cut off: checked');

fill(); fs.unlink(NOTE); open().close();
is(!aside() && length(fs.readfile(NOTE)) > 10, 'checked and whole: noted');

if (!fails) printf('ok   a file is checked when it is not the one that was left\n');
exit(fails ? 1 : 0);
