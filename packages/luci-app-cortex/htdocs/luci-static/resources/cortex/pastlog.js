'use strict';
'require baseclass';
'require fs';
'require cortex.dom as dom';
'require cortex.data as data';
'require cortex.ui as cui';
'require cortex.logwords as logwords';
'require cortex.e as E';

/*
 * The list of events in the side panels of the router and its ports, from the
 * system log: what, when, the newest first. Licensed to the public under the
 * Apache License 2.0.
 */

const SHOWN = 20, AGAIN = 30000;
const MACS = /([0-9a-f]{2}(?::[0-9a-f]{2}){5})/i;

class PastLog {
	constructor() { this.node = E('div', {}, [ E('span', { 'class': 'u-muted' }, [ _('Loading…') ]) ]); }

	/* a port that went up or down: { who, href, text }, else null */
	port(e, s, dev) {
		const l = logwords.link(e), p = l && (!dev || l.dev == dev) && s.ports.find((x) => x.device == l.dev);

		return p ? { who: p.label, href: dev ? null : `${L.url('admin/ports')}#port=${encodeURIComponent(p.device)}`, text: l.up ? _('Connected') : _('Disconnected') } : null;
	}

	/* a client that came, went or got an address; only: the ones that count */
	client(e, s, only) {
		const mac = MACS.exec(e.msg)?.[1].toUpperCase(), c = mac && s.clients.find((x) => x.mac == mac), t = mac && (!only || only.includes(mac)) && logwords.tone(e) ? logwords.say(e, s) : null;

		return t ? { who: c ? c.display : mac.toLowerCase(), href: c ? `${L.url('admin/clients')}#client=${mac}` : null, text: t } : null;
	}

	/* of(line) -> { who, href, text } or null. The log is read again after half a minute. */
	show(of, none) {
		this.of = of;
		this.none = none;
		if (this.log) this.draw();
		if (!this.log || Date.now() - this.read > AGAIN) {
			this.read = Date.now();
			L.resolveDefault(fs.exec_direct('/sbin/logread'), '').then((text) => { this.log = String(text || '').split('\n').map((l) => cui.parseLog(l)).filter(Boolean); this.draw(); });
		}
	}

	draw() {
		const all = this.log.map((e) => { const v = this.of(e); return v && { ...v, t: e.t }; }).filter(Boolean).reverse(), list = all.slice(0, SHOWN);
		const more = E('a', { 'href': L.url('admin/status/logs/events') }, [ _('See All') ]);

		dom.content(this.node, !list.length ? E('div', { 'class': 'u-muted' }, [ this.none, ' ', more ]) : E('ul', { 'class': 'u-plines' }, [
			...list.map((e) => E('li', {}, [ E('div', {}, [ e.href ? E('a', { 'href': e.href }, [ e.who ]) : e.who, ': ', e.text ]), E('small', {}, [ data.fmtDateTime(e.t / 1000) ]) ])),
			E('li', { 'class': 'u-muted' }, [ list.length == 1 ? _('Showing 1 record.') : _('Showing %d records.').format(list.length), ' ', more ])
		]));
	}
}

return baseclass.extend({ PastLog });
