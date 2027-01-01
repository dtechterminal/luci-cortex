// Stub ubus module for flows tests: the rpcd plugin calls
// connect() → c.call('cortex-flowd', method, args) → c.disconnect().
// Responses come from global.FLOWS_MOCK_RESPONSES[method].
// Each call is recorded in global.FLOWS_CALLS[].
'use strict';

export function connect() {
	let responses = global.FLOWS_MOCK_RESPONSES;

	if (!responses)
		return null;

	return {
		call: function(obj, method, args) {
			/* rpcd answers one call at a time: asking it for what it serves
			 * itself never ends. Only what other processes serve is here */
			if (obj != 'cortex-flowd' && obj != 'network.interface')
				die(`the plugin calls ${obj}, which rpcd serves\n`);
			if (obj == 'network.interface')
				return { interface: global.FLOWS_IFACES ?? [] };
			global.FLOWS_CALLS ??= [];
			push(global.FLOWS_CALLS, { method: method, args: args ?? {} });

			return responses[method] ?? null;
		},
		disconnect: function() {},
		error: function() { return null; }
	};
}
