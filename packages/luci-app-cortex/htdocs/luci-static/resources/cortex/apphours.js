'use strict';
'require baseclass';
'require cortex.dom as dom';
'require rpc';
'require cortex.data as data';
'require cortex.ui as cui';
'require cortex.apps as apps';
'require cortex.e as E';

/*
 * Which applications were in use in each of the last 24 hours, for Insights >
 * Activity: a line each, darker where more connections began. The recorder of
 * Flows counts them (cortex.flows app_hours). Licensed to the public under the
 * Apache License 2.0.
 */

const call = rpc.declare({ object: 'cortex.flows', method: 'app_hours', expect: { '': {} } });
const FIRST = 5, EVERY = 300000;
const clock = (t) => data.fmtDateTime(t, { format: data.TIMEOFDAY });

class AppHours {
	constructor() {
		this.node = E('div', { 'class': 'u-aph', 'hidden': '' });
		data.loadCss('apphours');
	}

	/* asks at most every five minutes */
	refresh() {
		if (Date.now() - (this.asked || 0) < EVERY)
			return;
		this.asked = Date.now();
		Promise.all([ L.resolveDefault(call(), {}), apps.load() ]).then(([ d ]) => { this.d = d; this.draw(); });
	}

	draw() {
		const d = this.d, list = Object.entries(d.hours || {}).map(([ name, n ]) => [ name, n, n.reduce((a, b) => a + b, 0) ]).sort((a, b) => b[2] - a[2]);

		/* an older recorder, or it is off */
		this.node.hidden = !list.length;
		if (!list.length)
			return;

		const shown = this.all ? list : list.slice(0, FIRST), n = list[0][1].length, at = (i) => d.first + i * 3600;
		const label = (i) => E('span', { 'style': `grid-column:${i + 1} / span 6` }, [ clock(at(i)) ]);

		dom.content(this.node, [
			E('div', { 'class': 'u-aph-t' }, [ E('strong', {}, [ _('Applications by the Hour') ]), E('span', { 'class': 'u-muted' }, [ _('Connections that began in the last 24 hours') ]) ]),
			...shown.map(([ name, hours, all ]) => {
				const top = Math.max(...hours);

				return E('div', { 'class': 'u-aph-r' }, [
					E('span', { 'class': 'u-fl-side' }, [ apps.icon(name), E('span', { 'title': name }, [ name ]) ]),
					E('div', { 'class': 'u-aph-h', 'role': 'img', 'aria-label': _('%s: %s connections, most from %s').format(name, data.fmtCount(all), clock(at(hours.indexOf(top)))) },
						hours.map((v, i) => E('i', { 'style': v ? `opacity:${(.15 + .85 * v / top).toFixed(2)}` : null, 'class': v ? 'on' : '', 'data-tip': `${clock(at(i))} - ${clock(at(i + 1))}\n${v == 1 ? _('1 connection') : _('%s connections').format(data.fmtCount(v))}` }))),
					E('span', {}, [ data.fmtCount(all) ])
				]);
			}),
			E('div', { 'class': 'u-aph-r u-aph-x', 'aria-hidden': 'true' }, [ E('span'), E('div', { 'class': 'u-aph-h' }, Array.from({ length: n / 6 }, (x, i) => label(i * 6))), E('span') ]),
			list.length > FIRST ? cui.links([ [ this.all ? _('Show Less') : _('Show All (%d)').format(list.length), () => { this.all = !this.all; this.draw(); } ] ]) : ''
		]);
	}
}

return baseclass.extend({ AppHours });
