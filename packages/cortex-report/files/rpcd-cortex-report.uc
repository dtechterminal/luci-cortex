// SPDX-License-Identifier: GPL-2.0-only
//
// rpcd ucode plugin: object "cortex.report", the "Report an issue" report.
//
//   status                     -> { state, phase, time, size, counts, sip_trace,
//                                   ready, busy, summary, repo, file }
//   generate { sip_trace: bool } start /usr/libexec/cortex-report in the
//                                background (one at a time); poll status
//   clear                      -> delete the report
//
// The report (DIR/report.txt, redacted on the router, see cortex.report)
// is downloaded by the browser through cgi-download (LuCI fs.read_direct;
// the ACL grants that one file). summary is a short redacted text for the
// issue body; repo is the GitHub repository from cortex-update.
'use strict';

import { readfile, stat, unlink, access } from 'fs';
import { cursor } from 'uci';

const DIR = '/tmp/cortex-report';
const BIN = '/usr/libexec/cortex-report';
const FILE = `${DIR}/report.txt`;
const STATE = `${DIR}/state.json`;
const SUMMARY = `${DIR}/summary.txt`;

/* a collector that updates nothing for this long is gone */
const STALE = 120;

function read_json(p) {
	try { return json(readfile(p) ?? 'null'); }
	catch (e) { return null; }
}

function repo() {
	let r = cursor().get('cortex-update', 'main', 'repo');

	return (type(r) == 'string' && match(r, /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/)) ? r : 'dtechterminal/g2425g-openwrt';
}

function busy(st) {
	return st?.state in [ 'starting', 'collecting' ] && time() - (st?.time ?? 0) < STALE;
}

const methods = {
	status: {
		call: function() {
			let st = read_json(STATE) ?? { state: 'none' };
			let f = stat(FILE);

			if (st.state in [ 'starting', 'collecting' ] && !busy(st))
				st = { ...st, state: 'error', detail: 'the report stopped before it was finished' };

			return {
				...st,
				busy: busy(st),
				ready: st.state == 'done' && f?.type == 'file',
				size: f?.size ?? 0,
				summary: (st.state == 'done') ? (readfile(SUMMARY) ?? '') : '',
				repo: repo(),
				file: FILE
			};
		}
	},

	generate: {
		args: { sip_trace: false },
		call: function(req) {
			if (!access(BIN, 'x'))
				return { ok: false, error: 'the report collector is missing' };

			let st = read_json(STATE);

			if (busy(st))
				return { ok: true, busy: true, state: st.state };

			system(`mkdir -p -m 0700 ${DIR}; rm -f ${FILE} ${SUMMARY}; ` +
				`printf '{"state":"starting","phase":"start","time":%s}\\n' "$(date +%s)" > ${STATE}`);
			/* setsid: outlives rpcd's handler; nice: the router keeps routing */
			system(`setsid nice -n 10 ${BIN} collect${req.args?.sip_trace ? ' --sip-trace' : ''} --out ${DIR} </dev/null >/dev/null 2>&1 &`);

			return { ok: true, busy: true, state: 'starting' };
		}
	},

	clear: {
		call: function() {
			if (busy(read_json(STATE)))
				return { ok: false, error: 'a report is being made' };
			for (let f in [ FILE, SUMMARY, STATE ]) unlink(f);
			return { ok: true };
		}
	}
};

return { 'cortex.report': methods };
