// A stand-in for the firmware's g2425g.voice (g2425g-voice): only what
// cortex-report reads, with made-up paths so the tests see them used.
'use strict';

export const ASTERISK_BIN = '/opt/test/asterisk';
export const ETC_DIR = '/opt/test/etc/asterisk';
export const STATE_DIR = '/opt/test/run/voice';
export const CALL_TRACE = '/opt/test/log/calltrace.log';

export function cwmp_paths(root) {
	return { state: `${root ?? ''}/opt/test/run/cwmp` };
}
