'use strict';
'require baseclass';
'require rpc';
'require cortex.data as data';

/*
 * The history of Insights > Flows on a USB drive, in words: for the Flows page
 * and Settings > Storage. What it can be and is comes from the router
 * (cortex.flows status, history). Licensed to the public under the Apache
 * License 2.0.
 */

const MEMORY = _('The newest connections are kept in the router\'s memory meanwhile.');
const WRONG = {
	gone: _('%s is not plugged in.'),
	readonly: _('%s can only be read, not written to.'),
	full: _('%s has no room left.'),
	damaged: _('The history on %s is damaged.'),
	io: _('%s could not be read or written. It may be failing.'),
	slow: _('%s does not answer.'),
	late: _('%s is very slow.'),
	busy: _('%s is very slow.'),
	memory: _('The router has too little memory free to write to %s.'),
	clock: _('The router does not know the time of day yet, so nothing is written to %s.'),
	missing: _('This router\'s software cannot write to %s.')
};

return baseclass.extend({
	status: rpc.declare({ object: 'cortex.flows', method: 'status', expect: { '': {} } }),
	set: rpc.declare({ object: 'cortex.flows', method: 'set_history', params: [ 'on', 'drive', 'name', 'size' ], expect: { '': {} } }),
	clear: rpc.declare({ object: 'cortex.flows', method: 'clear_history', expect: { '': {} } }),

	/* what is wrong with the drive, in a sentence or two; null: nothing */
	problem(h) {
		if (!h?.on || !WRONG[h.state]) return null;
		return `${WRONG[h.state].format(h.name || _('The drive'))} ${MEMORY}`;
	},

	size(mb) { return mb >= 1000 ? `${(mb / 1024).toFixed(1).replace(/\.0$/, '')} GB` : `${mb} MB`; },

	/* how long so many MB last, by what was written so far: s, or null while that says little */
	lasts(h, mb) {
		const span = Date.now() / 1000 - h.oldest;

		return h.oldest && h.bytes && h.rows > 1000 && span > 86400 ? mb * 1048576 / h.bytes * span : null;
	},

	date(t) { return data.fmtDateTime(t, { format: { year: 'numeric', month: 'short', day: 'numeric' } }); }
});
