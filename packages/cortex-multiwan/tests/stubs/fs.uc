// Test stub of the fs module: readfile answers from global.FILES.
'use strict';

export function readfile(p) {
	return global.FILES?.[p];
}
