// One call of the real rpcd plugin: call.uc <plugin> <method> <JSON arguments>.
// Arguments the method doesn't know are refused, and wrong types too, as rpcd does.
'use strict';

system = () => 0;	// set_mode starts services; there are none here

const methods = loadfile(ARGV[0], { raw_mode: true })()['cortex.flows'];
const m = methods[ARGV[1]], args = json(ARGV[2]);

if (!m) exit(3);
for (let k, v in args) {
	if (k == 'ubus_rpc_session') continue;
	if (!(k in m.args) || type(v) != type(m.args[k])) {
		warn(`bench: ${ARGV[1]} has no such argument: ${k}=${v}\n`);
		exit(2);
	}
}
let late;
const r = m.call({ args, reply: (x) => { late = x; } });
printf('%J\n', r == 'deferred' ? late : r);
