// loaded with require(), so a script that returns the module
'use strict';

const W = global.WORLD;

return {
	const: { NL80211_CMD_NEW_STATION: 19, NL80211_CMD_DEL_STATION: 20 },
	listener: (cb, cmds) => {
		W.nl_asked = (W.nl_asked ?? 0) + 1;

		if (W.nl_missing)
			return null;

		W.nl = cb;
		W.nl_cmds = cmds;

		return {};
	}
};
