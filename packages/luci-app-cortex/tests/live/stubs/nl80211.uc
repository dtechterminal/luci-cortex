// loaded with require(), so a script that returns the module
'use strict';

const W = global.WORLD;

return {
	const: { NL80211_CMD_NEW_STATION: 19, NL80211_CMD_DEL_STATION: 20, NL80211_CMD_GET_INTERFACE: 5, NL80211_CMD_GET_STATION: 17, NLM_F_DUMP: 768 },
	// W.wifi: device -> { type, stations }
	request: (cmd, flags, args) => cmd == 5 ? map(keys(W.wifi), (dev) => ({ dev, iftype: W.wifi[dev].type })) :
		W.wifi[args.dev]?.stations,
	listener: (cb, cmds) => {
		W.nl_asked = (W.nl_asked ?? 0) + 1;

		if (W.nl_missing)
			return null;

		W.nl = cb;
		W.nl_cmds = cmds;

		return {};
	}
};
