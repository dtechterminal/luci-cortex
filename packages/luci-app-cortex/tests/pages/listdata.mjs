/*
 * A home with something in every column and filter of the lists (Clients, Devices,
 * Ports): dashdata.mjs's busy home with several makers and models, two devices of
 * one name, a blocked one, fixed addresses, and a system log about a phone.
 * Made up; the addresses are those for documentation.
 */
import { APPS, busy } from './dashdata.mjs';

export const mac = (i) => `02:00:5E:00:00:${(16 + i).toString(16).toUpperCase().padStart(2, '0')}`;
export const PHONE = mac(3), BLOCKED = mac(17), AWAY = '02:00:5E:00:00:70';
const MAKERS = [ 'Example Computers', 'Sample Electronics', 'Example Storage', 'Acme Phones', 'Acme Phones', 'Example Computers', 'Sample Electronics', 'Lens and Co.', 'Paperworks', 'Acme Phones', 'Acme Phones', 'Playtime', 'Warmth Ltd.', 'Sample Electronics', 'Other Phones', 'Dustless', 'Lens and Co.', 'Example Computers' ];
const MODEL = { 1: 'Sample TV 55', 3: 'Acme Phone 15', 4: 'Acme Tablet 11', 7: 'Lens Mini', 9: 'Acme Phone 15', 13: 'Sample TV 32' };

export function lists(r) {
	busy(r);

	const a = r.answers, uci = a['uci.get'], list = a['cortex.clientid.list'], assoc = a['iwinfo.assoclist'], exec = a['file.exec'];
	const sec = (type, name, o) => ({ [name]: { '.name': name, '.type': type, '.anonymous': true, ...o } });
	const more = {
		dhcp: { ...sec('host', 'cfg_nas', { mac: mac(2), ip: '192.0.2.12', name: 'nas' }), ...sec('host', 'cfg_printer', { mac: mac(8), ip: '192.0.2.18' }), ...sec('host', 'cfg_away', { mac: AWAY, ip: '192.0.2.70', name: 'holiday-laptop' }) },
		firewall: sec('rule', 'cfg_block', { name: 'Block Old Laptop', src: '*', src_mac: BLOCKED, dest: '*', proto: 'all', target: 'REJECT' })
	};
	const ids = Object.fromEntries(Object.entries(list.clients).map(([ m, c ], i) => [ m, { ...c, vendor: MAKERS[i] ?? c.vendor, model: MODEL[i] ?? null, os: /phone/.test(c.class) ? 'Example OS 9' : null, ...(i == 9 ? { name: 'Anna\'s Phone' } : {}) } ]));
	/* busybox syslogd's time, in the router's clock */
	const at = (ago) => { const d = new Date(Date.now() - ago * 1000).toString().split(' '); return `${d[0]} ${d[1]} ${String(+d[2]).padStart(2)} ${d[4]} ${d[3]}`; };
	const m = PHONE.toLowerCase(), log = [ [ 7300, `daemon.notice hostapd: phy0-ap0: AP-STA-DISCONNECTED ${m}` ], [ 4010, `daemon.info hostapd: phy0-ap0: STA ${m} IEEE 802.11: associated (aid 3)` ],
		[ 4009, `daemon.notice hostapd: phy0-ap0: AP-STA-CONNECTED ${m} auth_alg=open` ], [ 4007, `daemon.info dnsmasq-dhcp[1]: DHCPREQUEST(br-lan) 192.0.2.13 ${m}` ], [ 4007, `daemon.info dnsmasq-dhcp[1]: DHCPACK(br-lan) 192.0.2.13 ${m} Annas-Phone` ],
		[ 900, `daemon.info dnsmasq-dhcp[1]: DHCPACK(br-lan) 192.0.2.10 ${mac(0).toLowerCase()} desk-pc` ], [ 600, 'daemon.notice netifd: Network device \'lan3\' link is down' ] ]
		.map(([ t, l ]) => `${at(t)} ${l}\n`).join('');

	/* what each has used of each application; no two alike */
	const traffic = { columns: [ 'mac', 'proto', 'port', 'conns', 'rx_bytes', 'rx_pkts', 'tx_bytes', 'tx_pkts' ], data: Object.keys(ids).flatMap((m, i) => APPS.filter((x, k) => (i * 7 + k * 5) % 4 || k < 2).map(([ p, port, , n ], k) => {
		const b = n * 4e7 * (1 + (i * 13 + k * 7) % 11);

		return [ m, p, port, 20 + i + k, Math.round(b), 1e4, Math.round(b * (.04 + (i + k) % 5 * .05)), 1e4 ];
	})) };

	Object.assign(a, {
		'uci.get': (q) => { const v = typeof uci == 'function' ? uci(q) : uci; return more[q.config] && v?.values ? { values: { ...v.values, ...more[q.config] } } : v; },
		'cortex.clientid.list': { ...list, clients: ids },
		'iwinfo.assoclist': (q) => ({ results: assoc(q).results.map((s, i) => { const n = s.mac == mac(12) || s.mac == mac(15) ? 1 : 2; return { ...s, rx: { ...s.rx, nss: n }, tx: { ...s.tx, nss: n } }; }) }),
		'cortex.chanai.status': { running: true, enabled: true, radios: [ { name: 'radio0', band: '2g', channel: 6, state: 'idle', ext_busy: .31, noise: -91 }, { name: 'radio1', band: '5g', channel: 36, state: 'idle', ext_busy: .08, noise: -95 } ] },
		'file.exec': (q) => { const x = typeof exec == 'function' ? exec(q) : exec; if ([ q.command, ...q.params ?? [] ].join(' ').includes('download -g mac,proto,port')) return { code: 0, stdout: JSON.stringify(traffic) }; return /logread/.test([ q.command, ...q.params ?? [] ].join(' ')) ? { code: 0, stdout: (x?.stdout ?? '') + log } : x; }
	});
}
