'use strict';
'require view';
'require uci';
'require cortex.set as set';
'require cortex.awg as mod';
'require cortex.data as data';
'require cortex.e as E';

/*
 * The awg tab of Settings > VPN as its own page, for LuCI's menu
 * (Network > AmneziaWG).
 * Licensed to the public under the Apache License 2.0.
 */

return view.extend({
	load() {
		return Promise.all([ set.useStyles(), uci.load([ 'network', 'firewall' ]) ]);
	},

	render() {
		const root = E('div', { 'class': 'u-set' });
		root.append(...mod.render(this));
		data.follow(() => mod.renew(), 30, { on: 'net', feed: 'awg', rest: 60 });
		return root;
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
