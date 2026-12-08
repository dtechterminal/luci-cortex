// Host tests for the ucode modules of the WAN/ISP rpcd: cortex.isp (cache
// layout, ASN name shortening) and cortex.netdev. Run by run.sh:
//   ucode -S -L <root>/usr/share/ucode/*.uc isp.uc <asn-words.txt> <names.json>
// names.json: { "<organisation>": "<what gen-asn-names.py short() makes of it>" }
'use strict';

import { readfile } from 'fs';
import * as isp from 'cortex.isp';
import { valid_netdev } from 'cortex.netdev';

let fail = 0;
function eq(a, b, what) {
	if (sprintf('%J', a) != sprintf('%J', b)) {
		warn(`FAIL ${what}: ${sprintf('%J', a)} != ${sprintf('%J', b)}\n`);
		fail++;
	}
}

/* the cache layout is a contract (the firmware's voice generator reads it) */
eq(isp.paths(), { out: '/tmp/cortex/isp.json', run: '/tmp/cortex/isp.running', attempt: '/tmp/cortex/isp.attempt' }, 'paths()');
eq(isp.paths('eth1.7').out, '/tmp/cortex/isp-eth1.7.json', 'paths(dev)');
eq(map([ 'isp.json', 'isp.attempt', 'isp-eth1.json', 'isp-eth1.attempt', 'isp.running', 'isp-eth1.running', 'isp.json.tmp', 'other.json' ],
	(f) => match(f, isp.CLEAN) != null), [ true, true, true, true, false, false, false, false ], 'CLEAN');
eq(isp.RUNNING > isp.TIMEOUT, true, 'a running marker outlives the fetch timeout');

eq(map([ 'eth1', 'pppoe-wan', 'lan4.7', '', 'abcdefghijklmnop', 'a b', "a'b", null, '@wan' ], valid_netdev),
	[ true, true, true, false, false, false, false, false, false ], 'valid_netdev');
eq(valid_netdev('abcdefghijklmno'), true, '15 characters');

/* the router's fallback names are the generator's */
const words = isp.asn_words(ARGV[0]);
const want = json(readfile(ARGV[1]));

eq(words != null && length(keys(words.tail)) > 50 && length(keys(words.legal)) > 3, true, 'word lists read');
for (let org, name in want)
	eq(isp.short_name(org, words), name, `short_name(${org})`);
eq(isp.short_name('Example Networks Ltd', null), 'Example Networks Ltd', 'no word lists: as it is');
eq(isp.asn_words('/nonexistent/asn-words.txt'), null, 'missing file');

if (fail)
	exit(1);
print('ok   cortex.isp, cortex.netdev\n');
