/*
 * A home with something in every column and filter of the lists (Clients, Devices,
 * Ports): dashdata.mjs's busy home with several makers and models, two devices of
 * one name, a blocked one, fixed addresses, and a system log about a phone.
 * Made up; the addresses are those for documentation.
 */
import { APPS, busy } from './dashdata.mjs';
import { tsPeer } from './routers.mjs';

export const mac = (i) => `02:00:5E:00:00:${(16 + i).toString(16).toUpperCase().padStart(2, '0')}`;
export const PHONE = mac(3), BLOCKED = mac(17), AWAY = '02:00:5E:00:00:70';
export const TABLET = mac(4);
const MAKERS = [ 'Example Computers', 'Sample Electronics', 'Example Storage', 'Acme Phones', 'Acme Phones', 'Example Computers', 'Sample Electronics', 'Lens and Co.', 'Paperworks', 'Acme Phones', 'Acme Phones', 'Playtime', 'Warmth Ltd.', 'Sample Electronics', 'Other Phones', 'Dustless', 'Lens and Co.', 'Example Computers' ];
const MODEL = { 1: 'Sample TV 55', 3: 'Acme Phone 15', 4: 'Acme Tablet 11', 7: 'Lens Mini', 9: 'Acme Phone 15', 13: 'Sample TV 32' };

export function lists(r) {
	busy(r);

	const a = r.answers, uci = a['uci.get'], list = a['cortex.clientid.list'], assoc = a['iwinfo.assoclist'], exec = a['file.exec'], air = a['cortex.clientid.air'];
	const sec = (type, name, o) => ({ [name]: { '.name': name, '.type': type, '.anonymous': true, ...o } });
	const more = {
		dhcp: { ...sec('host', 'cfg_nas', { mac: mac(2), ip: '192.0.2.12', name: 'nas' }), ...sec('host', 'cfg_printer', { mac: mac(8), ip: '192.0.2.18' }), ...sec('host', 'cfg_away', { mac: AWAY, ip: '192.0.2.70', name: 'holiday-laptop' }) },
		network: sec('interface', 'awg0', { proto: 'amneziawg', addresses: [ '198.51.100.130/32' ] }),
		firewall: sec('rule', 'cfg_block', { name: 'Block Old Laptop', src: '*', src_mac: BLOCKED, dest: '*', proto: 'all', target: 'REJECT' })
	};
	const ids = Object.fromEntries(Object.entries(list.clients).map(([ m, c ], i) => [ m, { ...c, vendor: MAKERS[i] ?? c.vendor, model: MODEL[i] ?? null, os: /phone/.test(c.class) ? 'Example OS 9' : null, ...(i == 9 ? { name: 'Anna\'s Phone' } : {}) } ]));
	/* busybox syslogd's time, in the router's clock */
	const at = (ago) => { const d = new Date(Date.now() - ago * 1000).toString().split(' '); return `${d[0]} ${d[1]} ${String(+d[2]).padStart(2)} ${d[4]} ${d[3]}`; };
	const m = PHONE.toLowerCase(), log = [ [ 7300, `daemon.notice hostapd: phy0-ap0: AP-STA-DISCONNECTED ${m}` ], [ 4010, `daemon.info hostapd: phy0-ap0: STA ${m} IEEE 802.11: associated (aid 3)` ],
		[ 4009, `daemon.notice hostapd: phy0-ap0: AP-STA-CONNECTED ${m} auth_alg=open` ], [ 4007, `daemon.info dnsmasq-dhcp[1]: DHCPREQUEST(br-lan) 192.0.2.13 ${m}` ], [ 4007, `daemon.info dnsmasq-dhcp[1]: DHCPACK(br-lan) 192.0.2.13 ${m} Annas-Phone` ],
		[ 900, `daemon.info dnsmasq-dhcp[1]: DHCPACK(br-lan) 192.0.2.10 ${mac(0).toLowerCase()} desk-pc` ], [ 600, 'daemon.notice netifd: Network device \'lan3\' link is down' ],
		[ 20000, 'daemon.notice netifd: Interface \'wan\' is now down' ], [ 19990, 'daemon.err pppd[2100]: LCP terminated by peer' ], [ 19900, 'daemon.notice netifd: Interface \'wan\' is now up' ], [ 15000, `daemon.notice hostapd: phy1-ap0: AP-STA-POSSIBLE-PSK-MISMATCH ${mac(4).toLowerCase()}` ],
		[ 9000, 'authpriv.warn dropbear[900]: Bad password attempt for \'root\' from 192.0.2.10:50122' ], [ 8990, 'authpriv.notice dropbear[900]: Pubkey auth succeeded for \'root\' with ssh-ed25519 key SHA256:made-up from 192.0.2.10:50124' ],
		[ 8800, 'daemon.info uhttpd[1200]: [info] luci: accepted login on /admin for root from 192.0.2.10' ], ...[ 5000, 4800, 4600 ].map((t) => [ t, 'kern.warn kernel: [  900.5] reject wan in: IN=pppoe-wan OUT= SRC=198.51.100.7 DST=203.0.113.20 LEN=40 PROTO=TCP SPT=4000 DPT=23' ]),
		[ 3000, 'user.notice cortex-update: version 1.2 is ready to install' ] ].sort((a, b) => b[0] - a[0])
		.map(([ t, l ]) => `${at(t)} ${l}\n`).join('');

	/* what each has used of each application; no two alike */
	const traffic = { columns: [ 'mac', 'proto', 'port', 'conns', 'rx_bytes', 'rx_pkts', 'tx_bytes', 'tx_pkts' ], data: Object.keys(ids).flatMap((m, i) => APPS.filter((x, k) => (i * 7 + k * 5) % 4 || k < 2).map(([ p, port, , n ], k) => {
		const b = n * 4e7 * (1 + (i * 13 + k * 7) % 11);

		return [ m, p, port, 20 + i + k, Math.round(b), 1e4, Math.round(b * (.04 + (i + k) % 5 * .05)), 1e4 ];
	})) };

	inUse(a);
	Object.assign(a, {
		'uci.get': (q) => { const v = typeof uci == 'function' ? uci(q) : uci; return more[q.config] && v?.values ? { values: { ...v.values, ...more[q.config] } } : v; },
		'cortex.clientid.list': { ...list, clients: ids, uncounted: 'some', day: { since: Math.floor(Date.now() / 1000) - 86000, clients: Object.fromEntries(Object.entries(list.rates).slice(0, -2).map(([ m, r ], i) => [ m, [ Math.round(r.rx / (4 + i % 3)), Math.round(r.tx / (4 + i % 3)) ] ])) } },
		'cortex.clientid.links': { ports: { ...a['cortex.clientid.links'].ports, lan2: { since: Math.floor(Date.now() / 1000) - 86000, packets: 3e7, errors: 9200, downs: 14, total: 20400, up: Math.floor(Date.now() / 1000) - 5000, cable: 45, link: 48, score: 48 } } },
		'cortex.clientid.air': (q) => air({ ...q, on: [ 'phy0-ap0', 'phy0-ap1', 'phy1-ap0' ].find((d) => assoc({ device: d }).results.some((s) => s.mac == q.mac)) }),
		'iwinfo.assoclist': (q) => ({ results: assoc(q).results.map((s, i) => { const n = s.mac == mac(12) || s.mac == mac(15) ? 1 : 2; const as = (r) => /^phy0/.test(q.device) ? { ...r, he: false, vht: false, ht: true, mhz: 20, mcs: n * 8 - 1 } : { ...r, he: false, nss: n };

			const rx = as(s.rx);
			/* two that send less than they receive: the phone, and one on 5 GHz with an older standard too */
			if (s.mac == PHONE) rx.mcs = 7;
			if (s.mac == TABLET) Object.assign(rx, { vht: false, ht: true, nss: undefined, mcs: 7, mhz: 40 });
			return { ...s, rx, tx: as(s.tx) }; }) }),
		'cortex.chanai.status': { running: true, enabled: true, radios: [ { name: 'radio0', band: '2g', channel: 6, state: 'idle', ext_busy: .31, noise: -91, day: { air: .43, ext: .31 }, samples: [ [ 1, .29, -91, 1, .41 ], [ 2, .33, -91, 1, .45 ] ] }, { name: 'radio1', band: '5g', channel: 36, state: 'idle', ext_busy: .08, noise: -95, samples: [ [ 1, .08, -95, 1, .17 ] ] } ] },
		'file.exec': (q) => { if (/policyhits/.test(q.command)) return { code: 0, stdout: '{ "Kids: No Internet": 1240, "NAS web": 37 }\n' }; const x = typeof exec == 'function' ? exec(q) : exec; if ([ q.command, ...q.params ?? [] ].join(' ').includes('download -g mac,proto,port')) return { code: 0, stdout: JSON.stringify(traffic) }; return /logread/.test([ q.command, ...q.params ?? [] ].join(' ')) ? { code: 0, stdout: (x?.stdout ?? '') + log } : x; }
	});
}

/* the router's own services with something to do: the phone, its provider's
   server, the browser as a phone, a tailnet and an AmneziaWG tunnel */
function inUse(a) {
	const now = Math.floor(Date.now() / 1000), vs = a['cortex.voice.status'], ts = a['cortex.tailscale.status'];
	const acc = vs.accounts[0], call = (id, ago, o) => ({ id, time: now - ago, answered: true, status: 'answered', number: '100', name: '', duration: 95, account: 'a1', device: 'line0', ...o });
	const log = [ [ 120, 'SetParameterValues', 'InternetGatewayDevice.Services.VoiceService.1.VoiceProfile.1.Enable', 'voice', 'Enabled', 'applied' ], [ 130, 'SetParameterValues', 'InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.SSID', 'wifi', 'Example', 'recorded' ],
		[ 9000, 'Download', '1 Firmware Upgrade Image', 'firmware', null, 'faked' ] ].map(([ t, rpc, name, cat, value, action ]) => ({ t: now - t, rpc, name, cat, value, action }));

	Object.assign(a, {
		'cortex.hw.fxs': { ...a['cortex.hw.fxs'], enabled: false, mode: 'voice', dt: { pcm: 'okay', csi: 'okay', dxs: 'okay' }, firmware: [ 'DXS_FW.bin', 'DXS_BBD_IBB12.bin' ], modules: { 'en75xx-pcm': true, 'en75xx-voice': true }, devices: [ 'dxs10' ], reset_gpios: true },
		'cortex.voice.status': { ...vs, phone_port: true,
			service: { ...vs.service, installed: true, firmware_missing: [], line_device: true, state: 'running', detail: null },
			voice: { ...vs.voice, interfaces: [ { name: 'voip', proto: 'dhcp', up: true, ipv4: true, ipv6: false }, { name: 'wan', proto: 'pppoe', up: true, ipv4: true, ipv6: true } ], asterisk: { installed: true, running: true } },
			webphone: { ...vs.webphone, active: true, password_set: true, websocket: true },
			lines: [ { ...vs.lines[0], callerid_name: 'Home', callerid_number: '100' } ],
			accounts: [ { ...acc, display_name: 'Home', user: '100', offer: { auto: true, provider: 'example', provider_label: 'Example', codecs: [ 'alaw' ] } },
				{ ...acc, id: 'a2', display_name: 'Office', user: '200', registrar: 'pbx.example.net', registration: { state: 'unreachable', server: 'pbx.example.net' } } ],
			cwmp: { ...vs.cwmp, mode: 'provision', running: true, acs: { ...vs.cwmp.acs, host: 'acs.example.net', username_set: true, password_set: true, periodic_enable: true, periodic_interval: 3600 }, connreq: { port: 7547, username_set: true, password_set: true }, identity: { source: 'ri' },
				last_inform: { time: now - 900, stage: 'done', result: 'ok', retry_count: 0 }, last_provisioning: { time: now - 120, count: 4 }, rejected: 0, last_rejected: null,
				pushed: { summary: { updated: now - 120, sessions: 12, counts: { voice: { applied: 9 }, wan: { applied: 4, kept: 1 }, wifi: { recorded: 3 }, firmware: { faked: 1 } }, firmware: [ { t: now - 9000, file_type: '1 Firmware Upgrade Image', host: 'files.example.net', size: 30000000 } ] }, log: log.reverse() } } },
		'cortex.voice.call_log': { ok: true, enabled: true, keep: true, available: true, seen: now - 7000, missed: 1, calls: [ call('4', 600, { direction: 'in', answered: false, status: 'missed', name: 'Desk', duration: 0 }), call('3', 5000, { direction: 'out', number: '300' }), call('2', 9000, { direction: 'in', number: '400', device: 'webphone', duration: 754 }), call('1', 90000, { direction: 'out', number: '500', answered: false, status: 'busy', duration: 0 }) ] },
		'cortex.voice.call_log_seen': { ok: true },
		'cortex.voice.webphone_login': { ok: true, username: 'webphone', password: 'made-up', port: 8089, extension: '101', line_extension: '200', ws_path: '/ws' },
		'cortex.tailscale.status': { ...ts, prefs: { ...ts.prefs, advertise_routes: [ '192.0.2.0/24' ], accept_dns: true }, keep: true, keep_state: { saved: true, time: now - 90000 }, backend: { ...ts.backend, peers: [
			tsPeer('annas-phone', 'iOS', 11, { direct: '203.0.113.60:41641' }), tsPeer('cottage', 'linux', 12, { exit_node_option: true }), tsPeer('laptop', 'macOS', 13, { direct: '192.0.2.10:41641' }), tsPeer('old-tablet', 'android', 14, { online: false, rx: 0, tx: 0 }) ] } },
		'cortex.awg.status': { ...a['cortex.awg.status'], tunnels: { awg0: { public_key: 'x', listen_port: 51000, peers: [ { public_key: 'y', endpoint: '203.0.113.70:51820', allowed_ips: [ '0.0.0.0/0' ], latest_handshake: now - 40, rx: 31e7, tx: 24e6 } ] } } }
	});
}
