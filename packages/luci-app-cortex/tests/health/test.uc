// cortex.health: line format, parser; keep.d/luci-app-cortex: the files it must keep
'use strict';

import { readfile } from 'fs';
import { LOG, LOG_OLD, TARGET, format, parse, measurable } from 'cortex.health';

let failed = 0, passed = 0;

function eq(got, want, what) {
	const g = sprintf('%J', got), w = sprintf('%J', want);

	if (g == w) {
		passed++;
	}
	else {
		failed++;
		warn(sprintf('FAIL %s\n   got:  %s\n   want: %s\n', what, g, w));
	}
}

eq(format(3600, 'wan', 12.345), '3600 wan 12.3', 'format: ms with one decimal');
eq(format(3600, 'wan', null), '3600 wan down', 'format: down');
eq(parse('3600 wan 12.3'), [ 3600, 'wan', 12.3 ], 'parse: a measured hour');
eq(parse('3600 wan_b down'), [ 3600, 'wan_b', null ], 'parse: down');
eq(parse(format(7200, 'wwan', 4)), [ 7200, 'wwan', 4.0 ], 'parse(format())');
eq(parse('3600 wan'), null, 'parse: too few fields');
eq(parse('3600 w-an 1'), null, 'parse: not an interface name');
eq(parse(''), null, 'parse: empty');
eq(measurable('pppoe') && measurable('dhcp') && measurable(null), true, 'measurable: a WAN with addresses');
eq(measurable('none'), false, 'measurable: not a WAN in Bridge mode (proto none)');
eq(measurable('pppoept'), false, 'measurable: not a WAN in passthrough (the router behind has its address)');
eq(type(TARGET.name) == 'string' && match(TARGET.host, /^[0-9.]+$/) != null && TARGET.count > 0, true, 'target: name, address, count');

const keep = split(readfile(PKG + '/root/lib/upgrade/keep.d/luci-app-cortex') ?? '', '\n');
eq(index(keep, LOG_OLD) >= 0, true, 'keep.d/luci-app-cortex keeps LOG_OLD');
eq(match(LOG, /^\/var\/run\//) != null, true, 'LOG is in memory');

/* and the custom logo directory of cortex-brand.uc (DIR) */
const brand = readfile(PKG + '/root/usr/share/rpcd/ucode/cortex-brand.uc') ?? '';
const dir = match(brand, /const DIR = '([^']+)'/)?.[1];

eq(dir != null && index(keep, dir + '/') >= 0, true, 'keep.d/luci-app-cortex keeps cortex-brand.uc DIR');

printf('%d passed, %d failed\n', passed, failed);
exit(failed ? 1 : 0);
