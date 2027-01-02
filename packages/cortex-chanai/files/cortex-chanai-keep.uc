#!/usr/bin/ucode -S
// /usr/libexec/cortex-keep/chanai: the history of Channel AI between memory
// and flash (cortex.chanai.kept).
//   chanai        what is new goes to the flash
//   chanai load   after a start: into memory, unless it is there
// Test options: --run DIR, --persist FILE
// Licensed under the GNU General Public License v2.0 only.
'use strict';

import * as fs from 'fs';
import * as ai from 'cortex.chanai';
import * as kept from 'cortex.chanai.kept';

const opt = { run: ai.RUN, persist: ai.PERSIST };
let load = false;

for (let i = 0; i < length(ARGV); i++) {
	if (ARGV[i] == 'load') load = true;
	else if (substr(ARGV[i], 0, 2) == '--') opt[substr(ARGV[i], 2)] = ARGV[++i];
}

const file = `${opt.run}/history.json`, now = time();
let h = null;

try { h = json(fs.readfile(file) ?? ''); } catch (e) {}

if (load) {
	if (type(h) == 'array') exit(0);
	fs.mkdir(opt.run);
	exit(fs.writefile(`${file}.new`, sprintf('%J', kept.load(now, opt.persist))) && fs.rename(`${file}.new`, file) ? 0 : 1);
}

if (type(h) != 'array') exit(0);

const why = kept.save(h, now, opt.persist);
if (why != null) {
	warn(`cortex-chanai: history not saved: ${why}\n`);
	exit(1);
}
