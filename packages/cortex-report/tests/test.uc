// Host tests for cortex.report: what is hidden and what must survive.
'use strict';

import * as rep from 'cortex.report';

let failed = 0, passed = 0;

function ok(cond, what) {
	if (cond) { passed++; return; }
	failed++;
	warn(`FAIL: ${what}\n`);
}

function has(s, x) { return index(s, x) >= 0; }

let r = rep.redactor([
	[ 'pppoe-user@isp.example', 'id' ], [ 'Sup3rS3cret!', 'secret' ], [ 'My Home WiFi', 'ssid' ],
	[ '+910000000001', 'id' ], [ 'ALCL0000ABCD', 'gpon-serial' ], [ 'johns-laptop', 'name' ],
	[ 'root', 'id' ], [ 'x', 'secret' ]
]);

let log = `Mon Dec  7 15:48:50 2026 daemon.warn pppd[11239]: Connected to 02:11:22:33:44:55 via interface pon0.100
Mon Dec  7 15:48:53 2026 daemon.notice pppd[11239]: local  IP address 100.64.0.10
Mon Dec  7 15:48:53 2026 daemon.notice pppd[11239]: remote IP address 203.0.113.9
Mon Dec  7 15:48:53 2026 daemon.notice pppd[11239]: remote IP address 81.2.69.160
Mon Dec  7 15:48:53 2026 daemon.notice pppd[11239]: primary   DNS address 172.16.0.53
Mon Dec  7 15:48:53 2026 daemon.notice pppd[11239]: secondary DNS address 8.8.8.8
Mon Dec  7 15:48:53 2026 daemon.notice pppd[11239]: local  LL address fe80::1234:5678:9abc:def0
Mon Dec  7 15:48:53 2026 daemon.info dnsmasq-dhcp[1]: DHCPACK(br-lan) 192.168.1.20 aa:bb:cc:dd:ee:ff johns-laptop
Mon Dec  7 15:48:54 2026 kern.info kernel: [29534.242495] gpon-onu 1fb64000.gpon-rxmon: stock_pre_o3: 0x1fb55090 0xa02000e0 -> 0xa02000e0
Mon Dec  7 15:48:54 2026 user.notice g2425g-fibre: serial ALCL0000ABCD loaded, other ALCLFFFF1234
Mon Dec  7 15:48:55 2026 daemon.info netifd: pppd args: plugin pppoe.so user "pppoe-user@isp.example" password "Sup3rS3cret!" nic-pon0.100
Mon Dec  7 15:48:55 2026 user.info hostapd: phy0-ap0: STA 3c:22:fb:00:11:22 IEEE 802.11: associated (ssid My Home WiFi)
Mon Dec  7 15:48:56 2026 user.info x: wan6 2a02:898:1234:5678::1/64 pd 2a02:898:1234:56ab::/56, server [2a01:4f8:c0:7f::3]:5060
Mon Dec  7 15:48:56 2026 user.info x: ula fdad:1234:5678::1 v4mapped ::ffff:81.2.69.160 doc 2001:db8::1 loop ::1 mc ff02::1
Mon Dec  7 15:48:57 2026 user.info x: version 23.2.2 kernel 6.18.12 r38665+51 time 07:42:01 bytes 1796610957 id 12:34:56
Mon Dec  7 15:48:58 2026 user.info x: wg peer key aGVsbG8gd29ybGQgdGhpcyBpcyBhIHRlc3Qga2V5MTI= mail a.b@example.com
Mon Dec  7 15:48:58 2026 user.info x: the root user`;

let o = r.text(log);
ok(!has(o, '02:11:22:33:44:55') && !has(o, '3c:22:fb:00:11:22') && has(o, '<mac-1>'), 'MACs hidden');
ok(!has(o, '100.64.0.10') && has(o, '<cgnat-1>'), 'CGNAT address hidden');
ok(!has(o, '81.2.69.160') && has(o, '<v4-1>'), 'public IPv4 hidden');
ok(has(o, '203.0.113.9') && has(o, '172.16.0.53') && has(o, '8.8.8.8'), 'documentation, private and public DNS kept');
ok(!has(o, '1234:5678:9abc') && has(o, 'fe80::<ll-1>'), 'link-local interface id hidden');
ok(!has(o, 'johns-laptop') && !has(o, 'DHCPACK') && !has(o, 'aa:bb:cc'), 'DHCP line dropped');
ok(has(o, '0x1fb55090 0xa02000e0') && has(o, '[29534.242495]') && has(o, '1fb64000.gpon-rxmon'), 'kernel hex and timestamps kept');
ok(!has(o, 'ALCL0000ABCD') && !has(o, 'ALCLFFFF1234') && has(o, '<gpon-serial-'), 'GPON serials hidden');
ok(!has(o, 'pppoe-user') && !has(o, 'Sup3rS3cret') && has(o, 'nic-pon0.100'), 'pppd credentials hidden');
ok(!has(o, 'My Home WiFi') && has(o, '<ssid-1>'), 'SSID hidden');
ok(has(o, '2a02:898:<v6-') && !has(o, '1234:5678::1') && !has(o, '56ab'), 'global IPv6 keeps the provider /32 only');
ok(has(o, '2a01:4f8:<v6-') && has(o, ']:5060'), 'bracketed IPv6 with port');
ok(!has(o, 'fdad:1234') && has(o, '<ula-1>'), 'ULA hidden');
ok(!has(o, '::ffff:81.2.69.160') && has(o, '2001:db8::1') && has(o, 'loop ::1') && has(o, 'ff02::1'), 'v4-mapped hidden, doc/loopback/multicast kept');
ok(has(o, 'version 23.2.2') && has(o, 'kernel 6.18.12') && has(o, 'r38665+51') && has(o, 'time 07:42:01') && has(o, 'bytes 1796610957') && has(o, 'id 12:34:56'), 'versions, times and counters kept');
ok(!has(o, 'aGVsbG8') && has(o, '<key-1>'), 'base64 key hidden');
ok(!has(o, 'a.b@example.com') && has(o, '<email-1>'), 'e-mail hidden');
ok(has(o, 'the root user'), 'generic values are not replaced');
ok(has(o, 'Mon Dec  7 15:48:58 2026'), 'log timestamps kept');
ok(r.counts.mac >= 2 && r.counts.secret >= 1, 'counts');

/* the same value, the same token */
let r2 = rep.redactor([]);
let t2 = r2.text('a 81.2.69.160 b 81.2.69.160 c 81.2.69.161');
ok(t2 == 'a <v4-1> b <v4-1> c <v4-2>', `stable tokens: ${t2}`);

/* SIP trace */
let sr = rep.redactor([ [ '+910000000001', 'id' ], [ '+910000000001@ka.ims.example.in', 'id' ] ]);
let sip = sr.text(`<--- Transmitting SIP request (512 bytes) to UDP:[2a01:4f8:c0:7f::3]:5060 --->
REGISTER sip:ka.ims.example.in:5060 SIP/2.0
Via: SIP/2.0/UDP [2a02:898:1234:5678::1]:5060;rport;branch=z9hG4bKPj1
From: <sip:+910000000001@ka.ims.example.in>;tag=abc
To: <sip:910000000001@ka.ims.example.in>
Contact: <sip:+910000000001@[2a02:898:1234:5678::1]:5060>
Authorization: Digest username="+910000000001@ka.ims.example.in", realm="ka.ims.example.in", nonce="n", response="deadbeef"
Proxy-Authorization: Digest username="x"
WWW-Authenticate: Digest realm="ka.ims.example.in", nonce="abc", algorithm=MD5
SIP/2.0 403 Forbidden
P-Asserted-Identity: <tel:9100000000022>`);
ok(!match(sip, /910000000001|9100000000022|deadbeef|1234:5678/), 'SIP: numbers, digest and our address hidden');
ok(has(sip, 'ka.ims.example.in') && has(sip, 'SIP/2.0 403 Forbidden') && has(sip, 'REGISTER sip:ka.ims.example.in:5060') && has(sip, 'algorithm=MD5'), 'SIP: provider domain, methods and status kept');
ok(has(sip, 'Authorization: <redacted>'), 'SIP: Authorization header replaced');
ok(has(sip, 'From: <sip:<phone-1>@ka.ims.example.in>') && has(sip, 'To: <sip:<phone-1>@ka.ims.example.in>') &&
	has(sip, 'Contact: <sip:<phone-1>@[2a02:898:'), `SIP: one token for the number, domain kept: ${sip}`);
ok(!has(sip, '<id-'), 'SIP: phone-number secrets are phone tokens');

/* the call trace: other people's numbers, bare */
let ct = rep.redactor([]).text(`INVITE sip:5550100002@ims.example.in:5060;user=phone SIP/2.0
From: "5550100006" <sip:5550100001@192.0.2.10:5060;user=phone>;tag=1
To: <tel:+915550100003>
SIP/2.0 486 Busy Here
m=audio 17422 RTP/AVP 0 101
a=rtpmap:0 PCMU/8000
Content-Length:   208`);
ok(!match(ct, /555010000[1-6]/), `call trace: every number hidden: ${ct}`);
ok(has(ct, 'SIP/2.0 486 Busy Here') && has(ct, 'm=audio 17422 RTP/AVP 0 101') && has(ct, 'a=rtpmap:0 PCMU/8000') && has(ct, 'Content-Length:   208'),
	'call trace: SDP, status and lengths kept');

/* a user@domain secret that is not a number: only the user part goes */
let ur = rep.redactor([ [ 'alice.home@sip.example.net', 'id' ] ]);
ok(ur.text('From: <sip:alice.home@sip.example.net>') == 'From: <sip:<id-1>@sip.example.net>', 'user@domain: domain kept');
ok(!rep.sensitive_option('g2425g-voice', 'domain') && rep.sensitive_option('ddns', 'domain'), 'voice domain is not private, ddns domain is');

/* SSH */
let kr = rep.redactor([]);
let kt = kr.text("dropbear[1]: Pubkey auth succeeded for 'root' with ssh-ed25519 key SHA256:vM9SJik+z/sLscHOhOFZDs6CAjxsOiJOBSSuDf0lUlx from 192.168.1.2:52576\n" +
	"key MD5:0a:1b:2c:3d:4e:5f:60:71:82:93:a4:b5:c6:d7:e8:f9 x\nroot_login: has_password=yes");
ok(!has(kt, 'vM9SJik') && has(kt, 'SHA256:<ssh-key-1>') && !has(kt, '0a:1b:2c') && has(kt, '192.168.1.2:52576'), `SSH fingerprints hidden: ${kt}`);
ok(has(kt, 'root_login: has_password=yes'), 'root password state kept');

/* versions that look like IPv4 */
let vr = rep.redactor([]);
let vt = vr.text('Standalone TAPI for DXS, version 81.2.69.4, (c) x\nfirmware v81.2.69.5 from 81.2.69.6');
ok(has(vt, 'version 81.2.69.4') && has(vt, 'v81.2.69.5') && has(vt, 'from <v4-1>'), `versions kept, addresses not: ${vt}`);

/* ipv6_kind */
ok(rep.ipv6_kind('15:48:44') == null && rep.ipv6_kind('12:34:56') == null && rep.ipv6_kind('a:b') == null, 'times are not IPv6');
ok(rep.ipv6_kind('2a02:898::1') == 'global' && rep.ipv6_kind('fe80::1') == 'link' && rep.ipv6_kind('::') == 'keep', 'ipv6_kind');
ok(rep.ipv6_kind('1:2:3:4:5:6:7:8:9') == null && rep.ipv6_kind('1::2::3') == null && rep.ipv6_kind('::ffff:1.2.3.4') == 'mapped', 'ipv6_kind edge cases');

/* sensitive options */
ok(rep.sensitive_option('network', 'password') && rep.sensitive_option('wireless', 'ssid') && rep.sensitive_option('dhcp', 'name') &&
	rep.sensitive_option('g2425g-voice', 'user') && rep.sensitive_option('g2425g-gpon', 'ploam_password'), 'sensitive options');
ok(!rep.sensitive_option('firewall', 'name') && !rep.sensitive_option('network', 'proto') && !rep.sensitive_option('g2425g-voice', 'registrar'), 'ordinary options');

print(`cortex-report: ${passed} passed, ${failed} failed\n`);
exit(failed ? 1 : 0);
