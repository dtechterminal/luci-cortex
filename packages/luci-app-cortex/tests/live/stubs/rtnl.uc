'use strict';

let K = { RTM_GETADDR: 1, RTM_GETROUTE: 2, NLM_F_DUMP: 3 };

export { K as 'const' };

export function request(cmd) {
	return cmd == 1 ? [ { dev: 'br-lan', address: '192.0.2.1/24' } ] : [];
};
