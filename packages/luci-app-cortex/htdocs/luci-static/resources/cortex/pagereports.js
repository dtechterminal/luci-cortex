'use strict';
'require baseclass';
'require rpc';

/*
 * What the browser would have blocked on this page (the rules are
 * in the theme's header.ut) goes to the router, which keeps a short list in
 * memory: cortex-page-reports shows it there. Loaded by the
 * menu only when there is something to report.
 */
const add = rpc.declare({ object: 'cortex.pagereports', method: 'add', params: [ 'reports' ], nobatch: true });
const BATCH = 10, CALLS = 5;	/* per page load */

const told = new Set();
let calls = 0, timer = null;

const plain = (u) => String(u ?? '').replace(/[?#].*$/, '').slice(0, 200);

/* the events in list, which the page's first script collects */
function send(list) {
	timer = null;

	const reports = [];
	while (list.length && reports.length < BATCH) {
		const e = list.shift();
		const r = { rule: e.effectiveDirective, blocked: plain(e.blockedURI), page: plain(e.page), source: plain(e.sourceFile), line: e.lineNumber || 0, sample: String(e.sample ?? '').slice(0, 40) };
		const key = JSON.stringify(r);

		if (told.has(key)) continue;
		told.add(key);
		reports.push(r);
	}

	if (!reports.length || calls++ >= CALLS) return;
	/* an older service, or a user who may not: then nobody is told */
	add(reports).catch(() => {});
	if (list.length) start(list);
}

const start = (list) => { if (!timer && calls < CALLS) timer = window.setTimeout(() => send(list), 1000); };

return baseclass.extend({ start });
