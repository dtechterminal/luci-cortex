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

/* a line that is passed on: only the provider's part of its prefix, and the answers of nslookup */
eq(map([ '2001:db8:2:100::/56', '2001:db8::1', 'fd00::/8', 'fe80::1', '192.0.2.1', '', null, "2001:db8::'; x" ], isp.provider_part),
	[ '20010db8', '20010db8', null, null, null, null, null, null ], 'provider_part()');
eq(isp.origin_name('20010db8'), '8.b.d.0.1.0.0.2.origin6.asn.cymru.com', 'origin_name()');
eq(map([ '20010db', '20010db8;x', null ], isp.origin_name), [ null, null, null ], 'origin_name() of anything else');
eq(isp.origin_asn('Server:\t127.0.0.1\n8.b.d.0.origin6.asn.cymru.com\ttext = "64496 64497 | 2001:db8::/32 | ZZ | example | 2020-01-01"\n'), 64496, 'origin_asn()');
eq(map([ '', null, "** server can't find it: NXDOMAIN", 'text = "x"' ], isp.origin_asn), [ null, null, null, null ], 'origin_asn() without an answer');
eq(isp.as_org('text = "64496 | ZZ | example | 2020-01-01 | EXAMPLE-AS - Example Net Ltd, ZZ"'), 'Example Net Ltd', 'as_org()');
eq(isp.as_org('text = "64496 | ZZ | example | 2020-01-01 | EXAMPLE-NET-AP Example Net Ltd, ZZ"'), 'Example Net Ltd', 'as_org() as APNIC writes it');
eq(isp.as_org('text = "64496 | ZZ | example | 2020-01-01 | EXAMPLE, ZZ"'), 'EXAMPLE', 'as_org() of a short one');
eq([ match('isp-@passed.json', isp.CLEAN) != null, valid_netdev(isp.PASSED) ], [ true, false ], 'its files go when the lookup is off; no device has its name');

if (fail)
	exit(1);
print('ok   cortex.isp, cortex.netdev\n');
