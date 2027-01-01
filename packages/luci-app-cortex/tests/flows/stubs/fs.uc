// Stub fs for the flows test: redirects paths under FLOWS_TEST_ROOT.
let real = require('realfs');
let root = getenv('FLOWS_TEST_ROOT');

function at(p) {
	return substr(p, 0, 1) == '/' ? root + p : p;
}

export function readfile(p, n) { return real.readfile(at(p), n); }
export function access(p, m) { return real.access(at(p), m); }
export function lsdir(p) { return real.lsdir(at(p)); }
export function stat(p) { return real.stat(at(p)); }
export function open(p, m) { return real.open(at(p), m); }
export function writefile(p, d) { return real.writefile(at(p), d); }
export function mkdir(p) { return real.mkdir(at(p)); }
