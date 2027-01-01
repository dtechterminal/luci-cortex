// the real module (cortex-conntrack, built for this PC), on the files of the
// test: loaded with require(), so a script that returns the module
'use strict';

const W = global.WORLD, real = require('real_conntrack');

return {
	setup: (o) => real.setup({ ...o, path: `${TMP}/nf_conntrack`, protocols: `${TMP}/protocols` }),
	who: (o, aside) => real.who(o, aside),
	round: (now, usage, all) => {
		W.reads++;
		W.ms += W.slow;
		return real.round(now, usage, all);
	},
	reset: () => real.reset()
};
