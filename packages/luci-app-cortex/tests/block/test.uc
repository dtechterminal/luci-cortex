// cortex.refused: which open connections the firewall's rules refuse
'use strict';

import { load, refused, next_turn } from 'cortex.refused';

let passed = 0, failed = 0;
const eq = (a, b, what) => {
	if (sprintf('%J', a) == sprintf('%J', b)) { passed++; return; }
	failed++;
	warn(`FAIL ${what}: ${a}, not ${b}\n`);
};

const TV = '02:00:00:00:00:C1', KID = { name: 'Kids', match: [ 'src_mac' ], entry: [ '02:00:00:00:00:b1', lc(TV) ] };
const fw = (rules, sets) => load({ load: () => true, foreach: (c, type, fn) => map(type == 'rule' ? rules : type == 'ipset' ? sets ?? [] : [], (s) => fn(s)) });
const conn = (o) => ({ proto: 'tcp', from: '192.0.2.20', to: '198.51.100.9', sport: 50000, dport: 443, mac: lc(TV), to_mac: null, src_zone: 'lan', dest_zone: 'wan', ...(o ?? {}) });
const MON = (h, m) => ({ wday: 1, sec: h * 3600 + (m ?? 0) * 60 });
const is = (want, what, rules, c, when, sets) => { const f = fw(rules, sets); eq(f ? refused(f, conn(c), when ?? MON(12)) : false, want, what); };

/* Clients > Block */
const BLOCK = { src: '*', src_mac: TV, dest: '*', proto: 'all', target: 'REJECT' };
is(true, 'a blocked device', [ BLOCK ]);
is(true, 'its IPv6', [ BLOCK ], { from: '2001:db8::20', to: '2001:db8:1::9' });
is(true, 'its UDP', [ BLOCK ], { proto: 'udp' });
is(false, 'another device', [ BLOCK ], { mac: '02:00:00:00:00:b1' });
is(false, 'a device whose address nobody knows', [ BLOCK ], { mac: null });
is(true, 'what somebody opened to a blocked device', [ BLOCK ], { from: '198.51.100.9', to: '192.0.2.20', mac: null, to_mac: TV, src_zone: 'wan', dest_zone: 'lan' });
is(false, 'switched off', [ { ...BLOCK, enabled: '0' } ]);
is(false, 'to the router itself', [ { ...BLOCK, dest: null } ]);

/* an object: No Internet */
const OFF = { src: '*', dest: 'wan', proto: 'all', target: 'REJECT', ipset: 'Kids src' };
is(true, 'a member of the object', [ OFF ], {}, null, [ KID ]);
is(false, 'not a member', [ OFF ], { mac: '02:00:00:00:00:d1' }, null, [ KID ]);
is(false, 'to another network at home', [ OFF ], { to: '192.0.2.130', dest_zone: 'iot' }, null, [ KID ]);
is(false, 'the object is switched off', [ OFF ], {}, null, [ { ...KID, enabled: '0' } ]);
is(false, 'the object is gone', [ OFF ]);
is(true, 'an object of addresses', [ OFF ], {}, null, [ { name: 'Kids', match: [ 'src_net' ], entry: [ '192.0.2.16/28' ] } ]);
is(false, 'IPv6 and an object of IPv4 addresses', [ OFF ], { from: '2001:db8::20' }, null, [ { name: 'Kids', match: [ 'src_net' ], entry: [ '192.0.2.16/28' ] } ]);
is(false, 'an object from a file', [ OFF ], {}, null, [ { ...KID, loadfile: '/etc/kids' } ]);
is(true, 'an object as the far side', [ { ...OFF, ipset: 'Far dest' } ], {}, null, [ { name: 'Far', match: [ 'dest_ip' ], entry: [ '198.51.100.9' ] } ]);

/* by the clock */
const NIGHT = { ...OFF, start_time: '21:00', stop_time: '07:00' };
is(false, 'before bedtime', [ NIGHT ], {}, MON(20, 59), [ KID ]);
is(true, 'at bedtime', [ NIGHT ], {}, MON(21), [ KID ]);
is(true, 'past midnight', [ NIGHT ], {}, MON(2), [ KID ]);
is(false, 'in the morning', [ NIGHT ], {}, MON(8), [ KID ]);
is(true, 'on its day', [ { ...NIGHT, weekdays: 'Mon Tue' } ], {}, MON(22), [ KID ]);
is(false, 'on another day', [ { ...NIGHT, weekdays: 'Wed' } ], {}, MON(22), [ KID ]);
is(true, 'whole days', [ { ...OFF, weekdays: 'mon' } ], {}, MON(1), [ KID ]);
const turn = (rules, when) => next_turn(fw(rules, [ KID ]), when);
eq(turn([ NIGHT ], MON(20, 59)), 60, 'the next turn: it begins');
eq(turn([ NIGHT ], MON(21)), 10 * 3600, 'it ends');
eq(turn([ { ...OFF, weekdays: 'Mon' } ], MON(23)), 3600, 'midnight, for a rule with days');
eq(turn([ OFF ], MON(23)), null, 'no rule with a time');

/* other rules, and their order */
const TO_IOT = { src: 'lan', dest: 'iot', target: 'DROP' };
is(true, 'from a zone', [ TO_IOT ], { dest_zone: 'iot' });
is(false, 'the answers of the other direction', [ TO_IOT ], { src_zone: 'iot', dest_zone: 'lan' });
is(false, 'a rule before it allows', [ { src: 'lan', dest: 'wan', dest_port: '443', target: 'ACCEPT' }, { src: 'lan', dest: 'wan', target: 'REJECT' } ]);
is(true, 'it allows another port', [ { src: 'lan', dest: 'wan', dest_port: '80 8000-8080', target: 'ACCEPT' }, { src: 'lan', dest: 'wan', target: 'REJECT' } ]);
is(true, 'rules from any zone are asked first', [ { src: 'lan', dest: 'wan', target: 'ACCEPT' }, { ...OFF } ], {}, null, [ KID ]);
is(false, 'TCP only', [ { src: 'lan', dest: 'wan', proto: 'tcp', target: 'REJECT' } ], { proto: 'udp' });
is(false, 'neither TCP nor UDP', [ { src: 'lan', dest: 'wan', proto: 'icmp', target: 'REJECT' } ]);
is(false, 'IPv6 only', [ { src: 'lan', dest: 'wan', family: 'ipv6', target: 'REJECT' } ]);
is(true, 'all but one address', [ { src: 'lan', dest: 'wan', src_ip: [ '!192.0.2.21' ], target: 'REJECT' } ]);
is(false, 'the one', [ { src: 'lan', dest: 'wan', src_ip: [ '!192.0.2.20' ], target: 'REJECT' } ]);
is(false, 'a mark cannot be told', [ { src: 'lan', dest: 'wan', mark: '0x1', target: 'REJECT' } ]);
is(false, 'nor what comes after a rule that may allow', [ { src: 'lan', dest: 'wan', mark: '0x1', target: 'ACCEPT' }, { src: 'lan', dest: 'wan', target: 'REJECT' } ]);
is(true, 'a mark of a rule for others does not matter', [ { src: 'iot', dest: 'wan', mark: '0x1', target: 'ACCEPT' }, { src: 'lan', dest: 'wan', target: 'REJECT' } ]);
eq(fw([ { src: 'lan', dest: 'wan', target: 'ACCEPT' } ]), null, 'nothing refuses');

print(`refused: ${passed} passed, ${failed} failed\n`);
exit(failed ? 1 : 0);
