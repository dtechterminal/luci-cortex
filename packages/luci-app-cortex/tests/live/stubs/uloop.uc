'use strict';

import * as w from 'world';

export const timer = w.timer, interval = w.interval;
export const ULOOP_READ = 1;

export function init() { return true; };
export function run() { return 0; };
export function end() {};
export function handle() { return { delete: () => true }; };
export function process() { return null; };
export function signal(name, cb) { w.world().signals[name] = cb; };
