'use strict';
'require baseclass';
'require cortex.data as data';
'require cortex.e as E';

/*
 * Applications: their names and kinds (cortex/applications.json, which the
 * recorder of Flows reads too) and the one place for their icons. Every page
 * that names an application takes its picture from here:
 *
 *   icon(name, px)    its own icon (cortex/appicons.svg, made by
 *                     tools/gen-appicons.py), else a tile with its first letter
 *   kind(name, px)    a protocol or service (HTTPS, SSH), where no application
 *                     is known: a line icon of what it does
 *   load()            resolves when the list is there; icon() draws letters before
 *
 * Nothing is fetched from elsewhere. Licences: appicons-licence.txt. Styles: app.css (".u-appi").
 * Licensed to the public under the Apache License 2.0.
 */

/* what was not recognised */
const OTHER = _('Other');
/* kinds of traffic by what their names have in common -> an icon of the theme */
const KIND = [
	[ /\b(sip|sips|rtp|stun|turn|voip)\b/i, 'phone' ], [ /\b(rtsp|rtmp|plex|chromecast)\b/i, 'tv' ], [ /\b(imap|imaps|pop3|pop3s|smtp|smtps|submission|mail|xmpp|irc|mqtt)\b/i, 'scroll-text' ],
	[ /\b(ssh|telnet|rdp|vnc|terminal)\b/i, 'square-terminal' ], [ /\b(ftp|ftps|smb|cifs|nfs|rsync|samba|file|backup)\b/i, 'hard-drive' ], [ /torrent|transmission|edonkey/i, 'arrow-down-up' ],
	[ /\b(wireguard|openvpn|ipsec|isakmp|l2tp|pptp|ike)\b/i, 'shield' ], [ /game|steam|xbox|playstation|minecraft/i, 'gamepad-2' ], [ /\b(ntp|time)\b/i, 'clock' ],
	[ /\b(dns|dns over tls|mdns)\b/i, 'network' ], [ /https|tls|ssl|quic/i, 'lock' ], [ /http/i, 'globe' ], [ /sql|mongo|redis|ldap|snmp/i, 'server-cog' ]
];
/* tiles of applications without an icon: one of these by the name */
const TILES = [ '#3b6fd4', '#0f8a7e', '#8a55c7', '#b8562b', '#4c7a34', '#a83e6c', '#55708c' ];

let list = [], byName = new Map(), asked = null;

const base = () => `${L.resource('cortex/appicons.svg')}?v=${L.env.resource_version}`;
const sized = (px) => `width:${px}px;height:${px}px`;

return baseclass.extend({
	OTHER,

	/* -> the rules { s: name ending, a: application, c: category, i: icon }, the first that fits counts */
	load() {
		return asked ??= L.Request.get(`${L.resource('cortex/applications.json')}?v=${L.env.resource_version}`).then((r) => r.ok ? r.json() : []).catch(() => []).then((r) => {
			list = r;
			byName = new Map();
			r.forEach((x) => { if (!byName.has(x.a)) byName.set(x.a, x); });
			return r;
		});
	},

	/* the application of a host name, or null */
	of(host) {
		const h = `.${host || ''}`;

		return host ? list.find((r) => h.endsWith(r.s))?.a ?? null : null;
	},

	category: (name) => byName.get(name)?.c,

	icon(name, px = 16) {
		const key = byName.get(name)?.i, letter = Array.from(String(name || '?'))[0].toUpperCase();

		if (name == OTHER)
			return E('span', { 'class': 'u-appi line', 'style': sized(px), 'aria-hidden': 'true' }, [ data.icon('ellipsis') ]);
		if (!key)
			return E('span', { 'class': 'u-appi letter', 'style': `${sized(px)};font-size:${Math.round(px * .56)}px;background:${TILES[Array.from(String(name || '')).reduce((n, c) => n * 31 + c.codePointAt(0) >>> 0, 7) % TILES.length]}`, 'aria-hidden': 'true' }, [ letter ]);

		const svg = data.svgEl('svg', { 'class': 'u-appi', 'width': px, 'height': px, 'aria-hidden': 'true' });

		svg.appendChild(data.svgEl('use', { 'href': `${base()}#a-${key}` }));
		return svg;
	},

	kind(name, px = 16) {
		return E('span', { 'class': 'u-appi line', 'style': sized(px), 'aria-hidden': 'true' }, [ data.icon((KIND.find(([ re ]) => re.test(name)) ?? [ null, 'box' ])[1]) ]);
	}
});
