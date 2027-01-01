// as the real one: connecting takes the signals for the event loop
'use strict';

return {
	connect: () => {
		signal('TERM', () => null);
		signal('INT', () => null);

		return { event: (name, data) => { push(global.NEWS ??= [], [ name, data ]); return true; } };
	}
};
