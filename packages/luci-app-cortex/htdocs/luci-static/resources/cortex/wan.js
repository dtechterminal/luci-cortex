'use strict';
'require baseclass';
'require uci';
'require cortex.set as set';
'require cortex.vlan as vlan';
'require cortex.vlanui as vui';

/*
 * WAN connections (DHCP, static, PPPoE) on a port of this router, in the
 * "wan" firewall zone: the UCI staging shared by Settings › Internet and
 * the setup wizard. Everything here only stages UCI changes; applying is
 * LuCI's Save & Apply. Licensed to the public under the Apache License 2.0.
 */

const WAN_PROTO = /^(dhcp|dhcpv6|pppoe|pppoa|3g|qmi|ncm|mbim|wwan|modemmanager|static)$/;
const dnsServers = (value) => String(value || '').split(/[\s,]+/).filter(Boolean);

return baseclass.extend({
	WAN_PROTO: WAN_PROTO,
	dnsServers: dnsServers,

	wanZone() {
		return uci.sections('firewall', 'zone').filter((z) => z.name == 'wan')[0];
	},

	/* WAN connections: interfaces in the wan zone with a WAN protocol */
	wans() {
		const zn = L.toArray(this.wanZone()?.network);

		return uci.sections('network', 'interface').filter((s) => zn.indexOf(s['.name']) >= 0 && WAN_PROTO.test(s.proto || ''));
	},

	bridge() {
		return uci.sections('network', 'device').filter((d) => d.name == 'br-lan')[0];
	},

	/* a free name for a new connection and its IPv6 companion: wan, wan2, ... */
	freeName() {
		const taken = new Set(uci.sections('network', 'interface').map((x) => x['.name']));
		let name = 'wan';

		for (let suffix = 2; taken.has(name) || taken.has(`${name}6`); suffix++)
			name = `wan${suffix}`;

		return name;
	},

	/*
	 * Stage connection n (null: a new one named v.name).
	 * v: { port, tagged, vlan, proto, address, netmask, gateway, user, pass,
	 *      dnsmode, dns, v6, mtu, name }
	 * ports: the router's built-in Ethernet port names.
	 */
	save(n, v, ports) {
		const name = n || v.name;
		const put = set.put;
		const dev = v.tagged ? `${v.port}.${v.vlan}` : v.port;
		const dnsl = dnsServers(v.dns);
		const z = this.wanZone();
		const join = (x) => { if (z && L.toArray(z.network).indexOf(x) < 0) put('firewall', z['.name'], 'network', L.toArray(z.network).concat([ x ])); };

		if (!n) {
			uci.add('network', 'interface', name);
			join(name);
		}

		put('network', name, 'proto', v.proto);
		put('network', name, 'device', dev);

		const want = {};

		if (v.proto == 'static')
			Object.assign(want, { ipaddr: v.address, netmask: v.netmask, gateway: v.gateway });
		else if (v.proto == 'pppoe') {
			Object.assign(want, { username: v.user, password: v.pass, ipv6: v.v6 ? 'auto' : '0' });
		}

		[ 'ipaddr', 'netmask', 'gateway', 'username', 'password', 'ipv6' ].forEach((k) => put('network', name, k, want[k]));

		put('network', name, 'peerdns', v.proto != 'static' && v.dnsmode == 'manual' ? '0' : null);
		put('network', name, 'dns', v.dnsmode == 'manual' || v.proto == 'static' ? dnsl : null);
		put('network', name, 'mtu', v.mtu);

		/* IPv6 over DHCP/static: a companion "<name>6" DHCPv6 interface */
		const six = `${name}6`;

		if (v.v6 && v.proto != 'pppoe') {
			if (!uci.get('network', six)) {
				uci.add('network', 'interface', six);
				join(six);
			}

			put('network', six, 'proto', 'dhcpv6');
			put('network', six, 'device', dev);
		}
		else if (uci.get('network', six)?.proto == 'dhcpv6') {
			this.remove(six, ports);
		}

		/* the port leaves the LAN bridge */
		const b = this.bridge();

		if (b && L.toArray(b.ports).indexOf(v.port) >= 0) {
			const vm = vlan.model(vui.io);	/* before the port list changes */
			const rest = L.toArray(b.ports).filter((p) => p != v.port);

			put('network', b['.name'], 'ports', rest);

			/* and every bridge VLAN (cortex/vlan.js) */
			if (vm?.filtering)
				vlan.write(vui.io, vm, { ports: rest });
		}
	},

	remove(n, ports) {
		const s = uci.get('network', n);
		const port = String(s?.device || '').split('.')[0];

		uci.remove('network', n);
		uci.sections('firewall', 'zone').forEach((z) => {
			const l = L.toArray(z.network);

			if (l.indexOf(n) >= 0) set.put('firewall', z['.name'], 'network', l.filter((x) => x != n));
		});

		if (uci.get('network', `${n}6`)?.proto == 'dhcpv6' && n.slice(-1) != '6')
			this.remove(`${n}6`, ports);

		/* give the port back to the LAN when nothing else uses it */
		const b = this.bridge();
		const used = uci.sections('network', 'interface').some((x) => String(x.device || '').split('.')[0] == port);

		if (b && port && (ports || []).indexOf(port) >= 0 && !used && L.toArray(b.ports).indexOf(port) < 0) {
			const vm = vlan.model(vui.io);
			const all = L.toArray(b.ports).concat([ port ]);

			set.put('network', b['.name'], 'ports', all);

			/* back as Default untagged + Allow All */
			if (vm?.filtering)
				vlan.write(vui.io, vm, { ports: all });
		}
	}
});
