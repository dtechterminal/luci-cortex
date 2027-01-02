// Host test stub of ucode's nl80211 module: answers from global.NL
// ({ wiphy, interface }), and writes down what is set in global.SET.
'use strict';

const C = { NLM_F_DUMP: 0x300, NL80211_CMD_GET_WIPHY: 1, NL80211_CMD_SET_WIPHY: 2, NL80211_CMD_GET_INTERFACE: 5 };

export { C as "const" };

export function request(cmd, flags, args) {
	if (cmd == 2) { push(global.SET, args); return true; }

	return cmd == 1 ? global.NL.wiphy : cmd == 5 ? global.NL.interface : null;
}

export function error() { const e = global.NL.error; global.NL.error = null; return e; }
