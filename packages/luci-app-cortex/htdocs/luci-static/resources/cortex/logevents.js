'use strict';
'require baseclass';
'require cortex.data as data';
'require cortex.logwords as logwords';

/*
 * The system log as events for the Logs page: each line with a category, what
 * happened and to whom. Lines about a client get their words from
 * cortex/logwords.js. A line without words is technical: it stays as it is.
 * Names of clients come from the network: they only ever become text.
 * Licensed to the public under the Apache License 2.0.
 */

const CAT = { client: _('Client Devices'), wan: _('Internet and WAN'), port: _('Ethernet Ports'), net: _('Networks'), security: _('Security'), vpn: _('VPN'), update: _('Software Updates'), phone: _('Phone'), system: _('System') };
const INFO = 1, NOTICE = 2, WARN = 3, ERROR = 4;
/* syslog priority -> 1 .. 4 */
const LEVEL = { emerg: ERROR, alert: ERROR, crit: ERROR, err: ERROR, warn: WARN, warning: WARN, notice: NOTICE, info: INFO, debug: INFO };
const MAC = /([0-9a-f]{2}(?::[0-9a-f]{2}){5})/i;

/* an interface of netifd: the Internet's or one of the home's */
const isWan = (name, s) => /wan/i.test(name) || !!s?.wans?.some((w) => w.interface == name);
const net = (name, s, words, event, level) => ({ cat: isWan(name, s) ? 'wan' : 'net', event: isWan(name, s) ? event[0] : event[1], text: words.format(data.netLabel(name)), level });
const sshFrom = (m) => String(m).replace(/:\d+$/, '');
const port = (dev, up) => ({ cat: data.isPon(dev) ? 'wan' : 'port', event: up ? _('Port Connected') : _('Port Disconnected'), text: (up ? _('%s was connected.') : _('%s was disconnected.')).format(data.portLabel(dev)), level: up ? INFO : NOTICE });

/* program -> [ pattern of the message, what it says (match, snapshot) -> { cat, event, text, level } ] */
const SAYS = {
	netifd: [
		[ /^Interface '([^']+)' is now up/, (m, s) => net(m[1], s, _('%s is up.'), [ _('Internet Connected'), _('Network Up') ], INFO) ],
		[ /^Interface '([^']+)' is now down/, (m, s) => net(m[1], s, _('%s is down.'), [ _('Internet Down'), _('Network Down') ], isWan(m[1], s) ? ERROR : NOTICE) ],
		[ /^Interface '([^']+)' has lost the connection/, (m, s) => net(m[1], s, _('%s lost its connection.'), [ _('Internet Down'), _('Network Down') ], isWan(m[1], s) ? ERROR : NOTICE) ]
	],
	kernel: [
		[ /(?:^|\s)((?:lan|wan|eth)\d*): Link is Up - ([\d.]+)([GM])bps/i, (m) => ({ cat: 'port', event: _('Port Connected'), text: _('%s was connected at %s.').format(data.portLabel(m[1]), data.linkSpeed(m[2] * (/g/i.test(m[3]) ? 1000 : 1))), level: INFO }) ],
		[ /(?:^|\s)((?:lan|wan|eth)\d*): Link is Down/i, (m) => port(m[1], false) ],
		[ /\b(reject|drop)\b.*\bIN=(\S*).*\bSRC=(\S+) DST=(\S+)(?:.*\bPROTO=(\S+))?(?:.*\bDPT=(\d+))?/i, (m) => ({ cat: 'security', event: _('Blocked by Firewall'),
			text: _('%s was blocked from reaching %s.').format(m[3], m[6] ? _('%s, port %s').format(m[4], m[6]) : m[4]), level: NOTICE }) ],
		[ /Out of memory|oom-kill/i, () => ({ cat: 'system', event: _('Out of Memory'), text: _('The router ran out of memory and stopped a program.'), level: ERROR }) ]
	],
	pppd: [
		[ /^(?:Connect:|PPP session is)/, () => ({ cat: 'wan', event: _('PPPoE Session'), text: _('The PPPoE session was opened.'), level: INFO }) ],
		[ /^Connection terminated/, () => ({ cat: 'wan', event: _('PPPoE Session Ended'), text: _('The PPPoE session ended.'), level: WARN }) ],
		[ /^(?:LCP terminated by peer|No response to \d+ echo-requests)/, (m) => ({ cat: 'wan', event: _('PPPoE Session Ended'), text: /^LCP/.test(m[0]) ? _('The provider ended the PPPoE session.') : _('The provider stopped answering.'), level: ERROR }) ],
		[ /^(?:Timeout waiting for PAD|Unable to complete PPPoE Discovery)/, () => ({ cat: 'wan', event: _('Provider Does Not Answer'), text: _('No PPPoE server answers on this line.'), level: ERROR }) ],
		[ /^(?:PAP|CHAP) authentication failed/, () => ({ cat: 'wan', event: _('PPPoE Sign-in Failed'), text: _('The provider refused the PPPoE user name or password.'), level: ERROR }) ],
		[ /^(?:PAP|CHAP) authentication succeeded/, () => ({ cat: 'wan', event: _('PPPoE Session'), text: _('The provider accepted the PPPoE sign-in.'), level: INFO }) ]
	],
	dropbear: [
		[ /^(?:Pubkey|Password) auth succeeded for '([^']*)'.* from (\S+)/, (m) => ({ cat: 'security', event: _('SSH Sign-in'), text: _('%s signed in over SSH from %s.').format(m[1], sshFrom(m[2])), level: INFO }) ],
		[ /^Bad password attempt for '([^']*)' from (\S+)/, (m) => ({ cat: 'security', event: _('SSH Sign-in Failed'), text: _('A wrong SSH password for %s, from %s.').format(m[1], sshFrom(m[2])), level: WARN }) ],
		[ /^Login attempt for nonexistent user from (\S+)/, (m) => ({ cat: 'security', event: _('SSH Sign-in Failed'), text: _('An SSH sign-in with an unknown name, from %s.').format(sshFrom(m[1])), level: WARN }) ]
	],
	uhttpd: [
		[ /luci: accepted login on \S+ for (\S+) from (\S+)/, (m) => ({ cat: 'security', event: _('Sign-in'), text: _('%s signed in to this page from %s.').format(m[1], m[2]), level: INFO }) ],
		[ /luci: failed login on \S+ for (\S+) from (\S+)/, (m) => ({ cat: 'security', event: _('Sign-in Failed'), text: _('A wrong password for %s on this page, from %s.').format(m[1], m[2]), level: WARN }) ]
	]
};

/* programs of this firmware that write whole sentences */
const OWN = [
	[ /^cortex-multiwan/, 'wan', _('Internet Failover') ], [ /^cortex-speedtest/, 'wan', _('Speed Test') ], [ /^cortex-(?:doh|ip6share)/, 'wan', _('Internet') ], [ /^g2425g-(?:fibre|omci|gpon)/, 'wan', _('Fibre') ],
	[ /^cortex-update/, 'update', _('Update') ], [ /^(?:cortex-tailscale|amneziawg)/, 'vpn', _('VPN') ], [ /^g2425g-(?:voice|ims|fxs|cwmp)/, 'phone', _('Phone') ],
	[ /^cortex-nas/, 'system', _('Storage') ], [ /^cortex-chanai/, 'system', _('Channel AI') ], [ /^cortex(?:-|$)/, 'system', _('Cortex') ]
];

/* where a line without words belongs */
const TECH = [ [ /^(?:pppd|udhcpc|odhcp6c|cortex-multiwan)/, 'wan' ], [ /^(?:hostapd|dnsmasq-dhcp|odhcpd|wpa_supplicant)/, 'client' ], [ /^(?:dropbear|uhttpd|firewall)/, 'security' ], [ /^(?:tailscaled?|openvpn|wireguard|charon)/, 'vpn' ], [ /^(?:asterisk|easycwmp)/, 'phone' ] ];

/* "Connected to Home" -> "Anna's Phone connected to Home." */
const about = (who, words) => `${who} ${words.charAt(0).toLowerCase()}${words.slice(1)}.`;

const sentence = (t) => t.charAt(0).toUpperCase() + t.slice(1);

return baseclass.extend({
	CAT, LEVEL_NAME: [ null, _('Info'), _('Notice'), _('Warning'), _('Error') ],

	/* an event of a line of cortex/ui.js parseLog(): { cat, event, text, level, mac, said };
	   said: it has words. snap: whose names it uses, or null */
	of(e, snap) {
		const prog = e.tag.replace(/\[\d+\]$/, ''), msg = prog == 'kernel' ? e.msg.replace(/^\[\s*[\d.]+\]\s*/, '') : e.msg, prio = LEVEL[e.prio] || INFO;
		const words = logwords.say(e, snap);

		if (words != null) {
			const mac = MAC.exec(msg)?.[1].toUpperCase() ?? null, c = mac && snap?.clients?.find((x) => x.mac == mac);

			return { cat: CAT.client, ...logwords.event(e), text: about(c ? c.display : mac ? mac.toLowerCase() : _('A device'), words), mac, said: true };
		}

		const link = logwords.link(e);

		if (link) {
			const v = port(link.dev, link.up);

			return { ...v, cat: CAT[v.cat], mac: null, said: true };
		}

		for (const [ re, fn ] of Object.hasOwn(SAYS, prog) ? SAYS[prog] : []) {
			const m = re.exec(msg);

			if (m) {
				const v = fn(m, snap);

				return { ...v, cat: CAT[v.cat], mac: null, said: true };
			}
		}

		const own = OWN.find((x) => x[0].test(prog));

		if (own)
			return { cat: CAT[own[1]], event: own[2], text: sentence(data.plainText(msg)), level: prio, mac: null, said: true };

		/* what went wrong shows even without words for it */
		return { cat: CAT[TECH.find((x) => x[0].test(prog))?.[1] ?? 'system'], event: prog == 'kernel' ? _('Kernel') : prog, text: data.plainText(msg), level: prio, mac: MAC.exec(msg)?.[1].toUpperCase() ?? null, said: prio == ERROR };
	}
});
