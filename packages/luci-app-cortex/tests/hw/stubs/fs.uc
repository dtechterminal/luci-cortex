// Host test stub of ucode's fs module: the plugin's absolute paths are
// looked up under $HW_TEST_ROOT. The real module is loaded as "realfs"
// (a link to fs.so that run.sh puts on the search path).
let real = require('realfs');
let root = getenv('HW_TEST_ROOT');

function at(p) {
	return substr(p, 0, 1) == '/' ? root + p : p;
}

export function readfile(p, n) { return real.readfile(at(p), n); }
export function access(p, m) { return real.access(at(p), m); }
export function lsdir(p) { return real.lsdir(at(p)); }
export function stat(p) { return real.stat(at(p)); }
export function open(p, m) { return real.open(at(p), m); }
