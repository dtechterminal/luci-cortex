// The bench's fs: the real one, with the files of router.json ("_files") in place.
'use strict';

import * as real from 'realfs';

const files = json(real.readfile(getenv('BENCH') + '/router.json'))._files;

export function readfile(p, n) { return files[p] ?? real.readfile(p, n); };
export function writefile(p, d) { return real.writefile(p, d); };
export function access(p, m) { return real.access(p, m); };
export function lsdir(p) { return real.lsdir(p); };
export function stat(p) { return real.stat(p); };
export function open(p, m) { return real.open(p, m); };
export function popen(c, m) { return real.popen(c, m); };
export function basename(p) { return real.basename(p); };
export function dirname(p) { return real.dirname(p); };
