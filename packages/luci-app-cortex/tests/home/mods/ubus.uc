// rpcd's sessions, in a file, and the router's name. root has every right but
// those of HOME_NO.
import * as fs from 'fs';

export const STATUS_NO_DATA = 5, STATUS_PERMISSION_DENIED = 6;
const FILE = getenv('HOME_SESSIONS');
const load = () => json(fs.readfile(FILE) ?? '{}');

function session(m, a) {
	const all = load(), sid = a.ubus_rpc_session;

	if (m == 'login') {
		if (a.username != 'root' || a.password != 'test') return null;
		const id = sprintf('%032x', length(all) + 1);
		all[id] = { username: 'root' };
		fs.writefile(FILE, sprintf('%J', all));
		return { ubus_rpc_session: id };
	}
	if (!all[sid]) return null;
	if (m == 'set') {
		for (let k, v in a.values) all[sid][k] = v;
		fs.writefile(FILE, sprintf('%J', all));
	}
	if (m == 'destroy') {
		delete all[sid];
		fs.writefile(FILE, sprintf('%J', all));
	}
	if (m == 'access') {
		const groups = {};
		for (let f in fs.glob(getenv('HOME_ROOT') + '/usr/share/rpcd/acl.d/*.json'))
			for (let g in keys(json(fs.readfile(f))))
				if (!(g in split(getenv('HOME_NO') ?? '', ' '))) groups[g] = [ 'read', 'write' ];
		return { 'access-group': groups };
	}
	return m == 'get' ? { values: all[sid] } : {};
}
export function connect() { return { call: (o, m, a) => o == 'session' ? session(m, a) : o == 'system' && m == 'board' ? { hostname: 'Router' } : null, disconnect: () => true }; };
export function call(o, m, a) { return connect().call(o, m, a); };
