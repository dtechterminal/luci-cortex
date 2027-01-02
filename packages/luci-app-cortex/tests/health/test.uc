// cortex.health: line format, parser; keep.d/luci-app-cortex: the files it must keep
'use strict';

import { readfile } from 'fs';
import { LOG, LOG_OLD, TARGET, format, parse, measurable, passed as through, default_dev } from 'cortex.health';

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
eq(through("pppoept") && !through("pppoe") && !through(null), true, 'passed: a WAN in passthrough');
const R0 = 'Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\n';
eq(default_dev(R0 + 'wanb\t00000000\t0100000A\t0003\t0\t0\t20\t00000000\t0\nbr-lan\t00000000\t0100000A\t0003\t0\t0\t0\t00000000\t0\nbr-lan\t00000000\t0\t1\t0\t0\t0\t00FFFFFF\t0\n'), 'br-lan', 'default_dev: the lowest metric');
eq(default_dev(R0), null, 'default_dev: no way out');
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
