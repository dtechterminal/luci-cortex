// SPDX-License-Identifier: GPL-2.0-only
//
// rpcd ucode plugin: object "cortex.report", the "Report an issue" report.
//
//   status                     -> { state, phase, time, size, counts, sip_trace,
//                                   ready, busy, summary, repo, file,
//                                   sip_trace_seconds }
//   generate { sip_trace: bool } start the collector (rep.BIN) in the
//                                background (one at a time); poll status
//   clear                      -> delete the report
//
// The report (DIR/report.txt, redacted on the router, see cortex.report)
// is downloaded by the browser through cgi-download (LuCI fs.read_direct;
// the ACL grants that one file). summary is a short redacted text for the
// issue body; repo is the GitHub repository from cortex-update (its
// settings, through cortex.update when installed). The paths and the SIP
// trace's length are cortex.report's.
'use strict';

import { readfile, stat, unlink, access } from 'fs';
import * as rep from 'cortex.report';

const DIR = rep.OUT_DIR;
const BIN = rep.BIN;
const FILE = `${DIR}/${rep.REPORT_FILE}`;
const STATE = `${DIR}/${rep.STATE_FILE}`;
const SUMMARY = `${DIR}/${rep.SUMMARY_FILE}`;

/* a collector that updates nothing for this long is gone */
const STALE = 120;

function read_json(p) {
	try { return json(readfile(p) ?? 'null'); }
	catch (e) { return null; }
}

/* cortex-update's repository setting (it checks it), else the fallback;
   read by a `ucode -e` (cortex.report module_facts), so at most every 30 s */
let repo_cache = null, repo_time = 0;

function repo() {
	if (repo_cache == null || time() - repo_time >= 30) {
		repo_cache = rep.repo(rep.module_facts('update'));
		repo_time = time();
	}

	return repo_cache;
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
				file: FILE,
				sip_trace_seconds: rep.SIP_TRACE_S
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

// nothing here has to outlive a call: rpcd may free this plugin while idle
global.rpcd_idle_unload = true;

return { 'cortex.report': methods };
