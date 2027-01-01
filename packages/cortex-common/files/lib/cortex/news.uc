// Tells the open pages that something changed: cortex-live (luci-app-cortex)
// listens for the event, its TOPICS are the words. The page then asks its
// normal question. Nobody has to listen, and nothing fails without a bus.
//
//   import { news } from 'cortex.news';
//   news('update');
//
// A shell script says: ubus send cortex.changed '{"what":"update"}'
'use strict';

let conn;

// The bus library takes these signals for its event loop (uloop). A service
// without one would not stop any more until it is killed: give them back
function connect() {
	const mine = filter([ 'TERM', 'INT' ], (s) => signal(s) == 'default');
	const c = require('ubus').connect();

	for (let s in mine)
		signal(s, 'default');

	return c;
}

export function news(what) {
	const tell = () => {
		try {
			conn ??= connect();
			return conn?.event('cortex.changed', { what: what });
		}
		catch (e) {
			return null;
		}
	};

	// once more on a new connection: ubusd may have been restarted
	if (!tell()) {
		conn = null;
		tell();
	}
};
