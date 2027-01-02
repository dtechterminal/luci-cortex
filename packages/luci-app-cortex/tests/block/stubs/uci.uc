// the firewall's settings of netns.sh: $RULES, as JSON
'use strict';
import { readfile } from 'fs';
export function cursor() {
	const all = json(readfile(getenv('RULES')) ?? '{}');
	return { load: () => true, foreach: (c, type, fn) => map(all[type] ?? [], (s) => fn(s)) };
};
