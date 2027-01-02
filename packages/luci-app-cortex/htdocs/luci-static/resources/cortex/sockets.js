'use strict';
'require baseclass';
'require cortex.data as data';
'require cortex.ui as cui';
'require cortex.wans as wans';
'require cortex.e as E';

/*
 * The router's sockets as the pages show them (Ports, this router's panel,
 * Settings > Internet): the picture of one, all of them with what their colours
 * mean, and who is at the other end. k: what a page knows, { snap, isp, isps }
 * as for cortex/wans.js. Licensed to the public under the Apache License 2.0.
 */

/* the sockets, each with the connection to the Internet that comes in there */
const all = (snap) => wans.sockets(snap).map((p) => ({ ...p, wan: p.role == 'wan' ? wans.at(p, snap) : null }));

const online = (p, snap) => p.role == 'wan' || p.device == snap?.uplink?.port;
const glyph = (p, snap) => E('i', { 'class': `u-port ${wans.tone(p)}` }, [ online(p, snap) ? data.icon('globe') : '' ]);

/* "1 GbE", "Connected" (the fibre, a virtual port), "Disconnected" */
const state = (p) => p.up ? p.speed > 0 && data.linkSpeed(p.speed) || _('Connected') : _('Disconnected');

/* the block of them and the legend of the colours in it */
function map(snap) {
	const list = all(snap), seen = new Set([ 'ge', ...list.map(wans.tone) ]);
	const tones = [ [ 'fe', data.linkSpeed(100) ], [ 'ge', data.linkSpeed(1000) ], [ 'mg', _('Multi-gigabit') ], [ 'connected', _('Connected') ] ];

	return [
		E('div', { 'class': 'u-pmap', 'role': 'group', 'aria-label': _('Port map') }, list.map((p) => E('a', {
			'class': `u-port ${wans.tone(p)}`, 'href': `${L.url('admin/ports')}#port=${encodeURIComponent(p.device)}`, 'aria-label': `${p.label}: ${state(p)}`, 'data-tip': `${p.label}: ${state(p)}`
		}, [ online(p, snap) ? data.icon('globe') : '' ]))),
		E('div', { 'class': 'u-legend' }, [
			...tones.filter(([ t ]) => seen.has(t)).map(([ t, l ]) => E('span', {}, [ E('i', { 'class': `u-port ${t}` }), l ])),
			E('span', {}, [ E('i', { 'class': 'u-port down' }), _('Disconnected') ]),
			E('span', {}, [ data.icon('globe'), _('Internet') ])
		])
	];
}

/* who is at the other end: the provider, or the client, and how many more */
function connection(p, k) {
	const stop = (ev) => ev.stopPropagation();

	if (p.wan && p.up) {
		const i = wans.isp(p.wan, k), img = data.ispLogo(i?.asn);

		return E('a', { 'class': 'u-via', 'href': L.url('admin/settings/internet'), 'click': stop }, [
			img ? E('img', { 'src': img, 'alt': '', 'width': 16, 'height': 16, 'loading': 'lazy', 'referrerpolicy': 'no-referrer', 'error': (ev) => ev.currentTarget.remove() }) : '',
			E('span', {}, [ wans.name(p.wan, k) ]) ]);
	}

	const c = p.up && p.clients[0], n = p.clients.length - 1;

	return c ? E('a', { 'class': 'u-via', 'href': data.clientUrl(c.mac), 'click': stop, 'data-tip': n ? p.clients.map((x) => x.display).join(', ') : null }, [
		cui.client(c, 20), E('span', {}, [ n ? _('%s and %d more').format(c.display, n) : c.display ]) ]) : null;
}

return baseclass.extend({ all, glyph, state, map, connection });
