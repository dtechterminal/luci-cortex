#!/usr/bin/ucode -S
// SPDX-License-Identifier: GPL-2.0-only
//
// cortex-report (installed as rep.BIN) collect [--sip-trace] [--out DIR]
//
// Writes a redacted report of the whole router to DIR/report.txt (default
// rep.OUT_DIR) for a GitHub issue: firmware and boot slots, memory,
// processes, every interface, routes and rules, the firewall, Wi-Fi, the
// SSH (dropbear, host keys, authorized-key types, firewall), the
// hardware NAT, the fibre (ONU, optics, OMCI), the phone (service, Asterisk,
// generated SIP config, optionally a short SIP trace: rep.SIP_TRACE_S), TR-069, the
// Cortex services, the installed packages, all UCI settings (sensitive
// options masked), the system log, the kernel log and the previous boot's
// kernel log (pstore). cortex.report (lib) redacts it all; see there.
//
// Progress: DIR/state.json { state: collecting|done|error, phase, time,
// size, counts }. Only read-only commands run; the SIP trace asks Asterisk
// to send REGISTER again, nothing else changes.
'use strict';

import * as fs from 'fs';
import { access } from 'fs';
import { cursor } from 'uci';
import * as ubusmod from 'ubus';
import * as rep from 'cortex.report';
import { news } from 'cortex.news';

const MAX = 900 * 1024;
/* firmware that keeps the log on the flash */
const KEPT_LOGS = '/usr/sbin/g2425g-logs';

let out_dir = rep.OUT_DIR;
let sip_trace = false;
let cmd = ARGV[0];

for (let i = 1; i < length(ARGV); i++) {
	if (ARGV[i] == '--sip-trace') sip_trace = true;
	else if (ARGV[i] == '--out' && i + 1 < length(ARGV)) out_dir = ARGV[++i];
}

if (cmd != 'collect') {
	warn('usage: cortex-report collect [--sip-trace] [--out DIR]\n');
	exit(1);
}

fs.mkdir(out_dir, 0700);

function state(st, extra) {
	let s = { state: st, time: time(), ...(extra ?? {}) };

	fs.writefile(`${out_dir}/${rep.STATE_FILE}.tmp`, sprintf('%J\n', s));
	fs.rename(`${out_dir}/${rep.STATE_FILE}.tmp`, `${out_dir}/${rep.STATE_FILE}`);
	news('report');
}

let conn = ubusmod.connect();
let parts = [];
let sum = [];

function phase(p) { state('collecting', { phase: p }); }

function section(title, body) {
	push(parts, `\n===== ${title} =====\n${trim(body ?? '') == '' ? '(empty)' : rtrim(body)}\n`);
}

/* a shell command, at most 20 s, stdout and stderr */
function run(c) {
	let p = fs.popen(`timeout 20 sh -c '${replace(c, "'", "'\\''")}' 2>&1`, 'r');

	if (!p) return '(could not run)';

	let t = p.read('all') ?? '';

	p.close();
	return t;
}

function call(obj, method, args) {
	let r = conn?.call(obj, method, args ?? {});

	return (r == null) ? `(no answer: ${conn?.error() ?? 'no ubus'})` : sprintf('%.J', r);
}

function file(path) {
	let t = fs.readfile(path);

	return t ?? '(missing)';
}

function files(glob_dir, pattern) {
	let o = '';

	for (let n in sort(fs.lsdir(glob_dir) ?? [])) {
		if (pattern && !match(n, pattern)) continue;

		let p = `${glob_dir}/${n}`;

		if (fs.stat(p)?.type != 'file') continue;
		o += `--- ${p}\n${rtrim(fs.readfile(p) ?? '')}\n`;
	}
	return o;
}

state('collecting', { phase: 'start' });

function main() {

	/* ---- secrets first: every value that must not leave the router ---- */
	let c = cursor();
	let configs = filter(sort(fs.lsdir('/etc/config') ?? []), (n) => match(n, /^[A-Za-z0-9_.-]+$/));
	let secrets = rep.uci_secrets(c, configs);

	let ser = conn?.call('cortex.hw', 'gpon_serial', {});
	if (ser?.serial) push(secrets, [ ser.serial, 'gpon-serial' ]);

	for (let l in split(fs.readfile('/tmp/dhcp.leases') ?? '', '\n')) {
		let f = split(trim(l), /[ \t]+/);

		if (length(f) >= 4 && f[3] != '*') push(secrets, [ f[3], 'name' ]);
	}

	let cl = conn?.call('cortex.clientid', 'list', {});
	/* clients: { MAC: { name, fqdn, alias, dev_name, note, ... } } */
	for (let mac, d in (type(cl?.clients) == 'object' ? cl.clients : {}))
		for (let k in [ 'name', 'fqdn', 'alias', 'dev_name', 'note' ])
			if (type(d?.[k]) == 'string') {
				push(secrets, [ d[k], 'name' ]);
				/* "host.lan": the bare host name too */
				if (k == 'fqdn' && index(d[k], '.') > 0) push(secrets, [ split(d[k], '.')[0], 'name' ]);
			}

	/* null without the package or before it is installed */
	let pass = conn?.call('cortex.passthrough', 'status', {});
	push(secrets, ...rep.passthrough_secrets(pass));

	let red = rep.redactor(secrets);

	/* other packages' facts: from their modules when installed */
	let upd = rep.module_facts('update');
	let FW = rep.fw_paths(rep.module_facts('voice'), rep.module_facts('cwmp'));
	let bj;

	try { bj = json(fs.readfile('/etc/board.json') ?? 'null'); } catch (e) { bj = null; }

	/* ---- the report ---- */
	let rel = file(upd?.release_file ?? '/etc/g2425g-release');
	let board = conn?.call('system', 'board', {});

	phase('system');
	section('report', `made ${trim(run('date -u'))} by ${rep.BIN}${sip_trace ? ' (with a SIP trace)' : ''}\n` +
		`${trim(rel)}\nmodel ${board?.model ?? '?'}, kernel ${board?.kernel ?? '?'}, ${board?.release?.description ?? ''} ${board?.release?.revision ?? ''}`);
	push(sum, `Firmware: ${rep.firmware_line(upd, rel)}`);
	push(sum, `Model: ${board?.model ?? '?'}, kernel ${board?.kernel ?? '?'}`);
	let up = trim(run('uptime'));
	push(sum, `Uptime: ${up}`);
	section('uptime and load', up + '\n' + run('cat /proc/loadavg'));
	section('memory', run('free; cat /proc/meminfo | head -n 20'));
	section('storage', run('df -k; cat /proc/mtd; ubinfo -a 2>/dev/null | grep -E "Volume ID|Name:|Size:|State:"'));
	section('boot slots', call('g2425g.slot', 'status'));
	section('setup', call('cortex.setup', 'status'));
	section('firmware updates', call('cortex.update', 'status'));
	section('processes', run('ps w'));
	/* enabled = a start link in /etc/rc.d (init scripts are never run) */
	section('services (enabled at boot)', run('ls /etc/rc.d'));
	section('services (procd)', call('service', 'list'));

	phase('network');
	let ifd = conn?.call('network.interface', 'dump', {});
	section('interfaces (netifd)', ifd ? sprintf('%.J', ifd) : '(no answer)');
	push(sum, 'Interfaces: ' + join(', ', map(ifd?.interface ?? [], (i) =>
		`${i.interface} ${i.up ? 'up' : 'down'} (${i.proto}${length(i.errors) ? ', error ' + join('/', map(i.errors, (e) => e.code)) : ''})`)));
	/* how each connection's IPv6 is set up: on the interface itself (static
	 * ip6addr, as LuCI writes it), a "<name>6" companion, or PPPoE's own */
	push(sum, 'IPv6 setup: ' + join(', ', filter(map(c.get_all('network') ? keys(c.get_all('network')) : [], (n) => {
		let s = c.get_all('network', n);

		if (s?.['.type'] != 'interface' || n == 'loopback' || match(s.proto ?? '', /^(dhcpv6)$/) || (match(s.device ?? '', /^@/) && s.proto != 'pppoe'))
			return null;
		let comp = c.get_all('network', `${n}6`);
		let how = length(s.ip6addr) ? 'static on the interface' : comp?.['.type'] == 'interface' ? `companion ${n}6 (${comp.proto ?? '?'})` :
			s.proto == 'pppoept' ? 'passed to the router behind' : s.proto == 'pppoe' ? (s.ipv6 == '0' ? 'off' : `ppp ipv6=${s.ipv6 ?? 'auto'}`) : s.proto == 'static' && length(s.ip6prefix) ? 'routed prefix only' : 'none';
		return `${n} ${s.proto ?? '?'}: ${how}`;
	}), length)));
	if (pass) {
		section('passthrough', sprintf('%.J', pass));
		if (pass.configured)
			push(sum, `Passthrough: on${pass.trial_left != null ? ' (trial)' : ''}, session ${pass.session ?? '?'}, router behind has ` +
				`${pass.lease ? 'the address' : 'no address'}${pass.ipv6 ? `, ${pass.prefix_client?.prefix ? 'the prefix' : 'no prefix'}` : ''}`);
	}
	section('devices (netifd)', call('network.device', 'status'));
	section('addresses', run('ip -4 addr; ip -6 addr'));
	section('links', run('ip -s link'));
	section('routes', run('ip -4 route show table all; echo; ip -6 route show table all'));
	section('rules', run('ip -4 rule; ip -6 rule'));
	section('neighbours', run('ip neigh'));
	section('bridges', run('brctl show'));
	section('ports', run(`for p in ${join(' ', rep.report_ports(bj, fs.lsdir('/sys/class/net/br-lan/brif'), FW.pon))}; do [ -e /sys/class/net/$p ] || continue; echo "--- $p"; ethtool $p 2>&1 | grep -E "Speed|Duplex|Link detected|Auto-negotiation"; done`));
	section('conntrack', run('cat /proc/sys/net/netfilter/nf_conntrack_count /proc/sys/net/netfilter/nf_conntrack_max'));
	section('firewall (nftables)', run('nft list ruleset'));
	phase('ssh');
	/* SSH: is dropbear running and listening, which host keys (their age
	 * shows a re-generated key: "host identification has changed"), how
	 * many authorized keys of which type (never the keys or their comments),
	 * is a root password set (never the hash), the firewall's port-22 rules
	 * and dropbear's recent log lines */
	let ssh = run(`echo "dropbear pids: $(pidof dropbear || echo none)"
for p in $(uci -q show dropbear | sed -n "s/^dropbear\\.[^.]*\\.Port='\\{0,1\\}\\([0-9]*\\).*/\\1/p" | sort -u) 22; do echo "$p"; done | sort -u | while read p; do
	echo "listening on port $p:"; netstat -ltn 2>/dev/null | awk -v p=":$p" '$4 ~ p"$" { print "  " $1 " " $4 }'
done
for f in /etc/dropbear/dropbear_*_host_key; do [ -f "$f" ] && echo "host key \${f##*/} made $(date -r "$f" "+%F %T")"; done
if [ -s /etc/dropbear/authorized_keys ]; then echo "authorized keys:"; awk '/^[^#]/ { print "  " $1 }' /etc/dropbear/authorized_keys | sort | uniq -c; else echo "authorized keys: none"; fi
awk -F: '$1 == "root" { print "root_login: has_password=" ($2 == "" ? "no" : ($2 ~ /^[!*]/ ? "locked" : "yes")) }' /etc/shadow
ls /lib/preinit 2>/dev/null | grep -i -E "ssh|dropbear" | sed "s/^/preinit: /"
echo "firewall rules for SSH:"; nft list ruleset 2>/dev/null | grep -n -E "dport (22|ssh)|dport \\{[^}]*(22|ssh)" | sed "s/^/  /"
echo "dropbear log (newest 60 lines):"; logread -e dropbear 2>/dev/null | tail -n 60`);
	section('SSH', ssh);
	let sl = (re) => { let m = match(ssh, re); return m ? m[1] : null; };
	push(sum, `SSH: ${match(ssh, /dropbear pids: none/) ? 'dropbear NOT running' : 'dropbear running'}, ` +
		`${match(ssh, /listening on port [0-9]+:\n  tcp/) ? 'listening' : 'NOT listening'}, root has_password=${sl(/root_login: has_password=([a-z]+)/) ?? '?'}, ` +
		`${match(ssh, /authorized keys: none/) ? 'no authorized keys' : 'authorized keys present'}`);
	section('DNS', run('cat /tmp/resolv.conf.d/resolv.conf.auto 2>/dev/null; cat /etc/resolv.conf'));

	phase('wifi');
	section('wireless (netifd)', call('network.wireless', 'status'));
	section('iwinfo', run('iwinfo; for i in $(iwinfo | sed -n "s/^\\([^ ]*\\) .*ESSID.*/\\1/p"); do echo "--- $i stations: $(iwinfo $i assoclist 2>/dev/null | grep -c dBm)"; done'));
	/* how strong: what each radio may send, what it does, what was chosen, and
	 * where this unit's calibration came from (only the source, no values) */
	section('WiFi power', call('cortex.wifi', 'status') + '\n' +
		run('uci -q show wireless | grep -E "\\.(band|channel|htmode|country|txpower|txpower_choice)="; iw reg get | grep country; iw dev | grep -E "Interface|channel|txpower"; logread | grep -E "wifi-(cal|power)" | tail -n 5; [ -r /lib/g2425g/wifi-cal.sh ] && . /lib/g2425g/wifi-cal.sh && command -v wifical_source >/dev/null && for b in 2g 5g; do echo "calibration $b: $(wifical_source $b)"; done'));
	section('channel AI', call('cortex.chanai', 'status'));

	phase('offload');
	section('hardware NAT (econet-eth parameters)', run('cd /sys/module/econet_eth/parameters 2>/dev/null && for f in *; do printf "%s=%s\\n" "$f" "$(cat $f 2>/dev/null)"; done'));
	section('hardware NAT (state)', call('cortex.hw', 'offload') + '\n' +
		run('for f in /etc/econet-ppe /etc/econet-eth.opts /tmp/g2425g-eth.loaded; do [ -e $f ] && { echo "--- $f"; cat $f; }; done'));

	phase('fibre');
	section('fibre (cortex.gpon)', call('cortex.gpon', 'status'));
	section('fibre (cortex.hw)', call('cortex.hw', 'gpon'));
	let onu = run('g2425g-gpon-onu status');
	section('fibre (ONU and optics)', onu);
	let ost = match(onu, /(^|\n)state=([^\n]*)/), rx = match(onu, /(^|\n)rx_power_nw=([^\n]*)/);
	push(sum, `Fibre: ${ost ? ost[2] : 'no ONU status'}${rx ? `, rx ${rx[2]} nW` : ''}`);
	section('fibre (service)', files('/var/run/g2425g-fibre', /^(phase|last)$/));
	section('fibre (OMCI)', files('/var/run/g2425g-omci', /\.json$|^wan$/));
	section('fibre (channel and VLAN setup from the OLT)', rep.omci_setup(run('logread -e omcid')) ||
		'(none in the log: the fibre service writes these messages only with its debug setting on)');

	phase('phone');
	section('phone (cortex.voice)', call('cortex.voice', 'status'));
	/* info prints g2425g-fxs's state file too (state: lines) */
	section('phone (FXS)', run('/etc/init.d/g2425g-fxs info'));
	section('phone (service state)', files(FW.voice_state, /\.json$/));

	let ast = (run('pidof asterisk') != '');

	if (ast) {
		section('asterisk', run("for c in 'core show version' 'core show uptime' 'pjsip show transports' 'pjsip show registrations' " +
			"'pjsip show endpoints' 'pjsip show contacts' 'pjsip show aors' 'core show channels' 'module show like en75' " +
			/* which codecs this Asterisk has (an old add-on lacks EVS/AMR-WB) and
			 * whether the web phone's /ws is served (a 404 there is a module) */
			"'module show like codec_' 'module show like format_attr' 'module show like websocket' 'module show like srtp' " +
			"'http show status' 'pjsip show settings'; do " +
			"echo \"--- $c\"; asterisk -rx \"$c\"; done"));
		/* the generated config: passwords never leave (and the redactor knows them) */
		let gen = '';
		for (let n in [ 'pjsip.conf', 'rtp.conf', 'extensions.conf', 'en75xx.conf', 'modules.conf', 'http.conf', 'logger.conf', 'cli.conf' ]) {
			let t = fs.readfile(`${FW.etc_dir}/${n}`);

			if (t == null) continue;
			t = join('\n', map(split(t, '\n'), (l) => match(l, /^[ \t]*(password|md5_cred|secret)[ \t]*=/) ? replace(l, /=.*$/, '=<redacted>') : l));
			gen += `--- ${n}\n${t}\n`;
		}
		section('phone (generated Asterisk config)', gen);
	}
	else
		section('asterisk', 'not running');

	push(sum, ast ? `Phone: Asterisk running; ${join('; ', filter(map(split(run("asterisk -rx 'pjsip show registrations'"), '\n'),
		(l) => match(l, /(Registered|Unregistered|Rejected|Failed|Stopped)/) && !match(l, /Objects found|^ *<|^ *=/) ? trim(replace(l, /  +/g, ' ')) : null), length)) || 'no registrations'}` :
		(access(FW.asterisk) ? 'Phone: Asterisk installed, not running' : 'Phone: no Asterisk (voice add-on not installed)'));
	{
		let vs = conn?.call('cortex.voice', 'status', {});
		let wp = vs?.webphone;

		if (wp)
			push(sum, `Web phone: ${wp.enabled ? 'enabled' : 'off'}, ${wp.active ? 'active' : 'not active'}, port ${wp.port}, SRTP ${wp.srtp ? 'yes' : 'no'}` +
				`, websocket ${wp.websocket === true ? 'served' : wp.websocket === false ? 'NOT served (/ws is a 404)' : 'n/a'}` +
				`, SIP interface ${vs?.voice?.wan_interface ?? 'wan'}`);
		if (vs?.codecs)
			push(sum, `Codecs installed: ${join(' ', sort(filter(keys(vs.codecs), (k) => vs.codecs[k])))}` +
				`; accounts offer: ${join('; ', map(vs.accounts ?? [], (a) => `${a.id ?? a.name ?? '?'} ${join(',', a.codec ?? [])}`))}`);
	}

	if (ast && sip_trace) {
		phase('sip-trace');

		let t = '/var/log/asterisk/cortex-siptrace';

		fs.unlink(t);
		run("asterisk -rx 'logger add channel cortex-siptrace verbose,notice,warning,error'; asterisk -rx 'core set verbose 3'; " +
			"asterisk -rx 'pjsip set logger on'; asterisk -rx 'pjsip send register *all'");
		sleep(rep.SIP_TRACE_S * 1000);
		run("asterisk -rx 'pjsip set logger off'; asterisk -rx 'logger remove channel cortex-siptrace'; asterisk -rx 'core set verbose 0'");
		/* 'logger off' also ended the phone service's call trace: start it again */
		run('[ -x /usr/libexec/g2425g-voice/calllog ] && /usr/libexec/g2425g-voice/calllog trace');
		section(`phone (SIP trace, ${rep.SIP_TRACE_S} s after re-registering)`, fs.readfile(t) ?? '(no trace)');
		fs.unlink(t);
		section('asterisk registrations after the trace', run("asterisk -rx 'pjsip show registrations'"));
	}

	section('asterisk log', run('tail -n 300 /var/log/asterisk/messages.log 2>/dev/null; tail -n 300 /var/log/asterisk/messages 2>/dev/null'));
	/* the call trace (g2425g-voice main.call_trace): the SIP of recent calls,
	 * SDP included. Newest 96 KB, and first the lines that say which codec
	 * each side offered and which one the call got, and how each request
	 * was answered. */
	section('phone (call codecs and answers)', run(`cat ${FW.call_trace}.1 ${FW.call_trace} 2>/dev/null | ` +
		"grep -E '<--- (Received|Transmitting) SIP|^(INVITE|ACK|BYE|CANCEL|UPDATE|PRACK) sip|^SIP/2.0 [0-9]{3}|^m=audio|^a=rtpmap|^a=fmtp|^Reason:' | tail -n 400"));
	section('phone (call trace)', run(`cat ${FW.call_trace}.1 ${FW.call_trace} 2>/dev/null | tail -c 98304`) ||
		'(empty: no call since the phone service started, or g2425g-voice.main.call_trace=0)');

	phase('tr069');
	section('TR-069', run('/etc/init.d/g2425g-cwmp show') + files(FW.cwmp_state, /\.json$/));

	phase('cortex');
	section('latency', call('cortex.latency', 'status'));
	section('speed test', call('cortex.speedtest', 'status'));
	section('packages', run('apk info -v 2>/dev/null | sort'));

	phase('settings');
	section('settings (UCI, sensitive values masked)', rep.uci_dump(c, configs));

	phase('logs');
	section('kernel log (this boot)', run('dmesg'));
	section('kernel log (previous boot, pstore)', files('/sys/fs/pstore', null));
	if (fs.access(KEPT_LOGS, 'x')) {
		section('saved logs on the flash', run(`${KEPT_LOGS} list`));
		section('newest saved crash record (end)', run(`f=$(${KEPT_LOGS} list | awk '$1 == "crash" { n = $2 } END { print n }'); [ -n "$f" ] && ${KEPT_LOGS} show "$f" | tail -n 150`));
		section('system log before the last start', run(`${KEPT_LOGS} before`));
	}
	section('system log', run('logread'));

	conn?.disconnect();

	/* ---- redact, cap, write ---- */
	phase('redacting');

	let text = red.text(join('', parts));

	if (length(text) > MAX) {
		/* keep the start (status) and the newest end of the system log */
		text = substr(text, 0, MAX - 200 * 1024) + '\n\n[... cut: the report was too long ...]\n\n' + substr(text, -(200 * 1024 - 100));
	}

	let hdr = 'G-2425G OpenWrt issue report. Made by the router and redacted before you saw it:\n' +
		'addresses, MAC addresses, phone numbers, user names, passwords, Wi-Fi names, serials\n' +
		'and device names are replaced by tokens like <v4-1>. Read it before you share it.\n' +
		`Hidden: ${join(', ', map(sort(keys(red.counts)), (k) => `${k} ${red.counts[k]}`)) || 'nothing'}\n`;

	let summary = red.text(join('\n', sum)) + '\n' +
		`Hidden in the report: ${join(', ', map(sort(keys(red.counts)), (k) => `${k} ${red.counts[k]}`)) || 'nothing'}\n`;

	fs.writefile(`${out_dir}/${rep.SUMMARY_FILE}`, summary);
	fs.writefile(`${out_dir}/${rep.REPORT_FILE}.tmp`, hdr + '\n===== summary =====\n' + summary + text);
	fs.chmod(`${out_dir}/${rep.REPORT_FILE}.tmp`, 0600);
	fs.rename(`${out_dir}/${rep.REPORT_FILE}.tmp`, `${out_dir}/${rep.REPORT_FILE}`);

	state('done', { size: length(hdr + summary + text), counts: red.counts, sip_trace });
}

try {
	main();
}
catch (e) {
	conn?.disconnect();
	state('error', { detail: substr(`${e.message ?? e}`, 0, 200) });
	exit(1);
}
