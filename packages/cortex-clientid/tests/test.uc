// Host-side unit tests for the cortex-clientid parsers and classifier.
// Run with tests/run.sh. Fixtures are synthetic: documentation address
// ranges (192.0.2.0/24, 198.51.100.0/24, MAC 00:00:5E:00:53:xx) and
// made-up host names.
'use strict';

import * as fs from 'fs';
import * as dns from 'cortex.clientid.dns';
import * as dhcp from 'cortex.clientid.dhcp';
import * as mdns from 'cortex.clientid.mdns';
import * as oui from 'cortex.clientid.oui';
import * as cls from 'cortex.clientid.classify';
import * as hist from 'cortex.clientid.history';
import * as air from 'cortex.clientid.air';
import * as links from 'cortex.clientid.links';
import * as fp from 'cortex.clientid.fingerprint';
import * as presence from 'cortex.clientid.presence';
import * as st from 'cortex.clientid.state';
import * as choice from 'cortex.clientid.override';
import { be16, ip4bytes, normmac, is_private_mac, clean } from 'cortex.clientid.wire';

let failed = 0, passed = 0, group = '';

function eq(got, want, what) {
	const g = sprintf('%J', got), w = sprintf('%J', want);

	if (g == w) {
		passed++;
	}
	else {
		failed++;
		warn(sprintf('FAIL [%s] %s\n   got:  %s\n   want: %s\n', group, what, g, w));
	}
}

function ok(cond, what) {
	eq(!!cond, true, what);
}

function section(n) {
	group = n;
}

function bytes(...l) {
	return chr(...l);
}

/* ------------------------------------------------------------ fixtures */

const MAC1 = '00:00:5E:00:53:01';

function macbytes(m) {
	return chr(...map(split(m, ':'), (h) => int(h, 16)));
}

function dhcp_opt(code, val) {
	return chr(code, length(val)) + val;
}

// A BOOTP/DHCP message: fields given, options as a raw string.
function dhcp_pkt(op, mac, ciaddr, yiaddr, opts) {
	let p = chr(op, 1, 6, 0) + bytes(0x12, 0x34, 0x56, 0x78) + be16(0) + be16(0x8000);

	p += ip4bytes(ciaddr ?? '0.0.0.0') + ip4bytes(yiaddr ?? '0.0.0.0') + ip4bytes('0.0.0.0') + ip4bytes('0.0.0.0');
	p += macbytes(mac);

	while (length(p) < 236)
		p += chr(0);

	return p + bytes(99, 130, 83, 99) + opts + chr(255);
}

function name(n) {
	return dns.encode_name(n);
}

function rr(owner, t, cls_, ttl, rdata) {
	return owner + be16(t) + be16(cls_) + be16(0) + be16(ttl) + be16(length(rdata)) + rdata;
}

function txt(...strs) {
	return join('', map(strs, (s) => chr(length(s)) + s));
}

function dns_hdr(id, flags, qd, an, ns, ar) {
	return be16(id) + be16(flags) + be16(qd) + be16(an) + be16(ns) + be16(ar);
}

/* ------------------------------------------------------------ wire */

section('wire');
eq(normmac('00-00-5e-00-53-01'), MAC1, 'normmac dashes');
eq(normmac('00005E005301'), MAC1, 'normmac bare');
eq(normmac('0000.5e00.5301'), MAC1, 'normmac cisco');
eq(normmac('00:00:5E:00:53'), null, 'normmac short');
eq(normmac('zz:00:5E:00:53:01'), null, 'normmac garbage');
eq(is_private_mac('02:00:5E:00:53:01'), true, 'locally administered');
eq(is_private_mac('DA:A1:19:00:00:01'), true, 'randomised (x2/x6/xA/xE)');
eq(is_private_mac(MAC1), false, 'universal');
eq(clean('  a\x01b\x7f  c  '), 'a b c', 'clean control chars');
eq(clean('Ünïcode-ñame', 4), 'Ün', 'clean cuts on UTF-8 boundary');

/* ------------------------------------------------------------ DHCP */

section('dhcp');
{
	const opts = dhcp_opt(53, chr(1)) +
		dhcp_opt(61, chr(1) + macbytes(MAC1)) +
		dhcp_opt(12, 'Test-Pixel-8-Pro') +
		dhcp_opt(60, 'android-dhcp-14') +
		dhcp_opt(55, bytes(1, 3, 6, 15, 26, 28, 51, 58, 59, 43, 114, 108)) +
		dhcp_opt(57, be16(1500)) +
		dhcp_opt(50, ip4bytes('192.0.2.23'));
	const r = dhcp.parse(dhcp_pkt(1, MAC1, null, null, opts));

	eq(r.op, 'request', 'op');
	eq(r.type, 'discover', 'message type');
	eq(r.chaddr, MAC1, 'chaddr');
	eq(r.hostname, 'Test-Pixel-8-Pro', 'option 12');
	eq(r.vendor_class, 'android-dhcp-14', 'option 60');
	eq(r.prl, [ 1, 3, 6, 15, 26, 28, 51, 58, 59, 43, 114, 108 ], 'option 55');
	eq(r.client_id, '0100005e005301', 'option 61');
	eq(r.requested_ip, '192.0.2.23', 'option 50');
	eq(r.max_size, 1500, 'option 57');
	eq(dhcp.client_ip(r), null, 'no confirmed address in a DISCOVER');
}
{
	// REQUEST with ciaddr (renewal), FQDN option with DNS encoding, RFC 3004 user class
	const fq = chr(0x05, 0, 0) + dns.encode_name('test-laptop.example.test');
	const uc = chr(4) + 'iPXE' + chr(7) + 'gPXE-ok';
	const opts = dhcp_opt(53, chr(3)) + dhcp_opt(81, fq) + dhcp_opt(77, uc) + dhcp_opt(60, 'MSFT 5.0') +
		dhcp_opt(55, bytes(1, 3, 6, 15, 31, 33, 43, 44, 46, 47, 119, 121, 249, 252));
	const r = dhcp.parse(dhcp_pkt(1, MAC1, '192.0.2.40', null, opts));

	eq(r.type, 'request', 'request type');
	eq(r.fqdn, 'test-laptop.example.test', 'option 81 (encoded)');
	eq(r.user_class, [ 'iPXE', 'gPXE-ok' ], 'option 77 (RFC 3004)');
	eq(dhcp.client_ip(r), '192.0.2.40', 'ciaddr is the client address');
}
{
	// ASCII FQDN, plain-string user class, option split over two instances (RFC 3396)
	const opts = dhcp_opt(53, chr(8)) + dhcp_opt(81, chr(0, 0, 0) + 'host-a.example.test') +
		dhcp_opt(77, 'plainclass') + dhcp_opt(12, 'Split') + dhcp_opt(12, '-Name');
	const r = dhcp.parse(dhcp_pkt(1, MAC1, null, null, opts));

	eq(r.type, 'inform', 'inform');
	eq(r.fqdn, 'host-a.example.test', 'option 81 (ASCII)');
	eq(r.user_class, [ 'plainclass' ], 'option 77 plain string');
	eq(r.hostname, 'Split-Name', 'concatenated option 12');
}
{
	// server ACK hands out an address
	const opts = dhcp_opt(53, chr(5)) + dhcp_opt(54, ip4bytes('192.0.2.1'));
	const r = dhcp.parse(dhcp_pkt(2, MAC1, null, '192.0.2.77', opts));

	eq([ r.op, r.type, r.server_id, dhcp.client_ip(r) ], [ 'reply', 'ack', '192.0.2.1', '192.0.2.77' ], 'ack');
}
{
	const good = dhcp_pkt(1, MAC1, null, null, dhcp_opt(53, chr(1)));

	eq(dhcp.parse(substr(good, 0, 200)), null, 'truncated packet');
	eq(dhcp.parse(substr(good, 0, 236) + bytes(1, 2, 3, 4) + chr(255)), null, 'bad magic cookie');
	eq(dhcp.parse(chr(1, 6, 6) + substr(good, 3)), null, 'not ethernet');

	// option running past the end is ignored, earlier ones survive
	const r = dhcp.parse(substr(good, 0, length(good) - 1) + dhcp_opt(12, 'ok') + chr(60, 200) + 'short');

	eq(r?.hostname, 'ok', 'overlong option ignored');
	eq(r?.vendor_class, null, 'overlong option dropped');

	// hostile hostname bytes are cleaned
	const r2 = dhcp.parse(dhcp_pkt(1, MAC1, null, null, dhcp_opt(53, chr(1)) + dhcp_opt(12, 'bad\x00\x1b[31mname')));

	eq(r2.hostname, 'bad [31mname', 'control bytes stripped');
}

/* ------------------------------------------------------------ DNS / mDNS */

section('dns');
{
	const q = dns.ptr_query(0x4242, '192.0.2.5');
	const m = dns.parse(q);

	eq(m.id, 0x4242, 'query id');
	eq(m.qr, false, 'is a query');
	eq(join('.', m.questions[0].labels), '5.2.0.192.in-addr.arpa', 'reverse name');
	eq(m.questions[0].type, dns.T_PTR, 'PTR question');

	// unicast answer with a compression pointer back to the question
	const qname = name('5.2.0.192.in-addr.arpa');
	const ans = dns_hdr(0x4242, 0x8180, 1, 1, 0, 0) + qname + be16(12) + be16(1) +
		rr(chr(0xc0, 12), 12, 1, 600, name('Test-Host.example.test'));

	eq(dns.ptr_answer(dns.parse(ans)), 'Test-Host.example.test', 'PTR answer');

	const nx = dns_hdr(0x4242, 0x8183, 1, 0, 0, 0) + qname + be16(12) + be16(1);

	eq(dns.ptr_answer(dns.parse(nx)), null, 'NXDOMAIN');

	// pointer loop must not hang
	const loop = dns_hdr(1, 0x8400, 0, 1, 0, 0) + chr(0xc0, 12) + be16(1) + be16(1) + be16(0) + be16(1) + be16(4) + ip4bytes('192.0.2.9');

	eq(length(dns.parse(loop).records), 0, 'compression loop rejected');
	eq(dns.parse('short'), null, 'short message');
	eq(dns.reverse_addr(split('9.2.0.192.in-addr.arpa', '.')), '192.0.2.9', 'reverse_addr');
	eq(dns.reverse_addr(split('999.2.0.192.in-addr.arpa', '.')), null, 'reverse_addr range');
}

section('mdns');
{
	// An Apple TV style response: PTR, SRV, TXT, A, plus a device-info TXT
	// and a reverse PTR, with compression pointers into earlier names.
	const inst = chr(11) + 'Living Room' + name('_airplay._tcp.local');
	const svc_off = 12 + length(name('_airplay._tcp.local')) + 10 + 1 + 11;   // offset of "_airplay._tcp.local" inside the PTR rdata
	const host = name('Test-AppleTV.local');
	let body = '';

	body += rr(name('_airplay._tcp.local'), dns.T_PTR, 1, 4500, inst);
	body += rr(chr(11) + 'Living Room' + chr(0xc0 | (svc_off >> 8), svc_off & 255), dns.T_SRV, 0x8001, 120,
		be16(0) + be16(0) + be16(7000) + host);
	body += rr(chr(11) + 'Living Room' + chr(0xc0 | (svc_off >> 8), svc_off & 255), dns.T_TXT, 0x8001, 4500,
		txt('model=AppleTV14,1', 'deviceid=00:00:5E:00:53:99', 'features=0x1', 'srcvers=800.1'));
	body += rr(host, dns.T_A, 0x8001, 120, ip4bytes('192.0.2.50'));
	body += rr(chr(11) + 'Living Room' + name('_device-info._tcp.local'), dns.T_TXT, 1, 4500, txt('model=J305AP'));
	body += rr(name('50.2.0.192.in-addr.arpa'), dns.T_PTR, 0x8001, 120, host);
	body += rr(name('_services._dns-sd._udp.local'), dns.T_PTR, 1, 4500, name('_raop._tcp.local'));

	const pkt = dns_hdr(0, 0x8400, 0, 7, 0, 0) + body;
	const m = dns.parse(pkt);

	eq(length(m.records), 7, 'all records parsed');

	const f = mdns.extract(m);
	const k = 'living room._airplay._tcp.local';

	eq(f.hosts, { 'test-appletv.local': [ '192.0.2.50' ] }, 'A record');
	eq(f.rev, { '192.0.2.50': 'test-appletv.local' }, 'reverse PTR');
	eq(f.services[k]?.type, '_airplay._tcp', 'service type');
	eq(f.services[k]?.instance, 'Living Room', 'instance');
	eq(f.services[k]?.target, 'test-appletv.local', 'SRV target (compressed owner)');
	eq(f.services[k]?.port, 7000, 'SRV port');
	eq(f.services[k]?.txt, { model: 'AppleTV14,1', srcvers: '800.1' }, 'TXT whitelist');
	eq(f.services['living room._device-info._tcp.local']?.txt, { model: 'J305AP' }, 'device-info TXT');
	eq(f.types, [ '_raop._tcp' ], 'service enumeration');
	eq(mdns.host_label(split('Test-AppleTV.local', '.')), 'Test-AppleTV', 'host label');

	// queries yield no facts
	eq(length(mdns.extract(dns.parse(dns_hdr(0, 0, 1, 0, 0, 0) + name('_airplay._tcp.local') + be16(12) + be16(1))).services), 0, 'query ignored');

	// truncated packet keeps the records parsed so far
	eq(length(dns.parse(substr(pkt, 0, length(pkt) - 3)).records), 6, 'truncated tail');
}
{
	const b = mdns.browse_queries(7, 16);
	const first = dns.parse(b[0]);

	ok(length(b) >= 2, 'browse split over packets');
	eq(first.id, 7, 'browse id');
	eq(join('.', first.questions[0].labels), '_services._dns-sd._udp.local', 'enumeration first');
	ok(length(first.questions) <= 16, 'at most 16 questions');

	const r = dns.parse(mdns.reverse_queries(0, [ '192.0.2.50' ])[0]);

	eq(join('.', r.questions[0].labels), '50.2.0.192.in-addr.arpa', 'reverse mDNS question');

	const rq = dns.parse(mdns.resolve_query(0, [ [ 'Dotted.Name', '_ipp', '_tcp', 'local' ] ]));

	eq(rq.questions[0].labels, [ 'Dotted.Name', '_ipp', '_tcp', 'local' ], 'instance label with a dot');
	eq(rq.questions[0].type, dns.T_ANY, 'ANY question');
}

section('netbios');
{
	const q = dns.nbstat_query(0x0101);

	eq(length(q), 50, 'query length');
	eq(substr(q, 12, 3), chr(32) + 'CK', 'wildcard name encoding');

	const ent = (n, suffix, flags) => {
		let s = n;

		while (length(s) < 15)
			s += ' ';

		return s + chr(suffix) + be16(flags);
	};
	const rdata = chr(3) + ent('TEST-PC', 0x00, 0x0400) + ent('WORKGROUP', 0x00, 0x8400) + ent('TEST-PC', 0x20, 0x0400) +
		macbytes(MAC1) + chr(0, 0, 0, 0);
	const resp = dns_hdr(0x0101, 0x8400, 0, 1, 0, 0) + substr(q, 12, 34) + be16(33) + be16(1) + be16(0) + be16(0) +
		be16(length(rdata)) + rdata;
	const st = dns.parse_nbstat(resp);

	eq(length(st.names), 3, 'names');
	eq(st.mac, MAC1, 'unit id');
	eq(dns.nbstat_names(st), { host: 'TEST-PC', group: 'WORKGROUP' }, 'host and workgroup');
	eq(dns.parse_nbstat(substr(resp, 0, 60)), null, 'truncated');
}

/* ------------------------------------------------------------ OUI */

section('oui');
{
	const dir = fs.mkdtemp('/tmp/cortex-clientid-test-XXXXXX');
	const table = (len, rows) => fs.writefile(sprintf('%s/oui%d.tsv', dir, len), join('', map(rows, (e) => sprintf('%0' + len + 'X\t%s\n', ...e))));
	const mal = [ [ 0x00005E, 'Example Vendor' ] ];

	for (let i = 0; i < 150; i++)
		push(mal, [ 0x100 * (i + 1), sprintf('Filler %d', i) ]);

	table(6, mal);
	table(7, [ [ 0x00005E0, 'Sub Vendor' ] ]);
	eq(oui.stamp(dir), null, 'no stamp without every table');
	table(9, [ [ 0x00005E005, 'Tiny Vendor' ] ]);
	ok(length(oui.stamp(dir)) > 0, 'stamp');
	eq(oui.lookup(dir, '00:00:5E:00:53:01'), { vendor: 'Tiny Vendor', source: 'oui' }, 'MA-S wins');
	eq(oui.lookup(dir, '00:00:5E:01:00:01'), { vendor: 'Sub Vendor', source: 'oui' }, 'MA-M next');
	eq(oui.lookup(dir, '00:00:5E:10:00:01'), { vendor: 'Example Vendor', source: 'oui' }, 'MA-L last');
	eq(oui.lookup(dir, '00:01:00:00:00:01'), { vendor: 'Filler 0', source: 'oui' }, 'first entry');
	eq(oui.lookup(dir, '00:96:00:00:00:01'), { vendor: 'Filler 149', source: 'oui' }, 'last filler');
	eq(oui.lookup(dir, '00:00:5D:00:00:01'), { vendor: null, source: null }, 'unknown prefix');
	eq(oui.lookup(dir, '02:00:5E:00:53:01'), { vendor: null, source: 'private' }, 'private MAC');

	// the real tables, as the package build makes them (tests/run.sh)
	const d2 = getenv('OUI_TABLES');

	if (d2) {
		ok(oui.stamp(d2) != null, 'real tables');
		eq(oui.lookup(d2, '00:03:93:00:00:01').vendor, 'Apple', 'well-known Apple prefix');
		eq(oui.lookup(d2, '00:00:0C:00:00:01').vendor, 'Cisco', 'well-known Cisco prefix');
		eq(oui.lookup(d2, 'B8:27:EB:00:00:01').vendor, 'Raspberry Pi', 'Raspberry Pi Foundation prefix');
		eq(oui.lookup(d2, '00:00:5E:00:53:01').vendor, 'ICANN IANA Department', 'IANA documentation prefix');

		for (let f in fs.lsdir(d2))
			fs.unlink(d2 + '/' + f);

		fs.rmdir(d2);
	}

	for (let f in fs.lsdir(dir))
		fs.unlink(dir + '/' + f);

	fs.rmdir(dir);
}

/* ------------------------------------------------------------ classifier */

section('classify');

function id(rec) {
	return cls.identify({ mac: MAC1, ...rec });
}

{
	let r = id({ oui: { vendor: 'Apple', source: 'oui' }, mdns: { host: 'Test-AppleTV', services: {
		'_airplay._tcp': { instance: 'Living Room', port: 7000, txt: { model: 'AppleTV14,1' } },
		'_raop._tcp': { instance: '00005E005399@Living Room', txt: { am: 'AppleTV14,1' } } } } });

	eq([ r.class, r.os, r.model, r.icon, r.name, r.name_source ],
		[ 'streaming', 'tvOS', 'Apple TV 4K (3rd gen)', 'apple-tv', 'Test-AppleTV', 'mdns' ], 'Apple TV via mDNS model');
	ok(r.confidence >= 90, 'high confidence');
	eq(r.services, [ '_airplay._tcp', '_raop._tcp' ], 'services listed');
	eq(r.evidence, [ 'mdns', 'oui' ], 'evidence');
	eq(r.fqdn, 'Test-AppleTV.local', 'fqdn from mDNS');

	r = id({ oui: { vendor: null, source: 'private' }, dhcp: { hostname: 'Test-iPhone', prl: [ 1, 121, 3, 6, 15, 108, 114, 119, 252 ] } });
	eq([ r.class, r.os, r.icon, r.name_source, r.vendor_source, r.vendor, r.private_mac ],
		[ 'phone', 'iOS', 'iphone', 'dhcp', 'fingerprint', 'Apple', true ], 'iPhone by hostname + fingerprint');

	r = id({ mdns: { services: { '_companion-link._tcp': { instance: 'Test iPad', txt: { rpmd: 'iPad13,4' } } } } });
	eq([ r.class, r.os, r.icon, r.name ], [ 'tablet', 'iPadOS', 'ipad', 'Test iPad' ], 'iPad by companion-link rpMd');

	r = id({ mdns: { services: { '_device-info._tcp': { instance: 'Test MacBook', txt: { model: 'Mac15,12' } } } } });
	eq([ r.class, r.os, r.model, r.icon ], [ 'laptop', 'macOS', 'MacBook Air 13" (M3)', 'macbook' ], 'Mac model table');

	r = id({ mdns: { services: { '_device-info._tcp': { instance: 'Test Mac', txt: { model: 'Mac99,1' } } } } });
	eq([ r.class, r.model ], [ 'laptop', 'Mac99,1' ], 'unknown Mac identifier');

	r = id({ dhcp: { hostname: 'DESKTOP-AB12CD3', vendor_class: 'MSFT 5.0', prl: [ 1, 3, 6, 15, 31, 33, 43, 44, 46, 47, 119, 121, 249, 252 ] },
		oui: { vendor: 'Intel', source: 'oui' } });
	eq([ r.class, r.os, r.icon ], [ 'desktop', 'Windows', 'windows-pc' ], 'Windows desktop');

	r = id({ dhcp: { hostname: 'LAPTOP-AB12CD34', vendor_class: 'MSFT 5.0' } });
	eq([ r.class, r.os ], [ 'laptop', 'Windows' ], 'Windows laptop');

	r = id({ dhcp: { vendor_class: 'android-dhcp-14', prl: [ 1, 3, 6, 15, 26, 28, 51, 58, 59, 43, 114, 108 ] },
		oui: { vendor: null, source: 'private' } });
	eq([ r.class, r.os, r.icon, r.name ], [ 'phone', 'Android', 'android-phone', null ], 'Android phone without a name');

	r = id({ dhcp: { hostname: 'Galaxy-S24-Ultra', vendor_class: 'android-dhcp-14' }, oui: { vendor: 'Samsung', source: 'oui' } });
	eq([ r.class, r.os, r.model ], [ 'phone', 'Android', 'Galaxy S24 Ultra' ], 'Galaxy model from hostname');

	r = id({ dhcp: { hostname: 'Galaxy-Tab-S9' } });
	eq(r.class, 'tablet', 'Galaxy Tab');

	r = id({ dhcp: { hostname: 'Pixel-8-Pro' } });
	eq([ r.class, r.model ], [ 'phone', 'Pixel 8 Pro' ], 'Pixel model');

	r = id({ mdns: { services: { '_googlecast._tcp': { instance: 'Chromecast-0123456789abcdef0123456789abcdef', txt: { md: 'Chromecast', fn: 'Test Bedroom TV' } } } } });
	eq([ r.class, r.icon, r.name, r.model ], [ 'streaming', 'chromecast', 'Test Bedroom TV', 'Chromecast' ], 'Chromecast friendly name');

	r = id({ mdns: { services: { '_googlecast._tcp': { txt: { md: 'Google Nest Mini', fn: 'Test Kitchen' } } } } });
	eq([ r.class, r.icon ], [ 'speaker', 'google-nest' ], 'Nest speaker');

	r = id({ mdns: { services: { '_ipp._tcp': { instance: 'Test Printer', txt: { ty: 'Example LaserWriter 9000' } }, '_uscan._tcp': {} } } });
	eq([ r.class, r.model ], [ 'printer', 'Example LaserWriter 9000' ], 'IPP printer');

	r = id({ mdns: { services: { '_hap._tcp': { instance: 'Test Camera', txt: { ci: '17', md: 'Cam 1' } } } } });
	eq([ r.class, r.icon ], [ 'camera', 'camera' ], 'HomeKit camera category');

	r = id({ mdns: { services: { '_hap._tcp': { instance: 'Test Plug', txt: { ci: '7' } } } }, oui: { vendor: 'Espressif', source: 'oui' } });
	eq([ r.class, r.icon ], [ 'iot', 'plug' ], 'HomeKit outlet on Espressif');

	r = id({ oui: { vendor: 'Espressif', source: 'oui' } });
	eq([ r.class, r.icon ], [ 'iot', 'iot' ], 'bare Espressif');

	r = id({ oui: { vendor: 'Sonos', source: 'oui' }, mdns: { services: { '_sonos._tcp': { txt: { mn: 'Sonos One' } }, '_spotify-connect._tcp': {} } } });
	eq([ r.class, r.icon ], [ 'speaker', 'sonos' ], 'Sonos');

	r = id({ dhcp: { hostname: 'raspberrypi', vendor_class: 'dhcpcd-9.4.1:Linux-6.1.21-v8+:aarch64:Raspberry Pi 4 Model B Rev 1.4' } });
	eq([ r.class, r.os, r.model, r.icon ], [ 'server', 'Linux', 'Raspberry Pi 4 Model B', 'raspberry-pi' ], 'Raspberry Pi via dhcpcd vendor class');

	r = id({ rdns: { fqdn: 'test-nas.example.test' }, oui: { vendor: 'Synology', source: 'oui' } });
	eq([ r.class, r.icon, r.name, r.name_source, r.fqdn ], [ 'server', 'nas', 'test-nas', 'rdns', 'test-nas.example.test' ], 'NAS by rDNS + vendor');

	r = id({ nb: { host: 'TEST-WS01', group: 'WORKGROUP' } });
	eq([ r.name, r.name_source, r.os ], [ 'TEST-WS01', 'netbios', 'Windows' ], 'NetBIOS only');

	r = id({ gateway: true, oui: { vendor: 'Ubiquiti', source: 'oui' }, rdns: { fqdn: 'gw.example.test' } });
	eq([ r.class, r.icon ], [ 'network', 'router' ], 'gateway');

	r = id({ oui: { vendor: 'Ubiquiti', source: 'oui' } });
	eq([ r.class, r.icon ], [ 'network', 'unifi' ], 'UniFi device');

	r = id({ dhcp: { hostname: 'PS5-123', vendor_class: 'PS5' } });
	eq(r.class, 'console', 'PlayStation');

	r = id({ dhcp: { hostname: 'Xbox-Test', vendor_class: 'MSFT 5.0 XBOX' }, oui: { vendor: 'Microsoft', source: 'oui' } });
	eq([ r.class, r.icon ], [ 'console', 'xbox' ], 'Xbox');

	r = id({ oui: { vendor: 'Nintendo', source: 'oui' } });
	eq([ r.class, r.icon ], [ 'console', 'nintendo-switch' ], 'Nintendo by vendor');

	r = id({ dhcp: { hostname: 'Test-Apple-Watch' } });
	eq([ r.class, r.os, r.icon ], [ 'watch', 'watchOS', 'apple-watch' ], 'Apple Watch');

	r = id({ dhcp: { hostname: 'BRN00005E005301' } });
	eq(r.class, 'printer', 'Brother printer hostname');

	r = id({ dhcp: { hostname: '0123456789abcdef' }, rdns: { fqdn: 'Test-Box.example.test' } });
	eq([ r.name, r.name_source ], [ 'Test-Box', 'rdns' ], 'junk DHCP name skipped');

	r = id({});
	eq([ r.class, r.icon, r.confidence, r.name ], [ 'unknown', 'generic', 0, null ], 'nothing known');

	r = id({ mdns: { host: 'android_0123456789abcdef0123456789abcdef', services: {
		'_googlecast._tcp': { instance: 'BRAVIA-0123456789abcdef0123456789abcdef', txt: { md: 'BRAVIA 4K Example', fn: 'Test Lounge TV' } },
		'_androidtvremote2._tcp': {} } } });
	eq([ r.name, r.class, r.os ], [ 'Test Lounge TV', 'tv', 'Android TV' ], 'generated mDNS host name replaced by the cast name');

	r = id({ oui: { vendor: 'Proxmox Server', source: 'oui' }, rdns: { fqdn: 'test-watcher.example.test' } });
	eq([ r.class, r.os ], [ 'server', 'Linux' ], 'Proxmox guest');

	r = id({ oui: { vendor: 'Espressif', source: 'oui' }, mdns: { host: 'pve-test-proxy', services: { '_esphomelib._tcp': {} } } });
	eq([ r.class, r.os ], [ 'iot', null ], 'OS of a losing hostname rule is dropped');

	r = id({ dhcp: { hostname: 'P110' }, oui: { vendor: 'TP-Link', source: 'oui' } });
	eq([ r.class, r.icon ], [ 'iot', 'plug' ], 'Tapo plug');

	r = id({ mdns: { host: 'test-hass-box', services: { '_home-assistant._tcp': {}, '_hap._tcp': { instance: 'Test Camera', txt: { ci: '17', md: 'Test Cam Model' } } } } });
	eq([ r.class, r.model ], [ 'server', null ], 'HomeKit bridge accessories ignored on Home Assistant');

	eq(cls.junk_name('Chromecast-0123456789abcdef0123'), true, 'generated hex suffix is junk');
	eq(cls.junk_name('Test-Kitchen-Speaker'), false, 'normal name is fine');

	r = id({ oui: { vendor: 'Apple', source: 'oui' }, dhcp: { prl: [ 1, 121, 3, 6, 15, 108, 114, 119, 252, 95, 44, 46 ] } });
	eq([ r.class, r.os, r.icon ], [ 'laptop', 'macOS', 'macbook' ], 'macOS fingerprint');
}

section('classify-helpers');
eq(cls.first_label('a.b.c.'), 'a', 'first_label');
eq(cls.icon_for('desktop', 'macOS', 'apple', 'Mac mini (M4)'), 'mac-mini', 'icon_for mac mini');
eq(cls.icon_class('homepod'), 'speaker', 'icon_class');
ok(cls.valid_icon('apple-tv') && !cls.valid_icon('nope'), 'valid_icon');
ok(cls.valid_class('tv') && !cls.valid_class('toaster'), 'valid_class');

for (let i in cls.ICONS)
	ok(cls.valid_class(cls.icon_class(i)) || i == 'router' || i == 'switch' || i == 'ap', 'icon maps to a class: ' + i);

/* ------------------------------------------------------------ traffic history */

section('history');
{
	const A = '00:00:5E:00:53:01', B = '00:00:5E:00:53:02';
	const T0 = 1800000000;   // a multiple of 300
	const h = hist.create({ max_clients: 2 });

	eq(hist.query(h, A, '1h').start, null, 'no samples yet');
	eq(hist.query(h, A, '1w'), null, 'unknown range');

	hist.sample(h, T0, [ [ A, 1000, 500 ], [ B, 10, 10 ], [ '00:00:00:00:00:00', 9, 9 ] ]);
	eq(length(h.rings), 0, 'first sample only sets the baseline');

	hist.sample(h, T0 + 60, [ [ A, 4000, 700 ], [ B, 10, 10 ] ]);
	ok(h.rings[A] && !h.rings[B], 'ring only for a client with traffic');

	let q = hist.query(h, A, '1h');
	eq([ q.step, length(q.rx), q.rx[59], q.tx[59] ], [ 60, 60, 3000, 200 ], 'last minute booked');
	eq(q.start, T0 + 60 - 59 * 60, 'start of the hour window');
	eq(q.rx[57], null, 'before the first sample: null');

	q = hist.query(h, B, '1h');
	eq([ q.rx[59], q.rx[58] ], [ 0, null ], 'sampled but idle client reads 0');

	// three quiet minutes skipped (no samples), then traffic
	hist.sample(h, T0 + 300, [ [ A, 5000, 700 ], [ B, 10, 10 ] ]);
	q = hist.query(h, A, '1h');
	eq([ q.rx[55], q.rx[56], q.rx[57], q.rx[58], q.rx[59] ], [ 3000, 0, 0, 0, 1000 ], 'skipped minutes cleared');

	q = hist.query(h, A, '1d');
	eq([ q.step, length(q.rx), q.rx[287], q.rx[286] ], [ 300, 288, 1000, 3000 ], '5-minute slots sum the minutes');
	eq(q.span, 0, 'span of the last 5-minute slot');

	// counter reset: new baseline, nothing booked
	hist.sample(h, T0 + 360, [ [ A, 100, 50 ], [ B, 10, 10 ] ]);
	eq(hist.query(h, A, '1h').rx[59], 0, 'counter reset books nothing');
	hist.sample(h, T0 + 420, [ [ A, 400, 50 ], [ B, 10, 10 ] ]);
	eq(hist.query(h, A, '1h').rx[59], 300, 'counting resumes after a reset');

	// eviction: max 2 rings, least recently active goes
	const C = '00:00:5E:00:53:03';
	hist.sample(h, T0 + 480, [ [ A, 400, 50 ], [ B, 20, 10 ], [ C, 0, 0 ] ]);
	hist.sample(h, T0 + 540, [ [ A, 400, 50 ], [ B, 20, 10 ], [ C, 50, 0 ] ]);
	eq(sort(keys(h.rings)), [ B, C ], 'least recently active ring evicted');
	eq(hist.active(h), [ C, B ], 'active order');

	// a gap longer than the window clears the whole ring
	hist.sample(h, T0 + 540 + 7200, [ [ B, 80, 10 ], [ C, 50, 0 ] ]);
	q = hist.query(h, B, '1h');
	eq([ q.rx[59], q.rx[0], length(filter(q.rx, (v) => v)) ], [ 60, 0, 1 ], 'long gap clears old minutes');

	// whole hours, for the history on a drive
	{
		const g = hist.create({}), H0 = T0 - T0 % 3600;

		eq(hist.hours(g, 0), [], 'no samples: no hours');
		for (let t = H0 + 1800, v = 0; t <= H0 + 4 * 3600 + 60; t += 30, v += 10)
			hist.sample(g, t, [ [ A, v, 2 * v ], [ B, t < H0 + 7200 ? 0 : 7, 0 ] ]);
		const q = hist.hours(g, 0);
		eq(map(q, (x) => x[0] - H0), [ 3600, 7200, 10800 ], 'the first, half hour and the running one are not in it');
		eq(q[1][1][A], [ 1200, 2400 ], 'the sum of an hour');
		eq([ q[0][1][B], q[1][1][B], q[2][1][B] ], [ null, [ 7, 0 ], null ], 'only with traffic');
		eq(map(hist.hours(g, H0 + 7200), (x) => x[0] - H0), [ 10800 ], 'only the newer ones');
		hist.sample(g, H0 + 30 * 3600 + 60, [ [ A, 999999, 0 ], [ B, 7, 0 ] ]);
		eq(hist.hours(g, 0)[0][0] - H0, 7 * 3600, 'not further back than the slots');
	}

	// size bound for 64 clients
	/* WiFi: signal, retries, access point */
	{
		const a = air.create({ max_clients: 2 }), S = T0 - T0 % 300, at = (mac, i) => { const q = air.query(a, mac); return [ q.signal[i], q.retries[i], q.ap[i] == null ? null : q.aps[q.ap[i]], q.minutes[i] ]; };
		const go = (t, mac, ap, signal, packets, retries) => air.sample(a, S + t, [ { mac, ap, signal, packets, retries } ]);

		eq(air.query(a, A).start, null, 'air: nothing yet');
		for (let i = 0; i < 5; i++) go(i * 60, A, 'phy0-ap0', -60 - i, 1000 + 90 * i, 10 * i);
		eq(at(A, 287), [ -62, 0.1, 'phy0-ap0', 5 ], 'air: mean signal, share of retries, five minutes');
		go(300, A, 'phy1-ap0', -50, 5, 0);
		eq(at(A, 286), [ -62, 0.1, 'phy0-ap0', 5 ], 'air: the slot before stays');
		eq(at(A, 287), [ -50, null, 'phy1-ap0', 1 ], 'air: another access point; its counters are new, so no share yet');
		go(360, A, 'phy1-ap0', -50, 5, 0);
		eq(at(A, 287), [ -50, null, 'phy1-ap0', 2 ], 'air: nothing sent: no share');
		go(420, A, 'phy1-ap0', -50, 15, 90);
		eq(at(A, 287)[1], 0.9, 'air: many retries');
		go(480, A, 'phy1-ap0', 0, 20, 90);
		eq(at(A, 287)[3], 3, 'air: a driver that does not know the signal says nothing');
		go(3000, A, 'phy0-ap0', -130, 1, 1);
		eq(at(A, 287)[0], -127, 'air: as weak as it gets');
		eq(at(A, 283), [ null, null, null, null ], 'air: away in between');
		eq(at(A, 278), [ -50, 0.9, 'phy1-ap0', 3 ], 'air: and what was before');
		go(3000 + 86400 * 2, A, 'phy0-ap0', -40, 1, 1);
		eq(length(filter(air.query(a, A).signal, (v) => v != null)), 1, 'air: nothing older than a day');
		go(3060 + 86400 * 2, B, 'phy0-ap0', -40, 1, 1);
		go(3600 + 86400 * 2, C, 'phy0-ap0', -40, 1, 1);
		eq([ length(a.rings), a.rings[A] != null && a.rings[B] != null ], [ 2, false ], 'air: no more clients than fit');
		go(0, C, 'phy0-ap0', -40, 1, 1);
		eq(length(filter(air.query(a, C).signal, (v) => v != null)), 1, 'air: a clock set back begins anew');
		for (let i = 0; i < 40; i++) go(60 + i, C, 'x' + i, -40, 1, 1);
		eq([ length(a.aps), air.query(a, C).ap[287] ], [ 31, 31 ], 'air: more access points than names');

		const r = air.create({}), R = { '0.2': [ 'phy0-ap0', 'phy0-ap1' ], '1.5': [ 'phy1-ap0' ] };
		const both = (t, n) => air.sample(r, S + t, [ { mac: A, ap: 'phy0-ap0', signal: -50, packets: 900 * n, received: 2100 * n, retries: 100 * n }, { mac: B, ap: 'phy0-ap1', signal: -60, packets: 0, received: 0, retries: 0 } ], R);
		const last = (ap) => { const q = air.radio(r, ap); return [ q.clients[287], q.packets[287], q.retries[287] ]; };

		eq(air.means(r), [], 'radio: nothing yet');
		both(0, 0); both(60, 1); both(120, 2);
		eq([ last('phy0-ap0'), last('phy0-ap1') ], [ [ 2, 20, 0.1 ], [ 2, 20, 0.1 ] ], 'radio: both access points of a radio together');
		eq(last('phy1-ap0'), [ 0, 0, null ], 'radio: on, and nobody there');
		eq(air.radio(r, 'phy9-ap0').start, null, 'radio: an access point nobody knows');
		both(300, 2); both(360, 3); air.sample(r, S + 420, [], R);
		eq(air.means(r), [ { aps: R['0.2'], retries: 0.1 }, { aps: R['1.5'], retries: null } ], 'radio: the mean of the day');
		air.sample(r, S + 90000, [], { '1.5': R['1.5'] });
		eq(length(r.radios), 1, 'radio: one that was off for a day is gone');
	}

	/* ports: damaged packets and lost links of a day */
	{
		const l = links.create(), H0 = T0 - T0 % 3600, go = (t, packets, errors, downs, ups) => links.sample(l, H0 + t, { lan1: { packets, errors, downs, ups: ups ?? downs } }), q = () => links.query(l).lan1;

		eq(links.query(l), {}, 'links: nothing yet');
		go(0, 5000000, 700, 30);
		eq(q(), { since: H0, packets: 0, errors: 0, downs: 0, total: 700, up: null, cable: 0, link: 0, score: 0 }, 'links: what was before does not count');
		go(60, 5999991, 709, 34);
		eq([ q().errors, q().downs, q().score, q().up ], [ 9, 4, 0, H0 + 60 ], 'links: a few say nothing, nor a computer that sleeps');
		go(120, 5999991, 709, 34);
		eq(q().up, H0 + 60, 'links: up since then');
		go(180, 6999900, 800, 35);
		eq([ q().cable, q().link, q().score ], [ 29, 20, 29 ], 'links: a cable with errors, the worse of both counts');
		go(240, 100, 0, 35);
		eq([ q().packets, q().errors, q().total ], [ 2000000, 100, 0 ], 'links: counters that begin anew');
		go(300, 200, 5000, 200);
		eq([ q().cable, q().link ], [ 63, 100 ], 'links: no more than 100');
		go(25 * 3600, 300, 5000, 200);
		eq([ q().errors, q().downs, q().score, q().since ], [ 0, 0, 0, H0 + 2 * 3600 ], 'links: nothing older than a day');
		go(3600, 300, 5000, 200);
		eq(q().since, H0 + 3600, 'links: a clock set back begins anew');
		links.sample(l, H0 + 3700, {});
		eq(links.query(l), {}, 'links: a port that is gone');

		// the words of the page (LEVELS in view/cortex/ports.js) begin at 20, 40 and 60
		const word = (n) => { const x = links.create(); links.sample(x, H0, { a: { packets: 0, errors: 0, downs: 0, ups: 0 } }); links.sample(x, H0 + 60, { a: { packets: 0, errors: 0, downs: n, ups: n } }); const s = links.query(x).a.link; return s < 20 ? 'Excellent' : s < 40 ? 'Good' : s < 60 ? 'Fair' : 'Poor'; };
		eq(map([ 0, 4, 5, 9, 10, 14, 19, 20, 200 ], word), [ 'Excellent', 'Excellent', 'Good', 'Good', 'Fair', 'Fair', 'Fair', 'Poor', 'Poor' ], 'links: a link that went down often is not excellent');

		const root = fs.mkdtemp('/tmp/cortex-links-test-XXXXXX'), put = (f, v) => { let d = root; for (let x in slice(split(f, '/'), 0, -1)) fs.mkdir(d += '/' + x); fs.writefile(`${root}/${f}`, v); };

		for (let d in [ 'lan1', 'phy0-ap0', 'br-lan' ]) {
			put(`sys/class/net/${d}/statistics/rx_packets`, '900\n');
			put(`sys/class/net/${d}/statistics/rx_errors`, '0\n');
			put(`sys/class/net/${d}/statistics/rx_crc_errors`, '12\n');
			put(`sys/class/net/${d}/carrier_down_count`, '3\n');
			if (d != 'br-lan') put(`sys/class/net/${d}/device/x`, '');
		}
		put('sys/class/net/phy0-ap0/phy80211/x', '');
		eq(links.read(root), { lan1: { packets: 900, errors: 12, downs: 3, ups: 0 } }, 'links: sockets only, and the errors the switch counts');
		system([ 'rm', '-r', root ]);
	}

	/* the running sum is what the slots hold, also over gaps and past 24 hours */
	{
		const g = hist.create({}), add = (mac) => { const q = hist.query(g, mac, '1d'); let a = 0, b = 0; for (let i, v in q.rx) { a += v ?? 0; b += q.tx[i] ?? 0; } return [ a, b ]; };
		let v = 0, same = true;

		eq(hist.day(g), null, 'no samples: no 24 hours');
		for (let t = T0; t < T0 + 50 * 3600; t += (t % 7 ? 300 : 4200) + 30) {
			v += t % 1000;
			hist.sample(g, t, t < T0 + 20 * 3600 ? [ [ A, v, 2 * v ], [ B, v, 0 ] ] : [ [ A, v, 2 * v ] ]);
			const d = hist.day(g).clients;
			if (d[A] && sprintf('%J', d[A]) != sprintf('%J', add(A))) same = false;
		}
		ok(same, 'the sum of 24 hours is that of its slots, at every sample');
		eq(hist.day(g).clients[B], [ 0, 0 ], 'one that left a day ago has nothing');
		eq(g.last - hist.day(g).since < 86400, true, 'since 24 hours ago');
	}

	const big = hist.create({});
	let rows = [];
	for (let i = 0; i < 100; i++) push(rows, [ sprintf('00:00:5E:00:%02X:%02X', i >> 8, i & 255), 0, 0 ]);
	hist.sample(big, T0, rows);
	rows = map(rows, (r) => [ r[0], 100, 100 ]);
	hist.sample(big, T0 + 60, rows);
	eq(length(big.rings), 64, 'at most 64 rings');
	ok(hist.size(big) < 1024 * 1024, 'about 1 MB at most: ' + hist.size(big));
}

section('rates');
{
	const A = '00:00:5E:00:53:01', B = '00:00:5E:00:53:02';
	const T0 = 1800000000;
	const st = {};
	let r = hist.rates(st, T0, [ [ A, 1000, 500, 3 ], [ B, 10, 10, 1 ] ]);

	eq(r[A], { conns: 3, rx: 1000, tx: 500, down: null, up: null }, 'first reading: counters, no rate');

	r = hist.rates(st, T0 + 30, [ [ A, 4000, 800, 4 ], [ B, 10, 10, 1 ] ]);
	eq([ r[A].down, r[A].up, r[A].conns ], [ 800, 80, 4 ], 'bit/s from the last two readings');
	eq([ r[B].down, r[B].up ], [ 0, 0 ], 'unchanged and no rate yet: idle');

	// nlbwmon had not refreshed: the rate holds for up to 65 s
	r = hist.rates(st, T0 + 60, [ [ A, 4000, 800, 4 ], [ B, 10, 10, 1 ] ]);
	eq(r[A].down, 800, 'unchanged reading keeps the last rate');

	// a change after a skipped refresh: averaged since the last change
	r = hist.rates(st, T0 + 90, [ [ A, 10000, 800, 4 ], [ B, 10, 10, 1 ] ]);
	eq([ r[A].down, r[A].up ], [ 800, 0 ], 'rate over the time since the last change');

	r = hist.rates(st, T0 + 160, [ [ A, 10000, 800, 4 ], [ B, 10, 10, 1 ] ]);
	eq([ r[A].down, r[A].up ], [ 0, 0 ], 'no change for over 65 s: idle');

	// counters went back (new period): no negative rate
	r = hist.rates(st, T0 + 190, [ [ A, 100, 50, 1 ] ]);
	eq([ r[A].down, r[A].up ], [ 0, 0 ], 'counter reset reads 0');
	ok(!(B in st) && !(B in r), 'gone from the counters: forgotten');

	r = hist.rates(st, T0 + 200, [ [ A, 100, 50, 1 ], [ B, 1, 1 ], [ null, 1, 1 ] ], 1);
	ok(!(B in r) && length(r) == 1, 'bounded, bad rows skipped');
}

/* ------------------------------------------------------------ fingerprint */

// A made-up device list in the format of Ubiquiti's devicelist.json: the
// real one is downloaded on the router and never kept in this tree.
section('fingerprint');
{
	const tmp = fs.mkdtemp('/tmp/cortex-fp-test-XXXXXX');


	const dev = (name, v, fam, typ) => ({ name: name, vendor_id: v, os_name_id: '1', os_class_id: '1', dev_type_id: typ, family_id: fam, fb_id: null, tm_id: null, ctag_id: null });
	const list = {
		dev_ids: {
			'1': dev('Fruit Phone', '10', '9', '6'), '2': dev('Fruit Phone 14 Pro', '10', '9', '6'),
			'3': dev('Fruit Phone 14 Pro Max', '10', '9', '6'), '4': dev('Fruit Phone 14', '10', '9', '6'),
			'5': dev('Fruit Book Pro 16" M1 Pro', '10', '13', '1'), '6': dev('Fruit Pad', '10', '10', '30'),
			'7': dev('Acme Vision SmartTV', '11', '14', '31'), '8': dev('Acme Vision Theater Quad Speakers', '11', '18', '37'),
			'9': dev('Windows PC', '12', '13', '1'), '10': dev('Android Phone', '1', '9', '6'),
			'11': dev('Widget Hub', '13', '7', '2'), '12': dev('Acme LaserPrint M553', '11', '24', '11'),
			'13': dev('Home Assistant', '14', '7', '56'), '14': dev('Gizmo Mini (2nd Gen)', '15', '18', '37'),
			'15': dev('Gizmo Mini (1st Gen)', '15', '18', '37'), '16': dev('Fruit Watch', '10', '11', '36'),
			'17': dev('Bad\ttab', '10', '9', '6'), 'x': dev('not an id', '10', '9', '6'),
			'18': dev('Apple MacBook', '16', '13', '1'), '19': dev('Apple iPad', '16', '10', '30'),
			'20': dev('OnePlus Android Phone', '17', '9', '6'), '21': dev('Generic Watch', '1', '11', '36')
		},
		vendor_ids: { '1': 'Others', '10': 'Fruit, Inc.', '11': 'Acme Corporation', '12': 'Microsoft Corp.', '13': 'Widget Networks',
		              '14': 'Home Assistant', '15': 'Gizmo Inc.', '16': 'Apple Test Corp.', '17': 'OnePlus Test Corp.' },
		family_ids: { '7': 'Network & Peripheral', '9': 'Smartphone', '10': 'Tablet', '11': 'Smart Watch', '13': 'Desktop/Laptop',
		              '14': 'SmartTV', '18': 'Smart Speaker', '24': 'Printer' },
		dev_type_ids: { '1': 'Desktop/Laptop', '2': 'Router', '6': 'Smartphone', '11': 'Printer', '30': 'Tablet', '31': 'SmartTV',
		                '36': 'Smart Watch', '37': 'Smart Speaker', '56': 'Server' }
	};

	fs.writefile(tmp + '/list.json', sprintf('%J', list));
	eq(fp.build(tmp + '/list.json', tmp + '/fp.idx'), 21, 'index built, bad ids skipped');
	const plain = fs.popen(`gzip -dc ${tmp}/fp.idx`, 'r').read('all');
	ok(index(plain, 'Bad tab') > 0, 'control characters flattened');
	eq(filter(map(split(plain, '\n'), (l) => split(l, '\t')), (p) => p[0] == 'D')[4], [ 'D', '19', '16', 'handheld', 'tablet', 'Apple iPad', 'Apple Test Corp.', ' apple ipad apple test' ],
		'devices sorted by name, with glyph and search key');
	fs.writefile(tmp + '/bad.json', '{"dev_ids": []}');
	eq(fp.build(tmp + '/bad.json', tmp + '/bad.idx'), null, 'not a device list');
	ok(!fs.access(tmp + '/bad.idx'), 'no index for a bad list');

	const db = fp.load(tmp + '/fp.idx');
	const m = (q) => {
		const r = fp.match(db, q);

		return r ? [ r.dev_id, r.dev_match, r.dev_name ] : null;
	};

	ok(db && length(db.devs) == 21, 'index loads');
	eq(fp.tokens('Galaxy S8+ (2nd Generation)'), [ 'galaxy', 's8', 'plus', '2nd', 'gen' ], 'tokens');
	eq(fp.vendor_id(db, 'Acme'), '11', 'vendor by first word');
	eq(fp.vendor_id(db, 'Fruit'), '10', 'vendor with corporate suffix');
	eq(fp.vendor_id(db, 'Nobody'), null, 'unknown vendor');

	// model strings, as identify() reports them
	eq(m({ model: 'Fruit Phone 14 Pro', brand: null, class: 'phone' }), [ 2, 'model', 'Fruit Phone 14 Pro' ], 'exact model');
	eq(m({ model: 'Phone 14 Pro Max', vendor: 'Fruit', class: 'phone' }), [ 3, 'model', 'Fruit Phone 14 Pro Max' ], 'model without the brand');
	eq(m({ model: 'Book Pro 16" (M1 Pro)', class: 'laptop' }), [ 5, 'model', 'Fruit Book Pro 16" M1 Pro' ], 'punctuation ignored');
	eq(m({ model: 'Vision Theatre Quad', class: 'speaker' }), [ 8, 'model', 'Acme Vision Theater Quad Speakers' ], 'theatre/theater, filler words');
	eq(m({ model: 'Gizmo Mini', class: 'speaker' }), [ 15, 'family', 'Gizmo Mini' ], 'unversioned product name uses a family image');
	eq(m({ model: 'LaserPrint M553dn', class: 'printer' }), [ 12, 'family', 'LaserPrint M553dn' ], 'different model suffix uses a family image');
	eq(m({ model: 'Fruit Phone 15', class: 'phone' }), [ 1, 'family', 'Fruit Phone 15' ], 'unknown number: family image, own name');
	eq(m({ model: 'Vision 4K X90', vendor: 'Hon Hai', class: 'tv' }), [ 7, 'family', 'Vision 4K X90' ], 'TV family by class');
	eq(m({ model: 'Vision 4K X90', class: 'phone' }), null, 'family must agree with the class');
	eq(m({ model: 'Vision 4K X90', brand: 'apple', class: 'tv' })?.[0], 7, 'a wrong brand guess does not hide the model');

	// generic devices and vendors
	eq(m({ icon: 'windows-pc', class: 'desktop', os: 'Windows' }), [ 9, 'generic', 'Windows PC' ], 'Windows PC');
	eq(m({ icon: 'android-phone', class: 'phone', os: 'Android' }), [ 10, 'generic', 'Android Phone' ], 'Android phone');
	eq(m({ icon: 'server', class: 'server', services: [ '_home-assistant._tcp' ] }), [ 13, 'generic', 'Home Assistant' ], 'Home Assistant by service');
	eq(fp.match(db, { vendor: 'Widget', class: 'network', icon: 'router' }), { dev_id: null, dev_name: null, dev_vendor_id: 13, dev_vendor: 'Widget Networks', dev_match: 'vendor' }, 'vendor logo');
	eq(m({ vendor: 'Intel', class: 'laptop', icon: 'laptop' }), null, 'module makers get no logo');
	eq(m({ class: 'unknown', icon: 'generic' }), null, 'nothing known');
	eq(fp.query({ vendor: 'Acme', brand: null, class: 'tv', os: null, icon: 'tv', model: 'X', services: [ '_ssh._tcp', '_home-assistant._tcp' ], name: 'n' }),
		{ vendor: 'Acme', brand: null, class: 'tv', os: null, icon: 'tv', model: 'X', services: [ '_home-assistant._tcp' ] }, 'query keeps only what matching uses');

	const private_mac = '02' + substr(MAC1, 2);
	const private_id = (rec) => cls.identify({ mac: private_mac, ...rec });
	const macbook = private_id({ dhcp: { prl: [ 1, 121, 3, 6, 15, 108, 114, 119, 252, 95, 44, 46 ] } });
	eq([ macbook.vendor, macbook.os, macbook.model ], [ 'Apple', 'macOS', null ], 'DHCP identifies the Apple platform');
	eq(m(fp.query(macbook)), [ 18, 'generic', 'Apple MacBook' ], 'private macOS laptop gets a generic picture');
	const tablet = private_id({ mdns: { services: { '_companion-link._tcp': { instance: 'Test-iPad', txt: {} } } } });
	eq(m(fp.query(tablet)), [ 19, 'generic', 'Apple iPad' ], 'mDNS name gives a private tablet a picture');
	const phone = private_id({ dhcp: { vendor_class: 'android-dhcp-99 OnePlus', fqdn: 'test-phone.example.test',
		prl: [ 1, 3, 6, 15, 26, 28, 51, 58, 59, 43 ] } });
	eq([ phone.vendor, phone.os ], [ 'OnePlus', 'Android' ], 'vendor class and PRL identify a private Android phone');
	eq(m(fp.query(phone)), [ 20, 'generic', 'OnePlus Android Phone' ], 'private Android phone gets the brand picture');
	const watch = private_id({ rdns: { fqdn: 'test-pixel-watch.example.test' } });
	eq(m(fp.query(watch)), [ 21, 'generic', 'Google Watch' ], 'Wear OS watch gets an illustration without a model');
	const unknown = private_id({ dhcp: { client_id: 'ff01020304' } });
	eq([ unknown.class, unknown.vendor_source, m(fp.query(unknown)) ], [ 'unknown', 'private', null ], 'opaque client ID does not identify a private device');

	const catalog = tmp + '/fp.idx';
	const results = (q, category, limit) => fp.search(catalog, q, category, limit);
	eq(map(results('Acme Laser', 'printer').devices, (d) => d.dev_id), [ 12 ], 'search matches name and category prefixes');
	eq(map(results('Widget Networks', null).devices, (d) => d.dev_id), [ 11 ], 'search matches the vendor without the name');
	eq(results('Acme', 'computer').devices, [], 'category constrains results');
	eq([ length(results('Fruit', 'handheld', 2).devices), results('Fruit', 'handheld', 2).more ], [ 2, true ], 'catalog search limits results');
	eq(results('nonexistent').devices, [], 'no hits for unknown query');
	eq(results('Fruit bo', null).devices, [ { dev_id: 5, name: 'Fruit Book Pro 16" M1 Pro', vendor: 'Fruit, Inc.', category: 'computer', icon: 'desktop' } ], 'every word is a prefix, in the fields the picker shows');
	eq(map(results('', 'watch').devices, (d) => [ d.name, d.vendor, d.icon ]), [ [ 'Fruit Watch', 'Fruit, Inc.', 'watch' ], [ 'Generic Watch', null, 'watch' ] ], 'browsing a category');
	eq([ results("Theatre's", null).devices, length(results('theatre', null).devices) ], [ [], 1 ], 'the query is normalised like the names');
	eq(fp.search(tmp + '/none', 'x'), null, 'no index');
	fs.writefile(tmp + '/old.idx', '#cortex-fp 1\n');
	eq([ fp.search(tmp + '/old.idx', 'x'), fp.load(tmp + '/old.idx') ], [ null, null ], 'not an index');
	eq(fp.lookup_device(catalog, 999), null, 'cannot override with a missing ID');
	const selected = fp.lookup_device(catalog, 12);
	const override = choice.read_override({ dev_id: '' + selected.dev_id, name: selected.name, vendor: selected.vendor, glyph: selected.icon });
	const automatic = { ...macbook, ...fp.match(db, fp.query(macbook)) };
	const picked = choice.apply_override(automatic, override);
	eq([ picked.dev_id, picked.dev_match, picked.icon, picked.vendor ], [ 12, 'override', 'printer', 'Apple' ], 'chosen image wins and preserves manufacturer evidence');
	const glyph = choice.apply_override(automatic, choice.read_override({ glyph: 'camera' }));
	eq([ glyph.dev_id, glyph.dev_vendor_id, glyph.icon ], [ null, null, 'camera' ], 'chosen glyph suppresses automatic pictures');
	eq(choice.apply_override(automatic, choice.read_override(null)), automatic, 'reset keeps the automatic match');

	// batch run as the daemon's child does it
	fs.rename(tmp + '/fp.idx', tmp + '/' + fp.INDEX);
	fs.writefile(tmp + '/fp-query.json', sprintf('%J', { a: { model: 'Fruit Phone 14', class: 'phone' }, b: { class: 'unknown' } }));
	ok(fp.run(tmp), 'batch run');

	const ans = json(fs.readfile(tmp + '/fp-answer.json'));

	eq([ ans.a.dev_id, ans.b ], [ 4, false ], 'batch answers');

	// bounded cost: a large synthetic list
	const big = { dev_ids: {}, vendor_ids: { '1': 'Others' }, family_ids: { '9': 'Smartphone' }, dev_type_ids: {} };

	for (let i = 1; i <= 8000; i++)
		big.dev_ids['' + i] = dev(sprintf('Brand%d Model %d X%d', i % 200, i, i % 37), '1', '9', '6');

	fs.writefile(tmp + '/big.json', sprintf('%J', big));
	eq(fp.build(tmp + '/big.json', tmp + '/big.idx'), 8000, 'large list indexed');

	const bdb = fp.load(tmp + '/big.idx');
	const t0 = clock(true);

	for (let i = 0; i < 100; i++)
		fp.match(bdb, { model: sprintf('Brand%d Model %d', i, i * 7), class: 'phone' });

	const t1 = clock(true);
	const ms = (t1[0] - t0[0]) * 1000 + (t1[1] - t0[1]) / 1000000;

	ok(ms < 2000, sprintf('100 matches on 8000 devices: %d ms', ms));

	const t2 = clock(true);

	eq(fp.search(tmp + '/big.idx', 'Brand7 Model 7999').devices, [], 'whole list searched');

	const t3 = clock(true);
	const ms2 = (t3[0] - t2[0]) * 1000 + (t3[1] - t2[1]) / 1000000;

	ok(ms2 < 1000, sprintf('a search of 8000 devices: %d ms', ms2));

	eq(filter(filter(keys(big.dev_ids), (k) => +k % 97 == 0), (k) => fp.lookup_device(tmp + '/big.idx', +k)?.name != big.dev_ids[k].name ), [], 'devices found across the pieces it is read in');

	for (let f in fs.lsdir(tmp))
		fs.unlink(tmp + '/' + f);

	fs.rmdir(tmp);
}

/* ------------------------------------------------------------ single sources */

section('single sources');
{
	const pkg = replace(sourcepath(0, true), /\/tests$/, '');
	const ui = pkg + '/../luci-app-cortex/htdocs/luci-static/resources';
	const data = fs.readfile(ui + '/cortex/data.js') ?? '';
	const clients = fs.readfile(ui + '/cortex/clientpanel.js') ?? '';

	eq(trim(fs.readfile(pkg + '/files/cortex-clientid.keep') ?? ''), st.PERSIST, 'the keep file keeps state.PERSIST');

	/* once a day by the clock, also on a router that is switched off at night */
	const due = (now, saved, up, failed) => st.persist_due(now, saved, st.PERSIST_EVERY, up, failed), T = 1767225600, DAY = 86400;
	eq(st.PERSIST_EVERY, DAY, 'the devices are saved once a day');
	eq([ due(T, null, 60), due(T, null, 600) ], [ false, true ], 'never saved: after the first round');
	eq([ due(T + 3600, T, 3000), due(T + DAY - 1, T, DAY - 1), due(T + DAY, T, 700) ], [ false, false, true ], 'saved today: tomorrow, after a restart too');
	eq(due(T, T + DAY, 700), true, 'a file from the future does not stop it');
	eq([ due(T, null, 900, 60), due(T, null, 9000, 3600) ], [ false, true ], 'a write that failed: again in an hour');

	/* what a person typed in is committed in the same call */
	const plugin = fs.readfile(pkg + '/files/rpcd-cortex-clientid.uc') ?? '';
	for (let name in [ 'set_alias', 'del_alias', 'set_override' ]) {
		const from = index(plugin, `\t${name}: {\n`), body = from < 0 ? '' : substr(plugin, from, index(substr(plugin, from), '\n\t}'));
		ok(index(body, "c.commit('cortex')") > 0 && !match(body, /persist|ubus/), `${name}: saved at once`);
	}

	eq(match(data, /const FP_BASE = '([^']+)'/)?.[1], fp.CDN, 'data.js FP_BASE is fingerprint.uc CDN');

	/* the object literal, up to its closing brace (regexes stop at line ends) */
	const at = index(data, 'const CLASS_GROUP = {');
	const blk = at < 0 ? '' : substr(data, at, index(substr(data, at), '}'));
	const groups = {};

	for (let m in match(blk, /([a-z]+): '([a-z]+)'/g))
		groups[m[1]] = m[2];

	eq(groups, fp.GROUP, 'data.js CLASS_GROUP is fingerprint.uc GROUP');
	eq(match(clients, /[Ee]very [0-9]+ seconds/), null, 'the Clients page does not repeat history.uc SAMPLE_S');

	eq([ st.icons_on(null), st.icons_on('1'), st.icons_on('on'), st.icons_on('true'), st.icons_on('0'), st.icons_on('') ],
		[ true, true, true, true, false, false ], 'device icons default on');
}

/* ------------------------------------------------------------ done */

/* ------------------------------------------------------------ presence */

section('presence');
{
	const own = '00:00:5E:00:53:01', q = presence.request(own, '192.0.2.1', '192.0.2.20');

	eq(length(q), 28, 'request: length');
	eq(hexenc(q), '0001080006040001' + '00005e005301' + 'c0000201' + '000000000000' + 'c0000214', 'request: bytes');
	eq(presence.request(null, '192.0.2.1', '192.0.2.20'), null, 'request: no own MAC');
	eq(presence.request(own, null, '192.0.2.20'), null, 'request: no own address');
	eq(presence.answer(q), null, 'a request is no answer');

	const a = hexdec('0001080006040002' + '00005e005314' + 'c0000214' + '00005e005301' + 'c0000201');

	eq(presence.answer(a), '192.0.2.20', 'answer: the sender\'s address');
	eq(presence.answer(a + '\x00\x00\x00\x00'), '192.0.2.20', 'answer: padded frame');
	eq(presence.answer(substr(a, 0, 16)), null, 'answer: cut off');
	eq(presence.answer(''), null, 'answer: empty');

	const r = { };

	presence.heard(r, 1000);
	eq(presence.round(r, 1000 + presence.HEARD_S - 1), null, 'heard of lately: not asked');
	for (let i = 0; i < presence.ASKS; i++)
		eq(presence.round(r, 2000 + 60 * i), 'ask', 'quiet: asked');
	eq(r.silent, false, 'not silent while the last answer may come');
	eq(presence.round(r, 2300), 'silent', 'no answer: silent');
	eq(presence.round(r, 2400), null, 'silent: not asked again');
	eq([ presence.heard(r, 2500), r.silent ], [ true, false ], 'heard again: back');
	eq(presence.round(r, 2600), null, 'back: not asked');
	eq(presence.round(r, 2800), 'ask', 'quiet again: asked');
	eq([ presence.heard(r, 2801), r.asked ], [ false, 0 ], 'an answer starts the count again');
	presence.heard(r, 100);
	eq(r.heard, 2801, 'an older sighting does not count back');
	eq(presence.round({}, 5), 'ask', 'a device restored from the cache is asked');
}

printf('%d passed, %d failed\n', passed, failed);
exit(failed ? 1 : 0);
