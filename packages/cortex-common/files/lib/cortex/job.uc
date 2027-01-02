// cortex.job: work that a page asks for and that takes seconds. The rpcd object only
// begins it, a program does it in the background, and the object's status says how
// it goes on and ended. One at a time. What was asked for goes through a pipe, as it
// may hold a password; the file about it, in memory, never has one.
//
//   const jobs = create('/var/run/x', '/usr/sbin/x');
//   rpcd:    jobs.begin({ what: ... })   starts "/usr/sbin/x job" with that on its stdin
//   program: jobs.alone(() => ...), jobs.tell({ what, state: 'running', ... })
//   status:  jobs.last()   null: not begun yet
'use strict';

import { access, chmod, mkdir, open, popen, readfile, readlink, rename, unlink } from 'fs';

export function folder(d, mode) {
	if (!access(d))
		mkdir(d, mode);
	chmod(d, mode);
};

export function create(dir, program) {
	const file = `${dir}/job`;

	// { ..., state: running, done or failed, error: a word }
	const last = () => {
		let j = null;

		try { j = json(readfile(file) ?? 'null'); } catch (e) {}
		/* the router lost power or the program died in the middle */
		if (j?.state == 'running' && !access(`/proc/${j.pid}`))
			j = { ...j, state: 'failed', error: 'failed' };
		return j;
	};

	return {
		last,

		tell: (j) => {
			const f = open(`${file}.new`, 'w', 0600);

			f?.write(sprintf('%J', { ...j, pid: +readlink('/proc/self') }));
			f?.close();
			rename(`${file}.new`, file);
		},

		alone: (fn) => {
			folder(dir, 0700);

			const f = open(`${dir}/lock`, 'w', 0600);

			f?.lock('x');

			const r = fn();

			f?.lock('u');
			f?.close();
			return r;
		},

		// null, or the word for why it did not begin
		begin: (a) => {
			if (last()?.state == 'running')
				return 'running';
			/* what was before is over: who asks for something new waits for the answer to that */
			unlink(file);

			/* the program has all of it before this returns */
			const p = popen(`{ ${program} job <&3 >/dev/null 2>&1 & } 3<&0`, 'w'), text = sprintf('%J', a);
			const n = p?.write(text);

			p?.close();
			return n == length(text) ? null : 'failed';
		}
	};
};
