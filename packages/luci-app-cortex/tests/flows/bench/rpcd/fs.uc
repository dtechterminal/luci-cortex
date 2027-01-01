// The bench's fs: the real one, with the files of router.json ("_files") in place.
'use strict';

import * as real from 'realfs';

const files = json(real.readfile(getenv('BENCH') + '/router.json'))._files;

export function readfile(p, n) { return p == '/proc/mounts' ? (getenv('BENCH_DRIVE') ? `/dev/sda1 ${getenv('BENCH_DRIVE')} ext4 rw 0 0\n` : '') : files[p] ?? real.readfile(p, n); };
export function writefile(p, d) { return real.writefile(p, d); };
/* BENCH_DRIVE: a router with a USB port; the folder is there when a drive is plugged in */
export function access(p, m) { return p == '/usr/sbin/cortex-nas' ? !!getenv('BENCH_DRIVE') : real.access(p, m); };
export function lsdir(p) { return p == '/sys/bus/usb/devices' ? (getenv('BENCH_DRIVE') ? [ 'usb1' ] : []) : real.lsdir(p); };
export function stat(p) { return real.stat(p); };
export function open(p, m) { return real.open(p, m); };
/* a drive, when the bench has one (BENCH_DRIVE) */
export function popen(c, m) { return real.popen(match(c, /^block info/) ? `echo '/dev/sda1: UUID="1234-ABCD" LABEL="Stick" TYPE="ext4"'` : c, m); };
export function basename(p) { return real.basename(p); };
export function dirname(p) { return real.dirname(p); };
