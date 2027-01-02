// cortex.ikev2: the IKEv2 VPN of Settings > VPN, and the daemon that it shares with
// the site-to-site tunnels (cortex.ipsec). All its facts are here: paths,
// names, ports, the proposals, what a device gets. The program
// (/usr/sbin/cortex-ikev2), the rpcd object (cortex.ikev2) and the tests import
// it; shell scripts ask "cortex-ikev2 env".
//
// The settings are UCI, as WireGuard's: an interface with proto PROTO and its
// devices as sections of type PROTO_<interface>. The keys are in DIR. The
// router never stores the key of a device: it is in the profile, once.
//
// Licensed to the public under the Apache License 2.0.

'use strict';

import { access, chmod, lsdir, mkdir, open, popen, readfile, readlink, rename, rmdir, stat, unlink, writefile } from 'fs';
import * as ubus from 'ubus';
import * as uci from 'uci';
import * as common from 'cortex.common';
import { quote } from 'cortex.common';
import * as ipsec from 'cortex.ipsec';
import { listen } from 'cortex.vici';

const ROOT = getenv('IKEV2_ROOT') ?? '';	// tests

export const PROTO = 'ikev2', IFACE = 'ikev2';
export const DIR = ROOT + '/etc/ikev2', RUN = ROOT + '/var/run/ikev2';
// the pre-shared keys of the site-to-site tunnels, a file for each
export const KEYDIR = DIR + '/psk';
const LOCK = ROOT + '/var/lock/cortex-ikev2.lock';
export const PROGRAM = getenv('IKEV2_PROGRAM') ?? '/usr/sbin/cortex-ikev2';
export const KEYS = getenv('IKEV2_KEYS') ?? '/usr/libexec/ikev2-keys';
export const CHARON = getenv('IKEV2_CHARON') ?? '/usr/lib/ipsec/charon', SWANCTL = getenv('IKEV2_SWANCTL') ?? '/usr/sbin/swanctl';
// the mark that ties the tunnels to the interface (xfrm if_id); a site-to-site tunnel's is its number more
export const IFID = 4500;
const IP6SHARE = getenv('IKEV2_IP6SHARE') ?? '/usr/sbin/cortex-ip6share';
export const MTU = ipsec.MTU;
export const PORTS = [ 500, 4500 ];
export const MODULES = [ 'xfrm_interface', 'xfrm_user', 'esp4', 'esp6', 'authenc', 'echainiv' ];
export const TYPES = [ 'apple', 'windows', 'android', 'other' ];
export const DEVICES_MAX = 32;
// a profile that nobody fetches is gone after this many seconds
export const KEEP = 600;
const SID = /^[a-z0-9_]{1,32}$/;

// AES-CBC with SHA-256 first: what the crypto chip (EIP-93) does in one go,
// and what iPhone, Mac, Windows (set by our script) and Android all have. AES-128
// for the data: the chip does 492 Mbit/s with it and 366 with AES-256 (1,424 bytes)
// The key exchange of a renewal is the device's choice (none at the end)
const IKE = [ 'aes256-sha256-ecp256-x25519-modp3072-modp2048', 'aes256gcm16-prfsha256-ecp256-x25519-modp3072' ];
const ESP = [ 'aes128-sha256-ecp256-x25519-modp3072-modp2048-modpnone', 'aes256-sha256-ecp256-x25519-modp3072-modp2048-modpnone',
	'aes256gcm16-ecp256-x25519-modp3072-modpnone' ];

// { code, out } of a program; no shell reads the arguments
function run(args, input) {
	const p = popen(`${input != null ? `printf '%s\\n' ${quote(input)} | ` : ''}${join(' ', map(args, quote))} 2>&1; echo "=$?"`, 'r');
	const all = p?.read('all') ?? '', at = rindex(all, '=');

	p?.close();
	return { code: at < 0 ? 1 : int(substr(all, at + 1)), out: substr(all, 0, at < 0 ? 0 : at) };
}

// a file that is there whole or not at all
function put(file, text, mode) {
	const tmp = `${file}.new`;

	unlink(tmp);

	const f = open(tmp, 'w', mode ?? 0600);

	if (!f)
		return false;

	const n = f.write(text);

	f.close();
	return n == length(text) && !!rename(tmp, file);
}

function folder(d) {
	if (!access(d))
		mkdir(d, 0700);
	chmod(d, 0700);
}

/* keys and settings are written and given to the daemon by one process at a
   time: the service, a new address and the web page may all want it at once */
function alone(fn) {
	const f = open(LOCK, 'w', 0600);

	f?.lock('x');

	const r = fn();

	f?.lock('u');
	f?.close();
	return r;
}

const B64 = /^[A-Za-z0-9+\/=]+$/;

const in_hex = (s) => join('', map(split(s, ''), (c) => sprintf('%02x', ord(c))));

function hex(n) {
	const f = open('/dev/urandom', 'r'), b = f.read(n);

	f.close();
	return in_hex(b);
}

// --- the settings -----------------------------------------------------------

// the router's own name inside certificates and profiles: made once, no name of the Internet
export function router_id() {
	const have = trim(readfile(`${DIR}/id`) ?? '');

	if (match(have, /^vpn-[0-9a-f]{6}\.internal$/))
		return have;
	folder(DIR);

	const id = `vpn-${hex(3)}.internal`;

	put(`${DIR}/id`, `${id}\n`);
	return id;
};

export function device_id(sid) {
	return `${replace(replace(sid, /^ikev2_/, ''), '_', '-')}.${router_id()}`;
};

const ca_name = () => `Router VPN ${substr(router_id(), 4, 6)}`;

// { server, devices } as saved; server is null when there is none
export function settings() {
	const c = uci.cursor(getenv('IKEV2_UCI') ?? null), s = c.get_all('network', IFACE);
	const r = { server: null, devices: [], sites: ipsec.read(c) };

	if (s?.proto != PROTO)
		return r;

	const a = match(filter(ipsec.words(s.addresses), (x) => index(x, ':') < 0)[0] ?? '', /^([0-9.]+)\/([0-9]+)$/);

	r.server = { on: s.disabled != '1' && s.auto != '0', address: a?.[1], bits: +a?.[2], endpoint: s.cortex_endpoint ?? '',
		dns: ipsec.words(s.cortex_dns), all: s.cortex_all != '0', ip6: s.cortex_ip6share == '1' };
	c.foreach('network', `${PROTO}_${IFACE}`, (d) => {
		if (match(d['.name'], SID) && length(r.devices) < DEVICES_MAX)
			push(r.devices, { sid: d['.name'], on: d.disabled != '1', name: d.description ?? '', type: d.type ?? 'other',
				address: d.address, v6: int(d.cortex_v6_id ?? 0) });
	});
	r.domain = c.get_first('dhcp', 'dnsmasq', 'domain') ?? 'lan';
	return r;
};

export function network(address, bits) {
	return common.network(`${address}/${bits}`).text;
};

// "2001:db8:1:2" of an address; cortex-ip6share writes prefixes the same way
export function prefix64(address) {
	const b = iptoarr(address);

	return b && join(':', map([ 0, 2, 4, 6 ], (i) => sprintf('%x', b[i] * 256 + b[i + 1])));
};

// what the router's networks say now: the addresses of the Internet side, the LAN's subnets and IPv6 prefix
export function around() {
	const r = { wan: [], lan: [], prefix: null, home: null, own: [], down: [] };
	const list = ubus.connect()?.call('network.interface', 'dump')?.interface ?? [];

	for (let i in list) {
		if (i.proto == ipsec.PROTO && !i.up && !i.pending)
			push(r.down, i.interface);
		if (!i.up)
			continue;
		if (i.proto != ipsec.PROTO && i.interface != 'loopback') {
			for (let a in [ ...(i['ipv4-address'] ?? []), ...(i['ipv6-address'] ?? []) ])
				push(r.own, [ `${a.address}/${a.mask}`, i.interface, i.proto ]);
			for (let p in i['ipv6-prefix-assignment'] ?? [])
				if (p['local-address'])
					push(r.own, [ `${p['local-address'].address}/${p['local-address'].mask}`, i.interface, i.proto ]);
		}
		if (i.interface in [ 'wan', 'wan6', 'wan_6', 'wwan' ] || length(filter(i.route ?? [], (x) => x.target == '0.0.0.0' && x.mask == 0)))
			for (let a in [ ...(i['ipv4-address'] ?? []), ...(i['ipv6-address'] ?? []) ])
				if (!(a.address in r.wan))
					push(r.wan, a.address);
		if (i.interface == 'lan') {
			for (let a in i['ipv4-address'] ?? [])
				push(r.lan, network(a.address, a.mask));

			for (let p in i['ipv6-prefix-assignment'] ?? []) {
				const l = p['local-address'];

				if (l?.mask == 64 && !match(l.address, /^f[cd]/i)) {
					r.prefix ??= prefix64(l.address);
					r.home ??= l.address;
				}
			}
		}
	}
	return r;
};

// a device's IPv6 address, after the plan of ip6plan.sh (IP6_IKE); tests/run.sh compares
export function address6(prefix, id) {
	return prefix && id > 0 ? sprintf('%s::f:2:%x', prefix, id) : null;
};

// not reachable from the Internet: cortex/data.js PRIVATE4 (tests/run.sh compares)
export const PRIVATE4 = [ '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24', '192.168.0.0/16' ];

function reachable(a) {
	if (index(a, ':') >= 0)
		return !match(a, /^f[cdef]/i);
	return !length(filter(PRIVATE4, (r) => {
		const p = split(r, '/');

		return network(a, +p[1]) == r;
	}));
}

/* what people connect to: the name they gave, or the addresses of the Internet
   side, IPv4 first. Behind a provider's shared address (CGNAT) only IPv6 is left */
export function names(s, net) {
	if (length(s?.endpoint))
		return match(s.endpoint, /^[A-Za-z0-9.-]+$/) || index(s.endpoint, ':') >= 0 && iptoarr(s.endpoint) ? [ s.endpoint ] : [];

	const a = filter(net.wan, reachable);

	return [ ...filter(a, (x) => index(x, ':') < 0), ...filter(a, (x) => index(x, ':') >= 0),
		...(net.home && !length(filter(a, (x) => index(x, ':') >= 0)) ? [ net.home ] : []) ];
};

// --- strongSwan's settings ---------------------------------------------------

export function daemon_conf() {
	return `# written by cortex-ikev2
charon {
	threads = 6
	install_routes = no
	install_virtual_ip = no
	port = ${PORTS[0]}
	port_nat_t = ${PORTS[1]}
	replay_window = 128
	multiple_authentication = no
	send_vendor_id = no
	plugins {
		vici {
			socket = unix://${RUN}/charon.vici
		}
	}
	syslog {
		identifier = ikev2
		daemon {
			default = 0
		}
	}
}
swanctl {
	socket = unix://${RUN}/charon.vici
}
`;
};

const device6 = (s, net, d) => s.ip6 && s.all ? address6(net.prefix, d.v6) : null;

/* A connection for each device and each name that a device may ask for (IDr):
   Apple asks for the router's own name, Android for the address it was given,
   Windows for none. Only the device's own certificate opens its connection,
   and so each device has its address. */
export function connections(c, net, have) {
	if (!c.server?.address)
		return '# written by cortex-ikev2\n';

	const s = c.server, out = [], pools = [];
	const list = filter(c.devices, (d) => s.on && d.on && d.address && have(d));
	const ids = [ router_id(), ...names(s, net) ];
	const local = s.all ? [ '0.0.0.0/0', '::/0' ] : [ ...net.lan, network(s.address, s.bits) ];

	for (let d in list) {
		const a6 = device6(s, net, d);
		const dns = length(s.dns) ? s.dns : [ s.address ];
		const dns6 = filter(dns, (x) => index(x, ':') >= 0), dns4 = filter(dns, (x) => index(x, ':') < 0);

		push(pools, `	${d.sid} {
		addrs = ${d.address}-${d.address}${length(dns4) ? `
		dns = ${join(',', dns4)}` : ''}
	}`);
		if (a6)
			push(pools, `	${d.sid}_6 {
		addrs = ${a6}-${a6}${length(dns6) ? `
		dns = ${join(',', dns6)}` : ''}
	}`);

		for (let i, id in ids)
			push(out, `	${d.sid}-${i} {
		version = 2
		proposals = ${join(',', IKE)}
		pools = ${d.sid}${a6 ? `,${d.sid}_6` : ''}
		unique = replace
		send_cert = always
		dpd_delay = 60s
		${/* Windows asks for new keys itself and refuses the router's wish */ d.type == 'windows' ? 'rekey_time = 0s' : 'rekey_time = 8h'}
		local {
			auth = pubkey
			certs = ${DIR}/server.crt
			id = ${id}
		}
		remote {
			auth = pubkey
			certs = ${DIR}/devices/${d.sid}.crt
			id = %any
		}
		children {
			${d.sid} {
				local_ts = ${join(',', local)}
				esp_proposals = ${join(',', ESP)}
				if_id_in = ${IFID}
				if_id_out = ${IFID}
				${d.type == 'windows' ? 'rekey_time = 0s' : 'rekey_time = 1h'}
				dpd_action = clear
			}
		}
	}`);
	}
	return `# written by cortex-ikev2
connections {
${join('\n', out)}
}
pools {
${join('\n', pools)}
}
authorities {
	router {
		cacert = ${DIR}/ca.crt
	}
}
`;
};

// the Internet side has an IPv4 address, and nobody can reach it
const is_shared = (net) => length(filter(net.wan, (a) => index(a, ':') < 0)) > 0 && !length(filter(net.wan, (a) => index(a, ':') < 0 && reachable(a)));

// a tunnel's pre-shared key in hex, null without one
function psk(t) {
	const k = match(t.key, /^[0-9a-f]{16}$/) ? readfile(`${KEYDIR}/${t.key}`) : null;

	return length(k) ? in_hex(k) : null;
}

const problem = (c, net, t) => ipsec.problem(t, c.sites, net, is_shared(net), psk(t));

/* The site-to-site tunnels that are on and have nothing wrong: { text, want },
   want: name -> what it was made of, so a change of any of it makes the tunnel anew */
function sites(c, net) {
	const conns = [], secrets = [], want = {};

	for (let t in c.sites)
		if (t.on && !problem(c, net, t)) {
			const r = ipsec.connection(t, IFID + ipsec.number_of(t.name), psk(t));

			push(conns, r.connection);
			push(secrets, r.secret);
			want[t.name] = { key: `${r.connection}${t.key}`, parts: ipsec.children(t), starts: t.starts && t.remote != '' };
		}
	return { want, text: length(conns) ? `connections {
${join('\n', conns)}
}
secrets {
${join('\n', secrets)}
}
` : '' };
}

const has_cert = (d) => !!access(`${DIR}/devices/${d.sid}.crt`);

/* What each device may have: another certificate or address ends its tunnel.
   v6: the devices that cortex-ip6share has to make a way for */
function wanted(c, net) {
	const r = { devices: {}, v6: [], sites: {} };

	for (let d in c.devices) {
		const f = c.server.on && d.on ? stat(`${DIR}/devices/${d.sid}.crt`) : null;

		if (c.server.on && d.on && c.server.ip6 && c.server.all && d.v6 > 0)
			push(r.v6, d.v6);
		if (f)
			r.devices[d.sid] = { key: `${d.address} ${f.mtime} ${f.inode}`, v6: device6(c.server, net, d) };
	}
	return r;
}

/* The networks behind a tunnel, each with this router's own address for its own
   packets there: one in the tunnel's networks, the LAN's before any other and the
   devices' VPN's last. The kernel drops a route when the address in it goes, so
   keep_routes() sets it again; what the LAN sends has a second route without an
   address (ikev2.proto), which stays */
export const METRIC = 1024;

function routes(t, net) {
	const first = (o) => o[1] == 'lan' ? 0 : o[2] == PROTO ? 2 : 1, list = [];

	for (let n in [ 0, 1, 2 ])
		push(list, ...map(filter(net.own, (o) => first(o) == n), (o) => common.network(split(o[0], '/')[0])));
	return map(t.remotes, (x) => {
		const r = common.network(x);

		return [ r.text, filter(list, (a) => length(a.a) == length(r.a) && length(filter(t.local, (l) => ipsec.overlap(common.network(l), a))))[0]?.text ];
	});
}

// not with these: then there is no interface either. Of the rest netifd hears nothing, only the daemon
const usable = (c, net, t) => !(problem(c, net, t) in [ 'nets', 'overlap_self', 'overlap_own', 'overlap_other' ]);

/* networks come and go: the tunnels themselves go on, only their routes follow */
function keep_routes(c, net) {
	for (let t in c.sites) {
		if (!t.on || t.name in net.down || !usable(c, net, t))
			continue;

		const have = {};

		for (let l in split(run([ 'ip', '-4', 'route', 'show', 'dev', t.name ]).out, '\n')) {
			const m = match(l, /^([0-9.\/]+) (.* )?src ([0-9.]+)/);

			if (m && index(l, ' metric ') < 0)
				have[common.network(m[1])?.text] = m[3];
		}
		for (let r in routes(t, net))
			if (r[1] && index(r[0], ':') < 0 && common.network(have[r[0]] ?? '')?.text != r[1])
				run([ 'ip', '-4', 'route', 'replace', r[0], 'dev', t.name, 'proto', 'static', 'scope', 'link', 'src', split(r[1], '/')[0] ]);
	}
}

export function follow() {
	return alone(() => keep_routes(settings(), around()));
};

/* A device that is not in the settings any more: its certificate goes at once, and
   a profile that waits to be fetched. So nobody gets in with the old one, also when
   a device of the same name is added later */
function forget(c) {
	const gone = (sid) => !length(filter(c.devices, (d) => d.sid == sid));

	for (let f in lsdir(`${DIR}/devices`) ?? [])
		if (gone(replace(f, /\.crt$/, '')))
			unlink(`${DIR}/devices/${f}`);
	for (let f in lsdir(`${RUN}/out`) ?? [])
		if (match(f, SID) && gone(f))
			unlink(`${RUN}/out/${f}`);
	return null;
}

const saved = (file) => json(readfile(`${RUN}/${file}`) || '{}');

function prepare_now() {
	const c = settings();

	if (!c.server?.address && !length(c.sites))
		return 'There is no IKEv2 VPN in the settings.';
	folder(DIR);
	folder(`${DIR}/devices`);
	folder(RUN);
	folder(`${RUN}/private`);
	forget(c);

	const net = around();

	for (let job in !c.server?.address ? [] : [ [ 'ca', DIR, ca_name() ], [ 'server', DIR, router_id(), ...names(c.server, net) ] ]) {
		const r = run([ KEYS, ...job ]);

		if (r.code != 0 && r.code != 3)
			return trim(r.out);
	}

	const now = wanted(c, net), was = saved('wanted').v6, site = sites(c, net);

	now.sites = site.want;
	// netifd does not try again what was refused once
	for (let name in net.down)
		if (site.want[name])
			system([ getenv('IKEV2_IFUP') ?? '/sbin/ifup', name ]);
	keep_routes(c, net);

	// a new device is no news for the networks, so nobody else tells cortex-ip6share
	if (was && `${was}` != `${now.v6}` && access(IP6SHARE))
		system([ IP6SHARE, 'apply' ]);
	return put(`${RUN}/wanted`, `${now}`) && (!c.server?.address || put(`${RUN}/private/server.key`, readfile(`${DIR}/server.key`))) && put(`${RUN}/strongswan.conf`, daemon_conf()) &&
		put(`${RUN}/swanctl.conf`, connections(c, net, has_cert) + site.text) ? null : 'The settings could not be written.';
}

// keys and settings for the daemon; null or what went wrong
export function prepare() {
	return alone(prepare_now);
};

function swanctl(...args) {
	return run([ 'timeout', '20', 'env', `STRONGSWAN_CONF=${RUN}/strongswan.conf`, `SWANCTL_DIR=${RUN}`, SWANCTL, ...args ]);
}

export function running() {
	return stat(`${RUN}/charon.vici`)?.type == 'socket';
};

/* swanctl --raw, a line for each tunnel: "list-sa event {name {key=value
   key=[a b] child-sas {...}}}". Words without a key are passed over. */
export function parse_raw(text) {
	const all = [];

	for (let l in split(text, '\n')) {
		if (!match(l, /^list-sa event/))
			continue;

		const top = {}, stack = [ top ];
		let rest = substr(l, index(l, '{') + 1), m;

		while (length(stack) && (m = match(rest, /^[ \t]*(\}|([^ \t={}]+)[ \t]*(\{|=\[([^\]]*)\]|=([^ \t{}]*))|[^ \t}]+)/))) {
			const o = stack[length(stack) - 1];

			rest = substr(rest, length(m[0]));
			if (m[1] == '}')
				pop(stack);
			else if (m[3] == '{')
				push(stack, o[m[2]] = {});
			else if (substr(m[3] ?? '', 0, 2) == '=[')
				o[m[2]] = filter(split(m[4], ' '), length);
			else if (m[3])
				o[m[2]] = m[5];
		}
		push(all, top);
	}
	return all;
};

export function sas() {
	const out = [];

	if (!running())
		return out;
	for (let o in parse_raw(swanctl('--list-sas', '--raw').out))
		for (let name, s in o) {
			const t = { id: s.uniqueid, sid: replace(name, /-[0-9]+$/, ''), up: s.state == 'ESTABLISHED', since: +s.established,
				from: s['remote-host'], rx: 0, tx: 0, parts: 0, names: [], cipher: null, address: s['remote-vips'] ?? [] };

			for (let n, k in s['child-sas'] ?? {})
				if (k.state == 'INSTALLED') {
					t.parts++;
					push(t.names, k.name);
					t.rx += +k['bytes-in'];
					t.tx += +k['bytes-out'];
					t.cipher = join(' ', filter([ k['encr-alg'], k['encr-keysize'], k['integ-alg'] ], length));
				}
			push(out, t);
		}
	return out;
};

/* Give the daemon its settings, and end the tunnels of devices that lost their
   right to one or have another address. First who may connect, then the tunnels,
   then the addresses: an address in use cannot be changed. */
function load_now() {
	const all = saved('wanted'), now = all.devices ?? {}, before = saved('loaded'), was = before.devices ?? {}, bad = [];
	const give = (what) => {
		const r = swanctl(`--load-${what}`, ...(what == 'creds' ? [ '--noprompt' ] : []), '--file', `${RUN}/swanctl.conf`);

		return r.code ? trim(r.out) || 'The VPN service does not answer.' : null;
	};
	const end = filter(keys(was), (sid) => now[sid]?.key != was[sid].key || was[sid].v6 && now[sid].v6 != was[sid].v6);

	for (let what in [ 'creds', 'authorities', 'conns' ])
		push(bad, give(what));
	if (length(end))
		for (let t in sas())
			if (t.sid in end)
				swanctl('--terminate', '--ike-id', t.id, '--force', '--timeout', '2');
	push(bad, give('pools'));

	/* a tunnel between sites that is new or not as it was: the old one ends, and
	   the new one starts. The daemon's own start does not see a new key */
	const nows = all.sites ?? {}, wass = before.sites ?? {};

	for (let name in keys({ ...wass, ...nows }))
		if (wass[name] && nows[name]?.key != wass[name].key)
			swanctl('--terminate', '--ike', name, '--force', '--timeout', '2');
	for (let name, s in nows)
		if (before.sites && s.starts && s.key != wass[name]?.key)
			for (let part in s.parts)
				swanctl('--initiate', '--child', part, '--timeout', '1');

	const err = filter(bad, length)[0] ?? null;

	// after a failure the next run ends them again
	put(`${RUN}/loaded`, `${{ devices: err ? { ...now, ...was } : now, sites: err ? { ...nows, ...wass } : nows }}`);
	return err;
}

export function load() {
	return alone(load_now);
};

// both, with nothing in between: an older run never brings back what a newer one took away
export function reload() {
	return alone(() => prepare_now() || load_now());
};

// certificates and keys of devices and tunnels that are not in the settings any more
export function clean() {
	const c = settings(), used = map(c.sites, (t) => t.key);

	alone(() => forget(c));
	rmdir(`${DIR}/devices`);

	// a day for a key that waits for Apply, or comes back with the rollback of one
	for (let f in lsdir(KEYDIR) ?? [])
		if (!(f in used) && (stat(`${KEYDIR}/${f}`)?.mtime ?? 0) < time() - 86400)
			unlink(`${KEYDIR}/${f}`);
	rmdir(KEYDIR);
};

// keep a pre-shared key under the name that UCI gets; what is wrong with it, or null
export function keep_key(tag, key) {
	if (!match(tag ?? '', /^[0-9a-f]{16}$/) || type(key) != 'string')
		return 'The key could not be saved.';
	if (length(key) < ipsec.KEY_MIN || length(key) > ipsec.KEY_MAX || !match(key, regexp(ipsec.KEY_RE)))
		return 'The key has characters that cannot be used, or is too short or too long.';
	folder(DIR);
	folder(KEYDIR);
	return put(`${KEYDIR}/${tag}`, key) ? null : 'The key could not be saved.';
};

// what netifd needs for a tunnel's interface: { ifid, mtu, routes: [[network, this router's address in it]] }; null while it cannot be used
export function site(name) {
	const c = settings(), net = around(), t = filter(c.sites, (x) => x.name == name)[0];

	if (!t || !usable(c, net, t))
		return null;
	return { ifid: IFID + ipsec.number_of(name), mtu: t.mtu, routes: map(routes(t, net), (r) => [ r[0], r[1] ? split(r[1], '/')[0] : null ]) };
};

// the VPN is off: what was there for the daemon goes
export function off() {
	alone(() => {
		for (let f in [ 'charon.vici', 'private/server.key', 'swanctl.conf', 'strongswan.conf', 'wanted', 'loaded', 'error', 'why' ])
			unlink(`${RUN}/${f}`);
		rmdir(`${RUN}/private`);
	});
};

/* Beside the daemon while there are tunnels between sites: keeps why one is
   down, for the page, and starts again what ended or what the daemon gave up (it
   does after a refusal, or when a name had no address). Not the daemon's own
   close_action: when both sides start at the same moment, each ends the other's
   connection, and both would start again at once, over and over. So one that
   ended starts again after a moment that is not the same on both sides.
   Returns when the daemon is gone. */
const AGAIN = +(getenv('IKEV2_AGAIN') ?? 60);

export function watch() {
	const whys = {}, from = {};
	let due = time() + AGAIN, c = settings(), told = '';

	// the tunnel that a message is about; before it is chosen there is only the address
	const whose = (m) => {
		const at = match(m.msg, /^([0-9A-Fa-f.:]+) is initiating an IKE_SA|looking for peer configs matching [^[]*\[[^]]*\]\.\.\.([^[]+)\[([^]]*)\]/);

		if (length(keys(from)) > 200)
			for (let k in keys(from))
				delete from[k];
		if (at)
			from[m['ikesa-uniqueid']] = { address: at[1] ?? at[2], id: at[3] };
		if (filter(c.sites, (t) => t.name == m['ikesa-name'])[0])
			return m['ikesa-name'];

		const who = from[m['ikesa-uniqueid']];

		return who ? filter(c.sites, (t) => t.on && (t.remote == who.address || who.id && (t.remote_id || t.remote) == who.id))[0]?.name : null;
	};
	const save = () => {
		if (`${whys}` != told)
			put(`${RUN}/why`, told = `${whys}`);
	};

	save();
	return listen(`${RUN}/charon.vici`, 'log', (m) => {
		const name = whose(m), w = name ? ipsec.why(m.msg) : null;

		if (!name)
			return;
		if (match(m.msg, /^(inbound )?CHILD_SA .* established/) || whys[name]?.why == 'silent' && match(m.msg, /^parsed /))
			delete whys[name];
		else if (w && !(w == 'silent' && whys[name]?.why && whys[name].at > time() - AGAIN))
			whys[name] = { why: w, at: time() };
		if (match(m.msg, /^(deleting|closing|received DELETE for) /))
			due = min(due, time() + 1 + clock()[1] % 5);
		save();
	}, () => {
		if (time() < due)
			return;
		due = time() + AGAIN;
		c = settings();
		follow();

		const live = sas(), want = saved('wanted').sites ?? {};

		for (let name, s in want) {
			const mine = filter(live, (x) => x.sid == name);

			// one that is being set up is left alone
			if (s.starts && !length(filter(mine, (x) => !x.up || x.parts >= length(s.parts))))
				for (let part in s.parts)
					if (!length(filter(mine, (x) => part in x.names)))
						swanctl('--initiate', '--child', part, '--timeout', '1');
		}
	});
};

/* once a week: the server's certificate is made again before it ends. Written
   only when it changed; null takes the line out */
export const TAG = '# cortex-ikev2';

export function weekly(on) {
	const at = common.spread(common.router_seed(), 7 * 24 * 60);

	return common.crontab_update(on ? `${at % 60} ${int(at / 60) % 24} * * ${int(at / 1440)} ${PROGRAM} weekly ${TAG}` : null, TAG);
};

// --- what the page shows -----------------------------------------------------

// is somebody at it? The file has the process; for a moment it has none yet
function making(sid) {
	const file = `${RUN}/out/${sid}.busy`, pid = trim(readfile(file) ?? '');

	return length(pid) ? !!access(`/proc/${pid}`) : (stat(file)?.mtime ?? 0) > time() - 30;
}

export function status() {
	const c = settings(), on = running(), net = around();
	const r = { installed: !!access(CHARON), types: TYPES, max: DEVICES_MAX, ports: PORTS, running: on, server: names(c.server, net)[0] ?? null,
		shared: is_shared(net),
		ready: !!access(`${DIR}/server.crt`), error: trim(readfile(`${RUN}/error`) ?? '') || null, devices: {}, sites: {} };
	const live = on ? sas() : [];

	for (let d in c.devices) {
		// the newest: an old one that lost its connection takes a while to end
		const t = sort(filter(live, (x) => x.sid == d.sid && x.up), (a, b) => a.since - b.since)[0];

		r.devices[d.sid] = { profile: has_cert(d), making: making(d.sid), made: !!access(`${RUN}/out/${d.sid}`),
			...(t ? { since: t.since, from: t.from, rx: t.rx, tx: t.tx, cipher: t.cipher, address: t.address } : {}) };
	}

	const told = length(c.sites) ? saved('why') : {};

	for (let t in c.sites) {
		const up = sort(filter(live, (x) => x.sid == t.name && x.up), (a, b) => b.parts - a.parts || a.since - b.since)[0], wrong = t.on ? problem(c, net, t) : null;

		r.sites[t.name] = { problem: wrong, ...(up?.parts ? { since: up.since, from: up.from, rx: up.rx, tx: up.tx, cipher: up.cipher,
			// the daemon gives up after minutes only, as a line may be back before; until then the page says it
			quiet: told[t.name]?.why == 'silent' } :
			{ why: wrong || !t.on ? null : up ? told[t.name]?.why ?? 'nets' : told[t.name]?.why }) };
	}
	r.ipsec = { chip: ipsec.chip(), enc: ipsec.ENC, hash: ipsec.HASH, dh: ipsec.DH, defaults: ipsec.DEFAULTS, max: ipsec.MAX, id_re: ipsec.ID_RE, id_max: ipsec.ID_MAX, key_re: ipsec.KEY_RE, key_min: ipsec.KEY_MIN, key_max: ipsec.KEY_MAX,
		life: [ ipsec.LIFE_MIN, ipsec.LIFE_MAX ], dpd: [ ipsec.DPD_MIN, ipsec.DPD_MAX ], mtu: [ ipsec.MTU_MIN, ipsec.MTU_MAX ] };
	return r;
};

// --- profiles ----------------------------------------------------------------

const xml = (s) => replace(replace(replace(`${s}`, '&', '&amp;'), '<', '&lt;'), '>', '&gt;');

function plist(v, t) {
	t ??= '\t';
	switch (type(v)) {
	case 'int': return `<integer>${v}</integer>`;
	case 'bool': return v ? '<true/>' : '<false/>';
	case 'array': return `<array>\n${join('', map(v, (x) => `${t}\t${plist(x, t + '\t')}\n`))}${t}</array>`;
	case 'object':
		if (exists(v, 'base64'))
			return `<data>${v.base64}</data>`;
		return `<dict>\n${join('', map(keys(v), (k) => `${t}\t<key>${xml(k)}</key>\n${t}\t${plist(v[k], t + '\t')}\n`))}${t}</dict>`;
	}
	return `<string>${xml(v)}</string>`;
}

function uuid() {
	const h = hex(16);

	return uc(`${substr(h, 0, 8)}-${substr(h, 8, 4)}-4${substr(h, 13, 3)}-a${substr(h, 17, 3)}-${substr(h, 20, 12)}`);
}

/* iPhone, iPad, Mac: three parts, the CA, the device's key, the VPN. The
   same identifiers again, so a new profile takes the place of the old one */
export function apple(p) {
	const base = `internal.${substr(p.router, 0, 10)}.${split(p.id, '.')[0]}`, ca = uuid(), cert = uuid();
	const sa = (min, aes) => ({ EncryptionAlgorithm: aes, IntegrityAlgorithm: 'SHA2-256', DiffieHellmanGroup: 19, LifeTimeInMinutes: min });
	const part = (kind, name, id, more) => ({ PayloadType: kind, PayloadVersion: 1, PayloadIdentifier: `${base}.${name}`, PayloadUUID: id,
		PayloadDisplayName: p.title, ...more });

	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
	${plist({
		PayloadType: 'Configuration', PayloadVersion: 1, PayloadIdentifier: base, PayloadUUID: uuid(), PayloadDisplayName: p.title,
		PayloadContent: [
			part('com.apple.security.root', 'ca', ca, { PayloadContent: { base64: p.ca } }),
			part('com.apple.security.pkcs12', 'key', cert, { Password: p.password, PayloadContent: { base64: p.p12 } }),
			part('com.apple.vpn.managed', 'vpn', uuid(), { UserDefinedName: p.title, VPNType: 'IKEv2', IKEv2: {
				RemoteAddress: p.server, RemoteIdentifier: p.router, LocalIdentifier: p.id,
				AuthenticationMethod: 'Certificate', CertificateType: 'RSA', PayloadCertificateUUID: cert,
				ServerCertificateIssuerCommonName: p.issuer, ExtendedAuthEnabled: 0, EnablePFS: 1, DeadPeerDetectionRate: 'Medium',
				IKESecurityAssociationParameters: sa(1440, 'AES-256'), ChildSecurityAssociationParameters: sa(480, 'AES-128') },
				...(p.all ? {} : { DNS: { ServerAddresses: p.dns, SupplementalMatchDomains: [ p.domain ] } }) })
		]
	})}
</plist>
`;
};

const ps = (s) => `'${replace(`${s}`, /('|\xe2\x80[\x98-\x9b])/g, "''")}'`;

// Windows: a script, as its own window offers only weak keys
export function windows(p) {
	return `\xef\xbb\xbf# ${p.title}
# Right-click this file and choose "Run with PowerShell". It adds the VPN and its
# certificates to this computer. Windows asks for your permission first.
# It holds the key of this computer: delete it afterwards.
$ErrorActionPreference = 'Stop'
$me = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
	Start-Process powershell.exe -Verb RunAs -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File \`"$PSCommandPath\`""
	exit
}
try {
	$name = ${ps(p.title)}
	$all = New-Object Security.Cryptography.X509Certificates.X509Certificate2Collection
	$all.Import([Convert]::FromBase64String('${p.p12}'), ${ps(p.password)}, 'MachineKeySet,PersistKeySet')
	foreach ($c in $all) {
		$where = 'Root'
		if ($c.HasPrivateKey) { $where = 'My' } else { $ca = $c }
		$store = New-Object Security.Cryptography.X509Certificates.X509Store($where, 'LocalMachine')
		$store.Open('ReadWrite')
		foreach ($old in @($store.Certificates | Where-Object { $_.Subject -eq $c.Subject -and $_.Thumbprint -ne $c.Thumbprint })) { $store.Remove($old) }
		$store.Add($c)
		$store.Close()
	}
	if (Get-VpnConnection -AllUserConnection -Name $name -ErrorAction SilentlyContinue) {
		Remove-VpnConnection -AllUserConnection -Name $name -Force
	}
	Add-VpnConnection -AllUserConnection -Name $name -ServerAddress ${ps(p.server)} -TunnelType Ikev2 -AuthenticationMethod MachineCertificate -EncryptionLevel Maximum${p.all ? '' : ' -SplitTunneling'} -Force
	Set-VpnConnection -AllUserConnection -Name $name -MachineCertificateIssuerFilter $ca -Force
	Set-VpnConnectionIPsecConfiguration -AllUserConnection -ConnectionName $name -EncryptionMethod AES256 -IntegrityCheckMethod SHA256 -DHGroup ECP256 -CipherTransformConstants AES128 -AuthenticationTransformConstants SHA256128 -PfsGroup ECP256 -Force
${join('', map(p.all ? [] : p.nets, (n) => `	Add-VpnConnectionRoute -AllUserConnection -ConnectionName $name -DestinationPrefix ${ps(n)}\n`))}	Write-Host "Done. Connect with the network symbol next to the clock."
} catch {
	Write-Host "This did not work: $_"
}
Read-Host 'Press Enter to close'
`;
};

// not more than n bytes, and no letter cut in half
function short(s, n) {
	while (length(s) > n) {
		while (n > 0 && (ord(s, n) & 0xc0) == 0x80)
			n--;
		s = substr(s, 0, n);
	}
	return s;
}

const device = (c, sid, kind) => filter(c.devices, (d) => d.sid == sid && d.type == kind)[0];
const UNSAVED = 'Apply your changes first.';

/* Make the key of a device and its profile, for the page to fetch once
   (take()). Runs in the background: an RSA key takes the router a while. */
function make_now(sid, kind) {
	const c = settings(), out = `${RUN}/out`, d = device(c, sid, kind);

	if (!c.server?.address || !d)
		return UNSAVED;

	const net = around(), server = names(c.server, net)[0];

	if (!server)
		return 'Enter the server\'s Public Address first: the router has no address on the Internet side now.';

	const err = prepare();

	if (err)
		return err;

	const id = device_id(sid), password = hex(8), file = `${out}/.${sid}.p12`;
	const r = run([ KEYS, 'device', DIR, sid, id, file ], password);
	const p12 = b64enc(readfile(file) ?? ''), ca = trim(run([ KEYS, 'root', DIR ]).out);

	unlink(file);
	if (r.code)
		return trim(r.out);
	if (!match(ca, B64))
		return 'The router\'s certificate could not be read.';

	const p = { router: router_id(), id, issuer: ca_name(), server, p12, ca, password, all: c.server.all, domain: c.domain,
		title: `VPN ${short(trim(replace(d.name || sid, /[\x01-\x1f\x7f]/g, ' ')), 60)}`, dns: length(c.server.dns) ? c.server.dns : [ c.server.address ],
		nets: [ ...net.lan, network(c.server.address, c.server.bits) ] };
	const f = kind == 'apple' ? [ 'mobileconfig', 'application/x-apple-aspen-config', b64enc(apple(p)) ] :
		kind == 'windows' ? [ 'ps1', 'text/plain', b64enc(windows(p)) ] : [ 'p12', 'application/x-pkcs12', p12 ];

	if (!put(`${out}/${sid}`, `${{ type: kind, ext: f[0], mime: f[1], data: f[2], server, id, router: p.router,
		...(f[0] == 'p12' ? { password } : {}) }}`))
		return 'The profile could not be written.';
	// it may have been removed meanwhile
	return running() ? reload() : alone(() => forget(settings()));
}

export function make(sid, kind) {
	if (!match(sid ?? '', SID) || !(kind in TYPES))
		return 'This device cannot have a profile.';
	folder(RUN);
	folder(`${RUN}/out`);
	writefile(`${RUN}/out/${sid}.busy`, readlink('/proc/self'));

	const err = make_now(sid, kind);

	unlink(`${RUN}/out/${sid}.busy`);
	return err;
};

// start making one; status() says when it is there
export function make_later(sid, kind) {
	if (!match(sid ?? '', SID) || !(kind in TYPES))
		return 'This device cannot have a profile.';
	if (!device(settings(), sid, kind))
		return UNSAVED;
	if (making(sid))
		return null;
	folder(RUN);
	folder(`${RUN}/out`);
	unlink(`${RUN}/out/${sid}`);
	writefile(`${RUN}/out/${sid}.busy`, '');
	unlink(`${RUN}/error`);
	return system(`(${PROGRAM} make ${sid} ${kind}; sleep ${KEEP}; ${PROGRAM} expire ${sid}) >/dev/null 2>&1 &`) ?
		'The router could not start making the profile.' : null;
};

// a profile that nobody fetched
export function expire(sid) {
	if (!match(sid ?? '', SID) || making(sid))
		return;
	for (let f in [ `${RUN}/out/${sid}`, `${RUN}/out/.${sid}.p12` ])
		if ((stat(f)?.mtime ?? 0) <= time() - KEEP + 5)
			unlink(f);
};

// the profile, once: it holds the device's key
export function take(sid) {
	const file = `${RUN}/out/${sid}`, r = match(sid ?? '', SID) ? readfile(file) : null;

	if (!r)
		return null;
	unlink(file);
	return json(r);
};
