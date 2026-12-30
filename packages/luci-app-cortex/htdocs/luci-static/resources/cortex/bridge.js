'use strict';
'require baseclass';
'require uci';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.wan as wan';

/*
 * Bridge mode (Settings › Internet): this router stays the fibre ONT
 * (registration, OMCI, the phone) and joins one LAN port at layer 2 to the
 * fibre's Internet VLAN, so a router behind that port dials PPPoE itself.
 * Shared port (o.tagged, the default with a VLAN on the fibre): only that
 * VLAN of the port is bridged. The port stays in the LAN, so this router is
 * still reached through it, and the router behind dials with the VLAN tag.
 * Whole port: it leaves the LAN, for a router that can only dial untagged.
 * What counts as bridge mode is data.js bridgeOf() / bridgedWan() (the
 * firmware's rule in g2425g.voice, whose TR-069 and OMCI provisioning
 * then leave the WAN alone).
 *
 * stage(o) turns the fibre WAN n (on pon0.<vid> or pon0) into bridge mode:
 *   network <DEV>    a new bridge device (type bridge) with ports
 *                    [ o.lan, the fibre VLAN pon0.<o.vid> or pon0 ],
 *                    "ipv6 0": the router has no address on it at all.
 *                    Shared port: <o.lan>.<o.vid> instead of o.lan
 *   network device   shared port: the 802.1q device <o.lan>.<o.vid>
 *   network n        proto data.BRIDGE_PROTO, device <DEV>. The PPPoE
 *                    login and every other option stay (netifd ignores
 *                    them with proto none), so undo restores two options
 *                    and no login is ever copied anywhere
 *   network LAN      whole port: o.lan leaves the LAN bridge (and its bridge
 *                    VLANs); shared port: unchanged
 *   network others   interfaces on "@n" or on n's old device (wan6, extra
 *                    addresses) get disabled 1; with o.voip false the VoIP
 *                    interface too
 *   cortex-multiwan  n leaves WAN Mode
 *   firewall         unchanged: n stays in the wan zone, so its device
 *                    (the bridge) is the wan zone's in fw4
 * Everything it replaces goes to the bridge section's SAVED list:
 *   "o:<conf>/<sid>/<opt>=<JSON value>" (no "=": the option was unset),
 *   "s:<conf>/<sid>/<type>" (a section it removed), "p:<port>" (the port
 *   that left the LAN bridge), "l:<JSON ports>" (the LAN bridge's ports
 *   before), "v:<JSON profile>" (the port's VLAN profile, VLAN filtering),
 *   "d:<name>" (the 802.1q device it made for a shared port).
 * unstage() puts each back. A bridge made elsewhere (no SAVED list) goes
 * back to PPPoE on the fibre VLAN when the WAN has a login, else DHCP; a
 * whole port returns to the LAN, a shared one loses its 802.1q device.
 * Everything here only stages UCI changes; applying is LuCI's.
 * Licensed to the public under the Apache License 2.0.
 */

/* the bridge device it creates (a free name if this one is taken) */
const DEV = 'br-wan';
const SAVED = set.SAVED_OPT;
/* the router's VoIP interface (g2425g.cwmp plan_isp names it so) */
const VOIP = 'voip';

const sections = () => uci.sections('network');

function parse(list) {
	const out = { opts: [], made: [], devs: [], port: null, order: null, profile: null };

	L.toArray(list).forEach((e) => {
		const m = /^([a-z]):(.*)$/.exec(String(e));
		const js = (x) => { try { return JSON.parse(x); } catch (err) { return null; } };

		if (!m) return;
		if (m[1] == 'o') {
			const o = /^([^/]+)\/([^/]+)\/([^/=]+)(=([^]*))?$/.exec(m[2]);

			if (o) out.opts.push({ conf: o[1], sid: o[2], opt: o[3], val: o[4] ? js(o[5]) : null });
		}
		else if (m[1] == 's') {
			const o = /^([^/]+)\/([^/]+)\/([^/]+)$/.exec(m[2]);

			if (o) out.made.push({ conf: o[1], sid: o[2], type: o[3] });
		}
		else if (m[1] == 'd') out.devs.push(m[2]);
		else if (m[1] == 'p') out.port = m[2];
		else if (m[1] == 'l') out.order = js(m[2]);
		else if (m[1] == 'v') out.profile = js(m[2]);
	});

	return out;
}

return baseclass.extend({
	DEV, SAVED, VOIP, parse,

	/* bridge mode as it is: data.bridgedWan() over the network config, with
	   s (the interface) and ours (it has the SAVED list); or null */
	find() {
		const b = data.bridgedWan(sections());

		return b ? Object.assign(b, { s: uci.get('network', b.iface), ours: b.sid != null && uci.get('network', b.sid, SAVED) != null }) : null;
	},

	/* the WAN that can become a bridge: the one on the fibre port ("wan"
	   first) -> { s, n, dev, port, vid } or null */
	candidate() {
		const l = wan.wans().filter((w) => data.isPon(wan.baseDev(w.device)));
		const s = l.find((w) => w['.name'] == 'wan') || l[0];

		if (!s)
			return null;

		const dev = wan.baseDev(s.device);
		const [ port, vid ] = dev.split('.');

		return { s, n: s['.name'], dev, port, vid: vid || null };
	},

	/* the LAN bridge's ports a bridge may take (LAN 1-4 on this router) */
	lanPorts() {
		return L.toArray(wan.bridge()?.ports).filter((p) => !data.isPon(p));
	},

	/* the interfaces that must go quiet with n: on "@n" or on its device */
	riders(n, dev) {
		return sections().filter((x) => x['.type'] == 'interface' && x['.name'] != n && x.disabled != '1' &&
			(x.device == `@${n}` || (x.device && wan.baseDev(x.device) == dev)));
	},

	/*
	 * Can WAN candidate c become a bridge on LAN port lan (vid: only that
	 * VLAN of the port, a shared port)? -> null, or why:
	 *   'nofibre'  no Internet connection on the fibre port
	 *   'noport'   lan is not in the LAN bridge
	 *   'shared'   another session uses the fibre VLAN (its own MAC on a
	 *              macvlan, which cannot sit on a bridge port)
	 *   'lanvlan'  the LAN has a VLAN with this ID: the port cannot carry both
	 *   'used'     something else uses that VLAN of the port
	 */
	check(c, lan, vid) {
		const why = this.checkPort(lan, vid);

		if (!c) return 'nofibre';
		if (why == 'noport') return why;
		if (wan.wans().some((w) => w['.name'] != c.n && wan.mvSec(w.device) && wan.baseDev(w.device) == c.dev)) return 'shared';
		return why;
	},

	/* 'noport', 'lanvlan' or 'used' of check(), or null: the LAN port alone
	   (passthrough shares a port the same way, cortex/passthroughui.js) */
	checkPort(lan, vid) {
		if (this.lanPorts().indexOf(lan) < 0) return 'noport';
		if (vid && wan.lanVlan(vid)) return 'lanvlan';
		if (vid && wan.devUsed(`${lan}.${+vid}`)) return 'used';
		return null;
	},

	/* is lan the only LAN port with a link? ports: data.load()'s ports. Then
	   bridging the whole port leaves no wired way to this router */
	lastPort(lan, ports) {
		const l = this.lanPorts();

		return !(ports || []).some((p) => p.up && p.device != lan && l.indexOf(p.device) >= 0);
	},

	/* a free name for the bridge device */
	devName() {
		const taken = new Set(sections().filter((x) => x['.type'] == 'device').map((x) => x.name));
		let name = DEV;

		for (let i = 2; taken.has(name); i++)
			name = `${DEV}${i}`;

		return name;
	},

	/*
	 * Stage bridge mode for WAN candidate c: o.lan the LAN port, o.vid the
	 * fibre VLAN ('' or null: pon0 itself, every VLAN), o.tagged a shared
	 * port (needs o.vid), o.voip false turns the VoIP interface off.
	 */
	stage(c, o) {
		const n = c.n;
		const saved = [];
		const rec = (conf, sid, opt) => {
			const v = uci.get(conf, sid, opt);

			saved.push(v == null ? `o:${conf}/${sid}/${opt}` : `o:${conf}/${sid}/${opt}=${JSON.stringify(v)}`);
		};
		const off = (sid) => { rec('network', sid, 'disabled'); set.put('network', sid, 'disabled', '1'); };
		const pon = o.vid ? `${c.port}.${o.vid}` : c.port;
		const name = this.devName();

		this.riders(n, c.dev).forEach((x) => off(x['.name']));
		if (o.voip === false && uci.get('network', VOIP) && uci.get('network', VOIP, 'disabled') != '1')
			off(VOIP);

		rec('network', n, 'proto');
		rec('network', n, 'device');
		set.put('network', n, 'proto', data.BRIDGE_PROTO);
		set.put('network', n, 'device', name);

		const m = uci.get('cortex-multiwan', n);

		if (m?.['.type'] == 'wan') {
			saved.push(`s:cortex-multiwan/${n}/wan`);
			Object.keys(m).filter((k) => k[0] != '.').forEach((k) => rec('cortex-multiwan', n, k));
			uci.remove('cortex-multiwan', n);
		}

		let lan = o.lan;

		if (o.tagged && o.vid) {
			lan = `${o.lan}.${+o.vid}`;
			if (!wan.devSec(lan)) {
				wan.addDev(lan);
				saved.push(`d:${lan}`);
			}
		}
		else {
			const out = wan.lanOut(o.lan);

			saved.push(`p:${o.lan}`);
			if (out) saved.push(`l:${JSON.stringify(out.ports)}`);
			if (out?.profile) saved.push(`v:${JSON.stringify(out.profile)}`);
		}

		const sid = uci.add('network', 'device');

		set.put('network', sid, 'type', 'bridge');
		set.put('network', sid, 'name', name);
		set.put('network', sid, 'ports', [ lan, pon ]);
		set.put('network', sid, 'ipv6', '0');
		set.put('network', sid, SAVED, saved);
	},

	/*
	 * Undo bridge mode b (find()): the WAN, the LAN port, WAN Mode and the
	 * interfaces it turned off as they were.
	 */
	unstage(b) {
		const sv = parse(b.ours ? uci.get('network', b.sid, SAVED) : null);
		const n = b.iface;

		uci.remove('network', b.sid);

		sv.made.forEach((x) => {
			try {
				if (!uci.get(x.conf, x.sid)) uci.add(x.conf, x.type, x.sid);
			}
			catch (e) { console.warn('cortex.bridge undo', x, e); }
		});
		sv.opts.forEach((x) => {
			if (uci.get(x.conf, x.sid)) set.put(x.conf, x.sid, x.opt, x.val);
		});

		if (!b.ours) {
			set.put('network', n, 'proto', b.s?.username ? 'pppoe' : 'dhcp');
			set.put('network', n, 'device', b.pon);
		}

		/* a shared port never left the LAN: only its 802.1q device goes */
		(b.ours ? sv.devs : b.members.filter((x) => x.vid).map((x) => x.dev)).forEach((d) => {
			const s = wan.devSec(d);

			if (s?.type == '8021q' && !wan.devUsed(d)) uci.remove('network', s['.name']);
		});
		(sv.port ? [ sv.port ] : b.members.filter((x) => !x.vid).map((x) => x.port)).forEach((p) => wan.lanIn(p, sv.order, sv.profile));
	}
});
