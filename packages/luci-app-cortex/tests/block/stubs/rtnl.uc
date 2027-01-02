// the kernel's answers, by way of the ip command
'use strict';
import { popen } from 'fs';
const ask = (cmd) => { const p = popen(`ip ${cmd}`), t = p.read('all'); p.close(); return split(trim(t), '\n'); };
const after = (l, w) => match(l, regexp(` ${w} ([^ ]+)`))?.[1];
const constants = { RTM_GETNEIGH: 1, RTM_GETROUTE: 2, NLM_F_DUMP: 3 };
export { constants as 'const' };
export function request(cmd, flags, o) {
	if (cmd == 2)
		return { oif: after(ask(`route get ${o.dst}`)[0], 'dev') };
	return map(ask(`-${o.family == 2 ? 4 : 6} neigh show`), (l) => ({ dst: split(l, ' ')[0], lladdr: after(l, 'lladdr') }));
};
