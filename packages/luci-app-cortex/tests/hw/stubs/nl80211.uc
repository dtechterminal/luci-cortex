// Host test stub of the nl80211 module, for require(): the phys of the file
// the test writes ($HW_TEST_ROOT/wiphys), in the shape of a split dump.
'use strict';

let fs = require('realfs');

return {
	const: { NL80211_CMD_GET_WIPHY: 1, NLM_F_DUMP: 0x300 },
	request: (cmd, flags, args) => cmd == 1 && args.split_wiphy_dump ? json(fs.readfile(`${getenv('HW_TEST_ROOT')}/wiphys`) ?? 'null') : null
};
