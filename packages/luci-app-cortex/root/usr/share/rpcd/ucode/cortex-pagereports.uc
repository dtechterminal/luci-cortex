// rpcd ucode plugin: object "cortex.pagereports", what the browser would have
// blocked on our pages (cortex.pagereports has the limits).
//
//   add { reports: [ { rule, blocked, page, source, line, sample } ] } -> { kept }
//   list  -> { max, more, items }
//   clear -> { cleared }

'use strict';

import { open } from 'cortex.pagereports';

const store = open();

return {
	'cortex.pagereports': {
		add: {
			args: { reports: [] },
			call: (req) => ({ kept: store.add(req.args.reports, time()) })
		},
		list: { call: () => store.list() },
		clear: { call: () => ({ cleared: store.clear() }) }
	}
};
