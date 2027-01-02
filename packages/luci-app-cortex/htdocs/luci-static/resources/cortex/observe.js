'use strict';
'require baseclass';
'require cortex.dom as dom';
'require cortex.data as data';
'require cortex.ui as cui';
'require cortex.latency as latency';
'require cortex.logwords as logwords';
'require cortex.e as E';

/*
 * Clients > Observability: the names at the left, what happened to the chosen
 * client in the last day, its way to the internet, its traffic, the delay of the
 * internet and the log about it. Only loaded when somebody opens it.
 *   new Observe({ snap() -> snapshot, client() -> the chosen one, history(c) -> chart node })
 * Licensed to the public under the Apache License 2.0.
 */

const Observe = baseclass.extend({
	__init__(opts) {
		this.opts = opts;
		this.airs = {};
		this.way = E('div', { 'class': 'u-obs-way' });
		this.traffic = E('div', { 'class': 'u-obs-card' });
		this.air = E('div', { 'class': 'u-obs-card' });
		this.site = E('div', { 'class': 'u-obs-card' });
		this.logs = E('div', { 'class': 'u-obs-logs' });
		this.timeline = new cui.Timeline({
			label: _('What happened to this client, last 24 hours'),
			uptime: () => this.opts.snap()?.info?.uptime,
			event: (e) => this.event(e),
			onload: (list) => this.drawLogs(list)
		});
		this.main = E('div', { 'class': 'u-obs-main' }, [ this.way, this.traffic, this.air, this.site, this.logs ]);
	},

	/* a line about the client itself, or about the link of the port it is on */
	event(e) {
		const c = this.opts.client();

		if (!c)
			return null;
		if (e.msg.toLowerCase().includes(c.mac.toLowerCase())) {
			const text = logwords.say(e, this.opts.snap()), tone = logwords.tone(e);

			return text && tone ? { dev: c.port, up: tone == 'up', text } : null;
		}

		const link = c.port ? logwords.link(e) : null;

		return link && link.dev == c.port ? { ...link, text: link.up ? _('%s: link up').format(data.portLabel(c.port)) : _('%s: link down').format(data.portLabel(c.port)) } : null;
	},

	/* client -> this router -> internet */
	drawWay() {
		const c = this.opts.client(), s = this.opts.snap(), /* in passthrough the way out is the LAN: the address outside is the other router's */
			wan = s.uplink?.kind == 'lan' ? null : s.uplink?.iface, ok = c.online, out = !!s.uplink;
		const stop = (glyph, name, lines) => E('div', { 'class': 'u-obs-stop' }, [ glyph, E('strong', {}, [ name ]), ...lines.filter(Boolean).map((l) => E('span', {}, [ l ])) ]);

		dom.content(this.way, [
			stop(cui.client(c, 20), c.display, [ c.mac.toLowerCase(), c.ipaddrs?.[0] ]),
			E('i', { 'class': ok ? 'ok' : '', 'data-tip': ok ? [ c.via, c.tech ].filter(Boolean).join(', ') : _('Offline') }),
			stop(cui.glyph('gateway'), s.board?.hostname || _('This router'), [ s.lan?.['ipv4-address']?.[0]?.address ]),
			E('i', { 'class': out ? 'ok' : '' }),
			stop(data.icon('globe'), _('Internet'), [ wan?.['ipv4-address']?.[0]?.address, wan?.uptime ? _('Uptime: %s').format(data.fmtDuration(wan.uptime)) : null ])
		]);
	},

	drawLogs(list) {
		dom.content(this.logs, [
			E('div', { 'class': 'u-obs-h' }, [ _('Connectivity Logs') ]),
			E('table', { 'class': 'u-tbl' }, [
				E('thead', {}, [ E('tr', {}, [ E('th', {}, [ _('Description') ]), E('th', { 'class': 'u-obs-t' }, [ _('Date / Time') ]) ]) ]),
				E('tbody', {}, list.length ? list.slice(0, 50).map((e) => E('tr', {}, [ E('td', {}, [ e.text ]), E('td', {}, [ data.fmtDateTime(e.t / 1000) ]) ])) :
					[ E('tr', {}, [ E('td', { 'colspan': 2, 'class': 'u-muted' }, [ this.timeline.ok === false ? _('The router did not answer. Reload this page to try again.') : _('Nothing about this client in the current system log.') ]) ]) ])
			])
		]);
	},

	/* after the choice of another client, or news of this one */
	draw() {
		const c = this.opts.client(), other = c?.mac != this.mac;

		this.main.hidden = !c;
		if (!c)
			return;
		this.mac = c.mac;
		this.drawWay();
		if (other) {
			dom.content(this.traffic, this.opts.history(c));
			this.timeline.events = [];
			this.air.hidden = !c.wireless;
			if (c.wireless)
				L.require('cortex.air').then((m) => {
					const air = this.airs[c.mac] ??= m.of(c.mac, this.opts.snap);

					air.card.resume();
					if (this.mac == c.mac)
						dom.content(this.air, [ air.strip, air.card ]);
				});
		}
		if (!this.site.firstChild)
			dom.content(this.site, this.delay = latency.card({ key: 'observe' }));
		else
			this.delay.resume();
		this.timeline.load(other);
	}
});

return baseclass.extend({ Observe });
