'use strict';

import { world } from 'world';

let K = { RTM_GETADDR: 1, RTM_GETROUTE: 2, NLM_F_DUMP: 3, RTM_GETNEIGH: 4 };

export { K as 'const' };

// W.rt: 'neigh 7' (the bridge tables), 'neigh 2', 'route 10', ...
export function request(cmd, flags, args) {
	return cmd == 1 ? [ { dev: 'br-lan', address: '192.0.2.1/24' } ] : world().rt[`${cmd == 4 ? 'neigh' : 'route'} ${args?.family}`] ?? [];
};
