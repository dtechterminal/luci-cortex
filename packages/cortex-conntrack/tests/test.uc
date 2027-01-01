// cortex.conntrack on files that look like /proc/net/nf_conntrack
'use strict';

import * as fs from 'fs';
import * as ct from 'cortex.conntrack';

let passed = 0, failed = 0;

function eq(a, b, what) {
	const x = sprintf('%J', a), y = sprintf('%J', b);

	if (x == y)
		passed++;
	else {
		failed++;
		warn(`FAIL ${what}: ${x}, not ${y}\n`);
	}
}

const CT = `${TMP}/ct`, TV = '02:00:00:00:00:C1', PC = '02:00:00:00:00:B1';
const write = (...l) => fs.writefile(CT, join('\n', l) + '\n');
const WEB = (sent, got, flags) => `ipv4     2 tcp      6 431999 ESTABLISHED src=192.0.2.20 dst=198.51.100.9 sport=50000 dport=443 packets=3 bytes=${sent} src=198.51.100.9 dst=203.0.113.5 sport=443 dport=50000 packets=4 bytes=${got} [ASSURED] ${flags ?? ''}mark=0 zone=0 use=2`;

fs.writefile(`${TMP}/protocols`, '6 443 HTTPS\n17 53 DNS\n1 0 ICMP\nrubbish\n');
const begin = () => {
	ct.setup({ path: CT, protocols: `${TMP}/protocols`, nets: [ [ 0xc0000200, 0xffffff00 ] ] });
	ct.who({ '192.0.2.20': TV, '192.0.2.10': PC, '2001:db8::20': TV, 'nonsense': PC, '192.0.2.99': 'no mac', '192.0.2.98': null });
};

eq(ct.round(0), null, 'not set up');
begin();
eq(ct.round(0), null, 'no such file');

/* rates */
write(WEB(300, 4000));
let r = ct.round(1000, true);
eq([ r.rates, r.sums, r.zeros, r.missed ], [ null, { [`${TV} 6 443`]: [ 4000, 300, 0, 0 ] }, 0, false ], 'the first round: no rate yet, the sums');
write(WEB(1300, 9000));
r = ct.round(3000, true);
eq([ r.rates, r.sums ], [ { [TV]: [ 20000, 4000, 0 ] }, { [`${TV} 6 443`]: [ 9000, 1300, 0, 0 ] } ], 'bit/s of 2 seconds');
r = ct.round(5000, true);
eq([ r.rates, r.sums ], [ { [TV]: [ 0, 0, 0 ] }, {} ], 'nothing moved');
eq(ct.round(7000, true, true).sums, { [`${TV} 6 443`]: [ 9000, 1300, 0, 0 ] }, 'all of it when asked');
write(WEB(1300, 9500));
r = ct.round(7000);
eq([ r.rates[TV], r.sums ], [ [ 0, 0, 0 ], null ], 'twice at the same time: no division by zero');

/* nlbwmon: to zero */
begin();
write(WEB(0, 1000));
ct.round(1000, true);
write(WEB(0, 3000));
ct.round(3000, true);
write(WEB(0, 500));
r = ct.round(5000, true);
eq([ r.rates[TV], r.zeros, r.sums ], [ [ 8000, 0, 0 ], 1, { [`${TV} 6 443`]: [ 3500, 0, 3000, 0 ] } ], 'booked and set to zero: the rate goes on');
write(WEB(0, 2500));
eq(ct.round(7000, true).rates[TV], [ 8000, 0, 0 ], 'and on');
write('');
r = ct.round(9000, true);
eq([ r.rates, r.sums ], [ {}, { [`${TV} 6 443`]: [ 5500, 0, 5500, 0 ] } ], 'ended: all is booked');

/* kinds of connections */
begin();
write(
	'ipv6     10 udp      17 29 src=2001:0db8:0000:0000:0000:0000:0000:0020 dst=2001:0db8:ffff:0000:0000:0000:0000:0001 sport=5 dport=53 packets=1 bytes=70 src=2001:0db8:ffff:0000:0000:0000:0000:0001 dst=2001:0db8:0000:0000:0000:0000:0000:0020 sport=53 dport=5 packets=1 bytes=200 mark=0 use=2',
	'ipv4     2 icmp     1 29 src=192.0.2.10 dst=198.51.100.9 type=8 code=0 id=1 packets=1 bytes=84 src=198.51.100.9 dst=203.0.113.5 type=0 code=0 id=1 packets=2 bytes=168 mark=0 use=2',
	'ipv4     2 unknown  50 100 src=192.0.2.10 dst=198.51.100.9 packets=5 bytes=500 [UNREPLIED] src=198.51.100.9 dst=203.0.113.5 packets=0 bytes=0 mark=0 use=2',
	// from outside to a server here (port forwarding)
	'ipv4     2 tcp      6 100 ESTABLISHED src=198.51.100.77 dst=203.0.113.5 sport=4000 dport=8443 packets=1 bytes=11 src=192.0.2.10 dst=198.51.100.77 sport=443 dport=4000 packets=1 bytes=22 [ASSURED] mark=0 use=2',
	// between two devices here: nlbwmon does not book it
	'ipv4     2 tcp      6 100 ESTABLISHED src=192.0.2.10 dst=192.0.2.20 sport=4000 dport=445 packets=1 bytes=1 src=192.0.2.20 dst=192.0.2.10 sport=445 dport=4000 packets=1 bytes=2 [ASSURED] mark=0 use=2',
	// the router's own
	'ipv4     2 udp      17 29 src=203.0.113.5 dst=198.51.100.9 sport=5 dport=53 packets=1 bytes=70 src=198.51.100.9 dst=203.0.113.5 sport=53 dport=5 packets=1 bytes=200 mark=0 use=2',
	// in hardware: without a time
	'ipv4     2 udp      17 src=192.0.2.10 dst=198.51.100.9 sport=6 dport=9999 packets=1 bytes=7 src=198.51.100.9 dst=203.0.113.5 sport=9999 dport=6 packets=1 bytes=9 [HW_OFFLOAD] mark=0 use=2');
r = ct.round(1000, true);
eq(r.sums, { [`${TV} 17 53`]: [ 200, 70, 0, 0 ], [`${PC} 1 0`]: [ 168, 84, 0, 0 ], [`${PC} 0 0`]: [ 9, 507, 0, 0 ], [`${PC} 6 443`]: [ 11, 22, 0, 0 ] },
	'IPv6, a ping, other protocols, port forwarding, unknown services');
eq([ r.hw, r.missed ], [ 2, false ], 'two directions in hardware');
ct.who({ '192.0.2.20': TV });
eq(ct.round(2000).missed, true, 'a device that nobody named');

/* a device nlbwmon does not know (behind a passthrough): a rate, no sums */
begin();
ct.who({ '198.51.100.50': PC, '192.0.2.20': TV, '2001:db8:1::5': PC }, { '198.51.100.50': true, '2001:db8:1::5': true });
const PASS = (got) => write(`ipv4     2 tcp      6 100 ESTABLISHED src=198.51.100.50 dst=203.0.113.80 sport=4000 dport=443 packets=1 bytes=0 src=203.0.113.80 dst=198.51.100.50 sport=443 dport=4000 packets=1 bytes=${got} [ASSURED] mark=0 use=2`,
	`ipv6     10 udp      17 29 src=2001:0db8:0001:0000:0000:0000:0000:0005 dst=2001:0db8:ffff:0000:0000:0000:0000:0001 sport=5 dport=53 packets=1 bytes=70 src=2001:0db8:ffff:0000:0000:0000:0000:0001 dst=2001:0db8:0001:0000:0000:0000:0000:0005 sport=53 dport=5 packets=1 bytes=200 mark=0 use=2`,
	// to it, from a device that is booked
	`ipv4     2 tcp      6 100 ESTABLISHED src=192.0.2.20 dst=198.51.100.50 sport=4001 dport=443 packets=1 bytes=30 src=198.51.100.50 dst=192.0.2.20 sport=443 dport=4001 packets=1 bytes=40 [ASSURED] mark=0 use=2`);
PASS(1000);
eq(ct.round(1000, true).sums, { [`${TV} 6 443`]: [ 40, 30, 0, 0 ] }, 'not in the sums, also as the other end');
PASS(3000);
eq(ct.round(2000, true).rates[PC], [ 16000, 0, 0 ], 'but it has a rate');

/* in hardware the counters come every 3 to 4 s */
begin();
const at = { '1': 1000, '4': 5000, '8': 9000, '12': 13000 };
let n = 1000, seen = [];
for (let t = 1; t <= 14; t += 2) {
	for (let k, v in at) if (+k <= t) n = v;
	write(WEB(0, n, '[HW_OFFLOAD] '));
	push(seen, ct.round(t * 1000)?.rates?.[TV]?.[0]);
}
eq(slice(seen, 3), [ 8000, 8000, 8000, 8000 ], `steady in between (${seen})`);
for (let t = 15; t <= 27; t += 2)
	r = ct.round(t * 1000);
eq(r.rates[TV], [ 0, 0, 1 ], 'and zero in the end');

/* rubbish */
begin();
write('', 'x', ' src= src= src=', 'ipv4     2 tcp      6 1 X src=192.0.2.20 dst=', 'ipv4     2 tcp      6 1 X src=192.0.2.20 dst=1.2.3.4 sport=1 dport=2 src=1.2.3.4 dst=5.6.7.8 sport=2 dport=1 use=2',
	'ipv4     2 tcp      6 1 X src=999.0.2.20 dst=1.2.3.4 sport=1 dport=2 packets=1 bytes=1 src=1.2.3.4 dst=5.6.7.8 sport=2 dport=1 packets=1 bytes=1',
	join('', map(split(sprintf('%40000s', ''), ''), () => 'a')), WEB(1, 2));
eq(ct.round(1000, true).sums, { [`${TV} 6 443`]: [ 2, 1, 0, 0 ] }, 'lines nobody understands are left out');
let seed = 7;
const any = (m) => (seed = (seed * 1103515245 + 12345) % 2147483648) % m;
for (let i = 0; i < 300; i++) {
	let t = WEB(any(99999), any(99999)) + '\n' + WEB(5, 5);
	const cut = any(length(t)), len = any(30);
	write(substr(t, 0, cut) + chr(any(255) + 1, any(255) + 1) + substr(t, cut + len));
	ct.round(2000 + i * 500, true);
}
passed++;

/* many */
const N = 8000;
const many = (b) => fs.writefile(CT, join('', map(split(sprintf('%' + (N - 1) + 's', ''), ''), (x, i) =>
	`ipv4     2 tcp      6 431999 ESTABLISHED src=192.0.2.${i % 2 ? 10 : 20} dst=198.51.100.9 sport=${i} dport=443 packets=3 bytes=${b} src=198.51.100.9 dst=203.0.113.5 sport=443 dport=${i} packets=4 bytes=${b * 2} [ASSURED] mark=0 zone=0 use=2\n`)));
begin();
many(1000);
ct.round(1000, true);
many(2000);
const t0 = clock(true);
r = ct.round(3000, true);
const t1 = clock(true), ms = (t1[0] - t0[0]) * 1000 + (t1[1] - t0[1]) / 1e6;
const close = (v) => v > 31990000 && v < 32010000;
eq([ close(r.rates[TV][0]), close(r.rates[PC][0]) ], [ true, true ], `many connections (${r.rates})`);
if (ms > 1000) {
	failed++;
	warn(`FAIL ${N} connections took ${ms} ms\n`);
}

ct.reset();
eq(ct.round(1), null, 'after reset()');
printf('conntrack: %d passed, %d failed (%d connections in %.1f ms)\n', passed, failed, N, ms);
exit(failed ? 1 : 0);
