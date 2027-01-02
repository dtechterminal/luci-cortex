'use strict';
'require baseclass';
'require cortex.data as data';

/*
 * What a line of the system log says about a client, in plain words. A line
 * nobody has words for stays as it is (data.plainText). A line is what
 * cortex/ui.js parseLog() makes of it.
 * Licensed to the public under the Apache License 2.0.
 */

const wifi = (dev, snap) => {
	const w = (snap?.wifaces || []).find((x) => x.ifname == dev);

	return w ? [ w.ssid, w.radio?.band ? `(${w.radio.band})` : '' ].filter(Boolean).join(' ') : data.devName(dev);
};

const JOIN = _('WiFi Client Joining'), ADDRESS = _('Address Assignment');

/* [ pattern in "program: message", words(match, snapshot), tone, what such an event is called, its severity (1 to 4, else 1) ] */
const WORDS = [
	[ /^hostapd: ([\w.-]+): AP-STA-CONNECTED /, (m, s) => _('Connected to %s').format(wifi(m[1], s)), 'up', _('WiFi Client Connected') ],
	[ /^hostapd: ([\w.-]+): AP-STA-DISCONNECTED /, (m, s) => _('Disconnected from %s').format(wifi(m[1], s)), 'down', _('WiFi Client Disconnected') ],
	[ /^hostapd: ([\w.-]+): STA \S+ IEEE 802\.11: associated/, (m, s) => _('Joined %s').format(wifi(m[1], s)), '', JOIN ],
	[ /^hostapd: ([\w.-]+): STA \S+ IEEE 802\.11: disassociated/, (m, s) => _('Left %s').format(wifi(m[1], s)), '', _('WiFi Client Disconnected') ],
	[ /^hostapd: ([\w.-]+): STA \S+ .*pairwise key handshake completed/, (m, s) => _('Signed in to %s').format(wifi(m[1], s)), '', JOIN ],
	[ /^hostapd: ([\w.-]+): AP-STA-POSSIBLE-PSK-MISMATCH /, (m, s) => _('Tried a wrong password on %s').format(wifi(m[1], s)), 'down', _('Wrong WiFi Password'), 3 ],
	[ /^dnsmasq-dhcp: DHCPACK\(\S+\) (\S+) /, (m) => _('Got the address %s').format(m[1]), 'up', ADDRESS ],
	[ /^dnsmasq-dhcp: DHCPOFFER\(\S+\) (\S+) /, (m) => _('Was offered the address %s').format(m[1]), '', ADDRESS ],
	[ /^dnsmasq-dhcp: DHCPREQUEST\(\S+\) (\S+) /, (m) => _('Asked for the address %s').format(m[1]), '', ADDRESS ],
	[ /^dnsmasq-dhcp: DHCPDISCOVER\(/, () => _('Asked for an address'), '', ADDRESS ],
	[ /^dnsmasq-dhcp: DHCPRELEASE\(\S+\) (\S+) /, (m) => _('Gave back the address %s').format(m[1]), 'down', ADDRESS ],
	[ /^dnsmasq-dhcp: DHCPNAK\(\S+\) (\S+) /, (m) => _('Was refused the address %s').format(m[1]), 'down', _('Address Refused'), 2 ]
];

/* netifd's link events */
const LINK = /^Network device '([^']+)' link is (up|down)/;

/* the program without its process number */
const line = (e) => `${e.tag.replace(/\[\d+\]$/, '')}: ${e.msg}`;
const find = (e) => WORDS.find((w) => w[0].test(line(e)));

return baseclass.extend({
	/* a port that went up or down: { dev, up }, else null */
	link(e) {
		const m = e.tag == 'netifd' ? LINK.exec(e.msg) : null;

		return m ? { dev: m[1], up: m[2] == 'up' } : null;
	},

	/* the words, null when there are none */
	say(e, snap) {
		const w = find(e);

		return w ? w[1](w[0].exec(line(e)), snap) : null;
	},

	/* { event, level } of a line that has words */
	event(e) {
		const w = find(e);

		return { event: w[3], level: w[4] ?? 1 };
	},

	/* 'up', 'down' or '' */
	tone: (e) => find(e)?.[2] ?? ''
});
