// Host test stub of ucode's uci module: the wifi-devices of global.DEV.
'use strict';

export function cursor() {
	return { foreach: (conf, kind, cb) => { for (let d in global.DEV) cb(d); } };
}
