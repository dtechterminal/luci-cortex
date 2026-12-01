'use strict';
'require view';
'require uci';
'require cortex.data as data';
'require cortex.set as set';

/*
 * Settings > Overview: one collapsible box per area (Networks, WiFi,
 * Internet, VPN) with its table and shortcuts. Read-only.
 * Licensed to the public under the Apache License 2.0.
 */

const BAND = { '2g': '2.4 GHz', '5g': '5 GHz', '6g': '6 GHz' };

return view.extend({
	load() {
		return Promise.all([ set.useStyles(), uci.load([ 'network', 'dhcp', 'firewall', 'wireless', 'system' ]), set.ifaces(), set.leases() ]);
	},

	render([ , , ifaces, leases ]) {
		const live = {};
		const host = uci.get('system', '@system[0]', 'hostname') || _('This router');
		const S = (p) => L.url('admin/settings', p);
		const lname = (n) => n.length <= 4 ? n.toUpperCase() : n;
		const dhcp = (n) => uci.sections('dhcp', 'dhcp').filter((d) => (d.interface || d['.name']) == n)[0];
		const radios = {};
		const lst = leases.dhcp_leases || [];

		ifaces.forEach((i) => live[i.interface] = i);
		uci.sections('wireless', 'wifi-device').forEach((d) => radios[d['.name']] = d);

		const ssids = {};

		uci.sections('wireless', 'wifi-iface').forEach((s) => (ssids[s.ssid || '?'] ??= []).push(s));

		const wg = uci.sections('network', 'interface').filter((s) => s.proto == 'wireguard');

		return E('div', { 'class': 'u-set' }, [
			set.box(_('Networks'), 'network', set.table([
				[ _('Name'), (s) => set.status(live[s['.name']]?.up, lname(s['.name'])) ],
				[ _('Router'), () => host ],
				[ _('Subnet'), (s) => set.subnet(s) ],
				[ _('IPv6 Subnet'), (s) => { const p = (live[s['.name']]?.['ipv6-prefix-assignment'] || [])[0]; return p ? `${p.address}/${p.mask}` : null; } ],
				[ _('DHCP'), (s) => dhcp(s['.name']) && dhcp(s['.name']).ignore != '1' ? _('Server') : _('None') ],
				[ _('IP Leases'), (s) => {
					const d = dhcp(s['.name']), sub = set.subnet(s);

					if (!d || d.ignore == '1' || !sub) return null;

					const m = /^([\d.]+)\/(\d+)$/.exec(sub), b = +m[2], net = set.ip2n(m[1]);

					return `${lst.filter((l) => (set.ip2n(l.ipaddr) & ((0xffffffff << (32 - b)) >>> 0)) >>> 0 == net).length} / ${+d.limit || 150}`;
				} ]
			], set.lans(), () => location.href = S('networks'), _('No local networks.')),
			[ [ _('Create New'), `${S('networks')}#new` ], [ _('Manage'), S('networks') ] ], 'ov-net'),

			set.box(_('WiFi'), 'wifi', set.table([
				[ _('Name'), (l) => l[0].ssid || '?' ],
				[ _('Network'), (l) => L.toArray(l[0].network).join(', ').toUpperCase() ],
				[ _('Radios'), (l) => E('span', { 'class': 'u-chips-ro' }, l.map((s) => set.chip(BAND[radios[s.device]?.band] || s.device, s.disabled == '1' ? 'off' : ''))) ],
				[ _('Status'), (l) => set.status(l.some((s) => s.disabled != '1' && radios[s.device]?.disabled != '1')) ]
			], Object.values(ssids), () => location.href = S('wifi'),
			Object.keys(radios).length ? _('No WiFi networks yet.') : _('This router has no WiFi radios.')),
			[ Object.keys(radios).length && [ _('Create New'), `${S('wifi')}#new` ], [ _('Manage'), S('wifi') ] ], 'ov-wifi'),

			set.box(_('Internet'), 'globe', set.table([
				[ _('Name'), (s) => set.status(live[s['.name']]?.up, s['.name'].toUpperCase()) ],
				[ _('Connection'), (s) => s.proto ],
				[ _('Port'), (s) => String(s.device || '').split('.')[0] ? data.portLabel(String(s.device).split('.')[0]) : null ],
				[ _('IPv4 Address'), (s) => (live[s['.name']]?.['ipv4-address'] || []).map((a) => a.address)[0] ],
				[ _('Uptime'), (s) => live[s['.name']]?.uptime ? data.fmtDuration(live[s['.name']].uptime) : null ]
			], set.wans(), () => location.href = S('internet'), _('No Internet connection is configured; this router uses its LAN gateway.')),
			[ [ _('Create New'), `${S('internet')}#new` ], [ _('Manage'), S('internet') ] ], 'ov-wan'),

			set.box(_('VPN Server'), 'lock', set.table([
				[ _('Name'), (s) => set.status(live[s['.name']]?.up, s['.name']) ],
				[ _('VPN Type'), () => 'WireGuard' ],
				[ _('Subnet'), (s) => L.toArray(s.addresses).join(', ') ],
				[ _('Port'), (s) => s.listen_port ],
				[ _('Peers'), (s) => String(uci.sections('network', `wireguard_${s['.name']}`).length) ]
			], wg, () => location.href = L.url('admin/network/network'), _('No VPN servers.')),
			[ [ _('Create New'), L.url('admin/network/network') ], [ _('Manage'), L.url('admin/status/wireguard') ] ], 'ov-vpn')
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
