'use strict';
'require view';
'require cortex.dom as dom';
'require cortex.data as data';
'require cortex.net as net';
'require cortex.ui as cui';
'require cortex.clientlist as cl';
'require cortex.wans as wans';
'require cortex.vlansum as vui';
'require cortex.e as E';

/*
 * Cortex topology, drawn as SVG with pan and zoom. Topology: a tree from the
 * provider over this router to its clients, a line in the colour of the
 * connection (dashed: WiFi), a dot that folds a branch. Infrastructure: cards
 * of the Internet connections, this router and the routers, switches and
 * access points behind it, with the ports between them. Licensed to the
 * public under the Apache License 2.0.
 */

/* sizes of the tree: a place, a level, the first level (provider to router);
   below the middle of an icon its name, the dot and the bend of the lines */
const PLACE = 140, LEVEL = 180, FIRST = 110;
const NAME = 39, DOT = 80, BEND = 99, ROUND = 5;
const SIZE = { net: 40, self: 56, client: 40, small: 28 };
/* the cards of Infrastructure */
const CARD = { w: 240, h: 48, gap: 40, chip: 26, link: 112 };
const TEXT = 19;		/* letters of a name */

const el = (tag, attrs, kids) => {
	const n = cui.svgEl(tag, attrs);

	(kids || []).forEach((k) => k && n.appendChild(k));
	return n;
};
const text = (x, y, cls, t) => { const n = el('text', { x, y, 'class': cls }); n.textContent = t; return n; };
const short = (t, n = TEXT) => String(t).length > n ? `${String(t).slice(0, n - 1)}…` : String(t);
const sprite = (name) => `${L.env.resource.replace(/\/resources\/?$/, '/cortex')}/icons.svg?v=${L.env.resource_version}#${name}`;
const glyph = (name, x, y, size, cls) => el('svg', { 'class': `cx-icon ${cls || ''}`, 'x': x - size / 2, 'y': y - size / 2, 'width': size, 'height': size, 'viewBox': '0 0 24 24' }, [ el('use', { 'href': sprite(name) }) ]);
/* a picture from the web, and a glyph where it does not load */
const picture = (img, name, x, y, size) => {
	const g = glyph(name, x, y, size, 'u-tnode-g');

	if (!img)
		return [ g ];

	const im = el('image', { 'class': 'u-tnode-img', 'x': x - size / 2, 'y': y - size / 2, 'width': size, 'height': size, 'href': img, 'preserveAspectRatio': 'xMidYMid meet' });

	g.style.visibility = 'hidden';
	im.addEventListener('error', () => { im.remove(); g.style.visibility = ''; });
	return [ g, im ];
};

const byId = (id) => cl.GROUPS.main.find((g) => g.id == id);
const WIRED = _('Wired'), onBand = (c) => c.wireless?.iface.radio?.band;
const NETWORK = cl.NETWORK;

return view.extend({
	/* the first picture does without the WiFi details (cortex/net.js) */
	late: [ 'luci-rpc.getWirelessDevices' ],

	load() {
		return Promise.all([ data.useStyles(), data.load(false, { bandwidth: false }), data.isp(null), data.loadCss('topo') ])
			.then((r) => { this.isp = r[2]; return r[1]; });
	},

	render(snap) {
		this.snap = snap;
		this.folded = cui.store('cortex.topo.folded') || {};
		this.opts = Object.assign({ clients: true, events: !window.matchMedia?.('(max-width: 768px)').matches, traffic: false, spot: false, ports: false,
			ip: false, ssid: false, signal: false, channel: false, speed: false, extra: false, twin: true, mode: 'hand' }, cui.store('cortex.topo.show') || {});
		this.mode = cui.store('cortex.topo.view') == 'infra' ? 'infra' : 'topology';
		this.view = { x: 0, y: 0, k: 1 };
		this.filters = new cl.Filters('topo', [
			{ ...byId('status'), fixed: [ cl.ONLINE, cl.OFFLINE ] },
			{ id: 'conn', title: _('Client Devices'), of: (c) => c.wireless ? _('%s WiFi').format(onBand(c) || '?') : c.via ? WIRED : null, fixed: [ WIRED ] },
			byId('net'), byId('ssid'), byId('vendor'), byId('type')
		], cl.START.main(), () => { this.drawSide(); this.draw(); });

		this.svg = el('svg', { 'class': 'u-topo-svg', 'role': 'group', 'aria-label': _('Network topology') });
		this.layer = el('g');
		this.svg.appendChild(this.layer);

		this.sideBox = E('div', { 'class': 'u-topo-side' });
		this.timeline = new cui.Timeline({
			label: _('Device events, last 24 hours'),
			devices: () => this.snap.ports.map((p) => p.device),
			name: (dev) => this.snap.ports.find((p) => p.device == dev)?.label,
			uptime: () => this.snap?.info?.uptime,
			open: (dev) => { location.href = this.portUrl(dev); }
		});
		this.door = new cl.Door({
			snap: () => this.snap,
			changed: (s) => this.snap = s,
			draw: () => this.draw(),
			find: (mac) => this.snap.clients.find((c) => c.mac == mac),
			picked: (mac) => { if (mac) this.router?.close(); this.chosen = mac; this.mark(); },
			observe: (mac) => { location.href = data.clientUrl(mac, 'observability'); },
			base: () => ''
		});

		/* Topology | Infrastructure, then the view's own controls */
		const phonebar = cui.side([
			cui.cap([ { id: 'topology', label: _('Topology'), icon: 'waypoints' }, { id: 'infra', label: _('Infrastructure'), icon: 'server-cog' } ],
				this.mode, (v) => { this.mode = v; cui.store('cortex.topo.view', v); this.drawSide(); this.draw(); this.fit(); }),
			this.sideBox
		]);

		const button = (label, icon, fn) => E('button', { 'type': 'button', 'aria-label': label, 'data-tip': label, 'click': fn }, [ icon ]);

		this.canvas = E('div', { 'class': 'u-topo' }, [
			this.svg,
			E('div', { 'class': 'u-zoom' }, [
				button(_('Reset view'), cui.icon('rotate-ccw'), () => this.fit()),
				button(_('Recenter'), cui.icon('locate-fixed'), () => this.center(this.view.k)),
				button(_('Zoom in'), cui.icon('plus'), () => this.zoom(1.25)),
				button(_('Zoom out'), cui.minus(), () => this.zoom(0.8))
			])
		]);
		this.bindPan();

		const root = E('div', { 'class': 'u-topo-page' }, [ phonebar, this.timeline.node, this.canvas ]);

		this.drawSide();
		this.draw();
		window.setTimeout(() => { this.size_(); this.fit(); }, 0);
		const size = () => { this.size_(); if (!this.moved) this.fit(); };

		window.addEventListener('resize', size);
		net.onLeave(() => window.removeEventListener('resize', size));

		/* no per-client rates here: skip nlbwmon, reuse the board and port caches */
		data.follow(() => data.load(true, { bandwidth: false }).then((s) => {
			const late = this.snap.late;

			if (!this.svg.isConnected)
				return;
			this.snap = s;
			this.drawSide();
			this.draw();
			if (late && !this.door.isOpen) this.door.sync();
			this.door.refresh();
			this.router?.refresh();
			if (this.opts.events) this.timeline.load();
		}), 15);
		data.liveRates(() => this.door.rates());
		if (this.opts.traffic) this.traffic();
		/* the providers of several connections */
		wans.ask(snap)?.then((r) => { this.isps = r; this.draw(); });

		return root;
	},

	portUrl: (dev) => `${L.url('admin/ports')}#port=${encodeURIComponent(dev)}`,

	setOpt(k, v) {
		this.opts[k] = v;
		cui.store('cortex.topo.show', this.opts);
		this.draw();
	},

	/* the filter column of the chosen view */
	drawSide() {
		const o = this.opts;
		const set = (k, then) => (v) => { this.setOpt(k, v); then?.(v); };
		const tgl = (k, label, then) => cui.toggle(label, o[k], set(k, then));
		const fold = () => { this.drawSide(); if (!this.moved) this.fit(); };
		const nav = E('div', { 'class': 'u-navmode', 'role': 'group', 'aria-label': _('Navigation Mode') }, [
			[ 'pointer', 'mouse-pointer-2', _('Select') ], [ 'hand', 'hand', _('Pan') ]
		].map(([ id, icon, label ]) => E('button', { 'type': 'button', 'class': o.mode == id ? 'active' : '', 'aria-pressed': String(o.mode == id),
			'aria-label': label, 'data-tip': label, 'click': () => { this.setOpt('mode', id); this.drawSide(); } }, [ data.icon(icon) ])));
		const navRow = E('div', { 'class': 'u-tgl-row u-navrow' }, [ E('span', {}, [ _('Navigation Mode') ]), nav ]);

		this.canvas.classList.toggle('u-pointer', o.mode == 'pointer');
		this.timeline.node.hidden = !o.events;
		if (o.events) this.timeline.load();

		if (this.mode == 'infra') {
			dom.content(this.sideBox, [
				E('div', { 'class': 'u-tgls' }, [ tgl('events', _('Event Timeline'), fold), tgl('extra', _('Additional Labels')) ]),
				E('div', { 'class': 'u-tgls' }, [ tgl('twin', _('Digital Twin Details'), () => this.drawSide()), o.twin ? this.twin() : '' ]),
				navRow
			]);
			return;
		}

		const list = cl.mark(this.snap.clients, false);
		const [ status, conn, ...more ] = this.filters.nodes(list);

		/* Client Devices: all of them on or off, beside its title */
		const head = conn.querySelector?.('.u-fgrp-head');

		if (head) {
			const sw = E('input', { 'type': 'checkbox', 'class': 'u-toggle', 'checked': o.clients ? '' : null, 'aria-label': _('Client Devices'), 'change': (ev) => this.setOpt('clients', ev.target.checked) });

			head.replaceWith(E('label', { 'class': 'u-tgl-row u-fgrp-tgl' }, [ E('span', {}, [ _('Client Devices') ]), sw ]));
			conn.classList.remove('shut');
			conn.querySelector('.u-fgrp-body').inert = false;
		}
		const wifi = list.some((c) => c.wireless);

		dom.content(this.sideBox, [
			E('div', { 'class': 'u-tgls' }, [
				tgl('events', _('Event Timeline'), fold),
				tgl('traffic', _('Show Internet Traffic'), (v) => v && this.traffic()),
				tgl('spot', _('Selection Spotlight'), () => this.mark()),
				tgl('ports', _('Ports and Radios'))
			]),
			status, conn, ...more,
			cui.group('topo.labels', _('Labels'), [
				[ 'ip', _('IP Address') ], [ 'speed', _('Link Speed') ], ...(wifi ? [ [ 'ssid', _('WiFi Name') ], [ 'signal', _('Signal') ], [ 'channel', _('Channel') ] ] : [])
			].map(([ k, label ]) => cui.check(label, null, o[k], set(k)))),
			E('div', { 'class': 'u-side-foot' }, [ navRow, cui.links([ [ _('Clear Filters'), () => {
				this.filters.picked = {};
				this.folded = {};
				cui.store('cortex.topo.folded', {});
				this.setOpt('clients', true);
				this.drawSide();
			}, !this.filters.any && !Object.keys(this.folded).length && o.clients ] ]) ])
		]);
	},

	memory() {
		const m = this.snap.info?.memory;

		return m?.total ? data.fmtShare(1 - (m.available ?? m.free) / m.total) : null;
	},

	load1() {
		return data.fmtLoad(this.snap.info?.load?.[0]);
	},

	/* the router drawn small: its ports, its version and how busy it is */
	twin() {
		const s = this.snap, b = s.board || {};
		const stat = (icon, v, tip) => v ? E('span', { 'data-tip': tip }, [ data.icon(icon), v ]) : '';

		return E('div', { 'class': 'u-twin' }, [
			E('div', { 'class': 'u-twin-h' }, [ E('strong', {}, [ b.hostname || '?' ]), E('span', {}, [ b.model || '' ]) ]),
			E('div', { 'class': 'u-twin-ports' }, s.ports.map((p) => E('a', { 'class': `u-port ${data.portTone(p)}`, 'href': this.portUrl(p.device),
				'aria-label': p.label, 'data-tip': `${p.label}: ${p.up ? data.linkSpeed(p.speed) || _('Connected') : _('Not Connected')}` }))),
			E('div', { 'class': 'u-twin-f' }, [ E('span', {}, [ b.release?.version || '' ]),
				stat('cpu', this.load1(), _('Processor load of the last minute')), stat('memory-stick', this.memory(), _('Memory in use')) ])
		]);
	},

	/* -- what is shown -- */

	/* the connection at the top of the map: the line that is passed on, else the one in use */
	top() {
		const l = wans.connections(this.snap);

		return l.find((w) => w.passed) ?? l.find((w) => wans.isUplink(w, this.snap)) ?? l.find((w) => w.up) ?? l[0];
	},

	/* how this router goes online, in words for the line above it */
	way() {
		const u = this.snap.uplink, w = u?.wifi;

		return !u || u.kind == 'lan' ? [] : [ u.kind == 'fibre' ? _('Fibre (GPON)') : wans.KIND[u.kind] ?? _('WAN'),
			u.proto == 'pppoe' ? 'PPPoE' : '', u.vlan ? `VLAN ${u.vlan}` : '', u.kind == 'wifi' || u.kind == 'repeater' ? w?.ssid : '' ].filter(Boolean);
	},

	/* what the address of the connection is, or where the line goes */
	passed() {
		const s = this.snap;

		return s.bridge ? _('Bridge mode: %s').format(data.bridgeText(s.bridge)) : s.passthrough ? _('Passthrough: %s').format(data.passthroughText(s.passthrough)) : '';
	},

	clientNode(c) {
		const o = this.opts, w = c.wireless, parts = [ o.ip && c.ip != c.display ? c.ip : '' ];

		if (w) {
			if (o.ssid) parts.push(w.iface.ssid);
			if (o.signal && c.signal != null) parts.push(`${c.signal} dBm`);
			if (o.channel) parts.push(`${_('Ch.')} ${w.iface.radio?.channel ?? '?'}`);
		}
		if (o.speed) parts.push(w ? c.tech?.split(',')[0] : c.tech);

		return { id: c.mac, mac: c.mac, glyph: `d-${c.kind}`, img: data.devImage(c.dev, SIZE.client * 2)?.src, label: c.display, end: c.twin,
			sub: parts.filter(Boolean).join(' · '), href: `#client=${c.mac}`, off: !c.online, size: SIZE.client,
			line: w ? `wifi ${cl.expTone(c.experience)}` : '', kids: [] };
	},

	/* { id, glyph, img, label, end, sub, href, mac, size, line: class of the line above it, link: text beside that, kids } */
	tree() {
		const s = this.snap, b = s.board || {}, o = this.opts;
		const passed = !!(s.bridge || s.passthrough);
		/* the router this one goes online through; with a line that is passed on it is behind this one */
		const gw = s.clients.find((c) => c.gateway), above = passed ? null : gw;
		const shown = (o.clients ? this.filters.pass(s.clients) : s.clients.filter((c) => c == gw)).filter((c) => c != above)
			.sort((x, y) => (x.wireless ? 1 : 0) - (y.wireless ? 1 : 0) || NETWORK.includes(y.kind) - NETWORK.includes(x.kind) || x.display.localeCompare(y.display, undefined, { numeric: true }));
		let kids;

		if (o.ports) {
			/* the WAN port is the line above the router, unless it is a LAN port now */
			const members = vui.fromSnap(s)?.bridge.ports || [], left = new Set(shown);
			const take = (test) => shown.filter((c) => left.has(c) && test(c) && left.delete(c)).map((c) => this.clientNode(c));

			kids = [
				...s.ports.filter((p) => p.up && !((p.role == 'wan' || p.device == s.uplink?.port) && !members.includes(p.device))).map((p) => ({
					id: `port:${p.device}`, glyph: 'i-ethernet-port', label: p.label, sub: data.linkSpeed(p.speed) || '', size: SIZE.small, href: this.portUrl(p.device), kids: take((c) => c.port == p.device) })),
				...s.radios.filter((r) => !r.disabled).map((r) => ({
					id: `radio:${r.name}`, glyph: 'i-wifi', label: r.band, sub: `${_('Ch.')} ${r.channel ?? '?'}`, size: SIZE.small, href: L.url('admin/settings/wifi'), line: 'wifi', kids: take((c) => c.wireless?.iface.radio === r) }))
			];
			kids.push(...take(() => true));
		}
		else
			kids = shown.map((c) => this.clientNode(c));

		const lan = s.lan?.['ipv4-address']?.[0]?.address;
		const self = { id: 'self', glyph: 'd-gateway', label: b.hostname || '?', sub: [ o.ip ? lan : '', this.passed() ].filter(Boolean).join(' · '), size: SIZE.self, href: `${L.url('admin/devices')}#device=self`, self: true, kids };
		const up = above ? { ...this.clientNode(above), kids: [ self ] } : null;
		const w = this.top(), isp = w && wans.isp(w, this), many = passed ? [] : wans.connections(s);

		Object.assign(up || self, { link: (o.speed ? this.way() : []).join(' · '), rate: o.traffic });

		return { id: 'net', glyph: 'd-cloud', label: isp?.name || _('Internet'), img: data.ispLogo(isp?.asn), sub: '', over: many.length > 1 ? _('Multiple WANs') : '', tip: many.length < 2 ? '' : many.map((x) => `${wans.name(x, this)}: ${x.up ? _('Connected') : _('Disconnected')}`).join('\n'), size: SIZE.net, href: L.url('admin/settings/internet'), kids: [ up || self ] };
	},

	/* Show Internet Traffic: the live rate of the line, or of the port the router above is on */
	traffic() {
		if (this.counting)
			return;

		const s = this.snap, dev = (s.uplink?.kind == 'lan' && s.clients.find((c) => c.gateway)?.port) || data.trafficDevice(s)?.name;
		const say = (t) => { this.rate = t; if (this.rateEl) this.rateEl.textContent = t; };

		this.counting = true;
		if (!dev)
			return say(_('Traffic unavailable'));
		data.liveCounters([ dev ], (m, r) => { if (r?.[dev] && this.opts.traffic) say(`↓ ${data.fmtRate(r[dev][0])} ↑ ${data.fmtRate(r[dev][1])}`); });
	},

	/* leaves get a place each, parents stand over the middle of their children */
	layout(n, y, x0) {
		const kids = this.folded[n.id] ? [] : n.kids;

		n.y = y;
		n.shown = kids;
		this.low = Math.max(this.low, y);
		if (!kids.length) {
			n.x = x0 + PLACE / 2;
			return x0 + PLACE;
		}

		let x = x0;

		kids.forEach((k) => { x = this.layout(k, y + (n.id == 'net' ? FIRST : LEVEL), x); });
		n.x = (kids[0].x + kids[kids.length - 1].x) / 2;

		return x;
	},

	/* -- the picture -- */

	draw() {
		const model = this.mode == 'infra' ? this.cards() : this.tree();
		const key = JSON.stringify([ this.mode, this.folded, model ]);

		if (key != this.key) {
			this.key = key;
			this.mode == 'infra' ? this.drawCards(model) : this.drawTree(model);
			this.mark();
			/* more or fewer of them: in the middle again, until somebody moved the map */
			const size = `${this.box.w} ${this.box.h}`;

			if (size != this.size && !this.moved) this.fit();
			this.size = size;
		}
		this.apply();
	},

	/* this router's panel, which comes when somebody opens it */
	openRouter() {
		return (this.coming ??= L.require('cortex.devicepanel').then((m) => this.router = new m.DevicePanel({ know: () => this, online: () => true, closed: () => {} })))
			.then((p) => { this.door.close(); p.open(); });
	},

	link(ev, n) {
		if (!n.mac && !n.self || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.button)
			return;
		ev.preventDefault();
		n.self ? this.openRouter() : this.door.select(n.mac);
	},

	drawTree(root) {
		const lines = el('g', { 'class': 'u-topo-links' }), nodes = el('g');

		this.low = 0;
		const width = this.layout(root, 0, 0);

		const walk = (n, path) => {
			const own = [ ...path, n.id ], id = own.join(' ');
			const a = el(n.href ? 'a' : 'g', { 'class': `u-tnode${n.off ? ' off' : ''}`, 'data-path': id, ...(n.mac ? { 'data-mac': n.mac } : {}) }, [
				el('title', {}, [ document.createTextNode(n.tip || [ n.label, n.sub, n.off ? _('Offline') : '' ].filter(Boolean).join(' · ')) ]),
				n.mac ? el('circle', { 'class': 'u-tnode-sel', 'cx': n.x, 'cy': n.y, 'r': 42 }) : null,
				el('rect', { 'class': 'u-tnode-hit', 'x': n.x - PLACE / 2 + 8, 'y': n.y - n.size / 2 - 4, 'width': PLACE - 16, 'height': n.size / 2 + NAME + (n.sub ? 24 : 10), 'rx': 6 }),
				...picture(n.img, n.glyph, n.x, n.y, n.size)
			]);

			if (n.href) a.setAttribute('href', n.href);
			a.addEventListener('click', (ev) => this.link(ev, n));
			if (n.over) a.append(glyph('i-globe', n.x - 38, n.y - 48, 10, 'u-tnode-g'), text(n.x + 6, n.y - 44, 'u-tnode-l', n.over));

			const t = text(n.x, n.y + NAME, 'u-tnode-l', short(n.label, n.end ? TEXT - 6 : TEXT));

			if (n.end) {
				const e = el('tspan', { 'class': 'u-tnode-e', 'dx': 4 });

				e.textContent = n.end;
				t.appendChild(e);
			}
			a.appendChild(t);
			if (n.sub) a.appendChild(text(n.x, n.y + NAME + 14, 'u-tnode-s', short(n.sub, 64)));
			nodes.appendChild(a);

			if (!n.kids.length)
				return;

			const top = n.y + NAME + (n.sub ? 21 : 7), folded = !!this.folded[n.id], many = n.id != 'net';

			if (folded) lines.appendChild(el('path', { 'd': `M${n.x},${top}V${n.y + DOT}`, 'data-to': id }));
			/* a wired line to the dot; WiFi leaves it there, under the wired ones */
			const wired = n.shown.some((k) => !k.line);

			n.shown.slice().sort((a, b) => !a.line - !b.line).forEach((k) => {
				const from = wired && k.line ? n.y + BEND - ROUND : top, d = k.x - n.x, r = Math.sign(d) * ROUND, y = n.y + BEND, end = k.y - k.size / 2 - 6;

				lines.appendChild(el('path', { 'class': k.line || '', 'data-to': [ ...own, k.id ].join(' '),
					'd': d ? `M${n.x},${from}V${y - ROUND}Q${n.x},${y} ${n.x + r},${y}H${k.x - r}Q${k.x},${y} ${k.x},${y + ROUND}V${end}` : `M${n.x},${from}V${end}` }));
				if (k.link) nodes.appendChild(text(k.x + 8, (from + end) / 2 + (k.rate ? -3 : 4), 'u-tnode-s u-tlink-l', k.link));
				if (k.rate) nodes.appendChild(this.rateEl = text(k.x + 8, (from + end) / 2 + (k.link ? 11 : 4), 'u-tnode-s u-tlink-l', this.rate || _('Measuring…')));
				walk(k, own);
			});
			if (!many)
				return;

			/* the dot folds or unfolds the branch */
			const j = el('g', { 'class': 'u-junc', 'role': 'button', 'tabindex': '0', 'data-branch': n.id, 'aria-expanded': String(!folded), 'aria-label': (folded ? _('Expand %s') : _('Collapse %s')).format(n.label) }, [
				el('circle', { 'cx': n.x, 'cy': n.y + DOT, 'r': 10 }),
				folded ? text(n.x, n.y + DOT + 4, '', `+${n.kids.length}`) : el('path', { 'd': `M${n.x - 4},${n.y + DOT}h8` })
			]);
			const toggle = (byKeyboard) => {
				if (folded) delete this.folded[n.id]; else this.folded[n.id] = true;
				cui.store('cortex.topo.folded', this.folded);
				this.draw();
				this.drawSide();
				if (byKeyboard)
					this.layer.querySelector(`[data-branch="${CSS.escape(n.id)}"]`)?.focus();
			};

			j.addEventListener('click', () => toggle(false));
			j.addEventListener('keydown', (ev) => {
				if (ev.key === 'Enter' || ev.key === ' ') {
					ev.preventDefault();
					toggle(true);
				}
			});
			nodes.appendChild(j);
		};

		walk(root, []);
		dom.content(this.layer, [ lines, nodes ]);
		this.box = { x: 0, y: -60, w: width, h: this.low + 60 + NAME + 30, max: 1 };
	},

	/* the chosen client, and with the spotlight on only its way to the Internet */
	mark() {
		const sel = this.chosen && this.layer.querySelector(`[data-mac="${CSS.escape(this.chosen)}"]`), way = sel?.dataset.path;

		this.layer.querySelectorAll('.u-tnode').forEach((n) => n.classList.toggle('sel', n === sel));
		this.layer.querySelectorAll('[data-path], [data-to]').forEach((n) => {
			const p = n.dataset.path ?? n.dataset.to;

			n.classList.toggle('dim', !!way && this.opts.spot && !`${way} `.startsWith(`${p} `));
		});
	},

	/* Infrastructure: { up: [ { title, sub, state, tone, ip, img, chip } ], self, down: [ { c, chip } ] } */
	cards() {
		const s = this.snap, gw = s.clients.find((c) => c.gateway), passed = s.bridge || s.passthrough;
		const port = (dev) => s.ports.find((p) => p.device == dev);
		const chip = (dev, icon) => { const p = port(dev); return dev ? { label: p?.label ?? data.portLabel(dev), tone: p ? data.portTone(p) : 'ge', icon, href: p ? this.portUrl(dev) : L.url('admin/settings/internet'), speed: p?.up ? data.linkSpeed(p.speed) : '' } : null; };
		const device = (c) => ({ title: c.display, sub: [ c.model || c.dev?.name || data.kindName(c.kind), c.ip ].filter(Boolean).join(' · '), kind: c.kind, img: data.devImage(c.dev, 64)?.src, href: `#client=${c.mac}`, mac: c.mac,
			state: c.online ? _('Online') : _('Offline'), tone: c.online ? 'ok' : '', wifi: !!c.wireless, chip: c.wireless ? { label: onBand(c) || _('WiFi'), tone: 'ge', icon: 'i-wifi', href: L.url('admin/settings/wifi'), speed: c.tech } : chip(c.port, 'i-ethernet-port') });
		const up = wans.connections(s).filter((w) => !(passed && !w.passed && wans.isUplink(w, s) && s.uplink.kind == 'lan')).map((w) => {
			const isp = wans.isp(w, this), lan = wans.isUplink(w, s) && s.uplink.kind == 'lan', u = wans.isUplink(w, s) ? s.uplink : null;
			const dev = lan ? gw?.port : u?.port ?? (w.device || '').split('.')[0];

			if (lan && gw) return device(gw);
			return { title: wans.name(w, this), sub: w.passed ? _('Passed on to %s').format(data.portLabel(w.passed.port ?? w.passed.lan?.[0])) : isp ? u ? wans.upName(u) : data.netLabel(w.interface) : '', ip: w['ipv4-address']?.[0]?.address || w['ipv6-address']?.[0]?.address || '',
				img: data.ispLogo(isp?.asn), kind: 'cloud', state: w.up ? _('Connected') : _('Disconnected'), tone: w.up ? 'ok' : 'bad', href: L.url('admin/settings/internet'), chip: chip(dev, 'i-globe') };
		});

		return { up, self: { title: s.board?.hostname || '?', load: this.load1(), mem: this.memory() }, extra: this.opts.extra,
			down: s.clients.filter((c) => NETWORK.includes(c.kind) && c.online && (passed || c != gw)).map(device) };
	},

	drawCards(m) {
		const lines = el('g', { 'class': 'u-topo-links' }), nodes = el('g'), C = CARD;
		const wide = (n) => n * C.w + (n - 1) * C.gap, W = Math.max(wide(1), wide(m.up.length), wide(m.down.length)), mid = W / 2;
		const card = (x, y, c, right) => {
			const a = el(c.href ? 'a' : 'g', { 'class': 'u-tcard' }, [
				el('title', {}, [ document.createTextNode([ c.title, c.sub ].filter(Boolean).join(' · ')) ]),
				el('rect', { 'class': 'u-tcard-b', 'x': x + .5, 'y': y + .5, 'width': C.w - 1, 'height': C.h - 1, 'rx': 8 }),
				...picture(c.img, `d-${c.kind}`, x + 19, y + C.h / 2, 20),
				text(x + 33, y + (c.sub ? 19 : 28), 'u-tcard-t', short(c.title, 20)),
				c.sub ? text(x + 33, y + 37, 'u-tcard-s', short(c.sub, c.ip ? 18 : 32)) : null,
				...right
			]);

			if (c.href) a.setAttribute('href', c.href);
			a.addEventListener('click', (ev) => this.link(ev, c));
			nodes.appendChild(a);
		};
		const chips = (list, y, below) => {
			const ws = list.map((c) => c.chip ? 34 + c.chip.label.length * 6.2 : 0), total = ws.reduce((a, b) => a + b + 8, -8);
			let x = mid - total / 2;

			return list.map((c, i) => {
				if (!c.chip) return mid;

				const at = x + ws[i] / 2;

				nodes.appendChild(el('a', { 'class': 'u-tchip', 'href': c.chip.href }, [
					el('rect', { 'class': 'u-tcard-b', 'x': x + .5, 'y': y + .5, 'width': ws[i] - 1, 'height': C.chip - 1, 'rx': 4 }),
					el('rect', { 'class': `u-tchip-i ${c.chip.tone}`, 'x': x + 4, 'y': y + 3, 'width': 20, 'height': 20, 'rx': 4 }),
					glyph(c.chip.icon, x + 14, y + 13, 14, 'u-tchip-g'),
					text(x + 29, y + 17, 'u-tcard-n', c.chip.label)
				]));
				if (m.extra && c.chip.speed)
					nodes.appendChild(text(at + 6, below ? y + C.chip + 16 : y - 8, 'u-tnode-s u-tlink-l', c.chip.speed));
				x += ws[i] + 8;
				return at;
			});
		};
		const curve = (x1, y1, x2, y2, cls) => lines.appendChild(el('path', { 'class': cls || '', 'd': x1 == x2 ? `M${x1},${y1}V${y2}` : `M${x1},${y1}C${x1},${(y1 + y2) / 2} ${x2},${(y1 + y2) / 2} ${x2},${y2}` }));
		const row = (list, y) => list.map((c, i) => {
			const x = mid - wide(list.length) / 2 + i * (C.w + C.gap);

			card(x, y, c, [ text(x + C.w - 9, y + (c.ip ? 19 : 28), `u-tcard-r u-${c.tone}`, c.sub && !c.ip && c.sub.length > 24 ? '' : c.state), c.ip ? text(x + C.w - 9, y + 37, 'u-tcard-r', short(c.ip, 20)) : null ]);
			return x + C.w / 2;
		});
		const Y = m.up.length ? C.h + C.link : 0, top = Y + C.chip + 4, low = top + C.h;
		const ups = row(m.up, 0), from = chips(m.up, Y);

		ups.forEach((x, i) => curve(x, C.h, from[i], Y, m.up[i].wifi ? 'wifi' : ''));
		card(mid - C.w / 2, top, { ...m.self, kind: 'gateway', self: true, href: `${L.url('admin/devices')}#device=self` }, [ [ m.self.load, 'i-cpu', 19 ], [ m.self.mem, 'i-memory-stick', 37 ] ].flatMap(([ v, icon, y ]) =>
			v ? [ text(mid + C.w / 2 - 25, top + y, 'u-tcard-r', v), glyph(icon, mid + C.w / 2 - 16, top + y - 4, 12, 'u-tcard-g') ] : []));
		if (m.down.length) {
			const at = chips(m.down, low + 4, true), y = low + 4 + C.chip + C.link;

			row(m.down, y).forEach((x, i) => curve(at[i], low + 4 + C.chip, x, y, m.down[i].wifi ? 'wifi' : ''));
		}
		dom.content(this.layer, [ lines, nodes ]);
		this.box = { x: 0, y: 0, w: W, h: m.down.length ? low + 4 + C.chip + C.link + C.h : low, max: 2.5 };
	},

	/* -- where it stands -- */

	/* fill the window below whatever banners sit above the canvas */
	size_() {
		const top = this.canvas.getBoundingClientRect().top + window.scrollY;

		if (top > 0)
			this.canvas.style.height = `${Math.max(360, window.innerHeight - top - 12)}px`;
	},

	apply() {
		const v = this.view;

		this.layer.setAttribute('transform', `translate(${v.x.toFixed(1)},${v.y.toFixed(1)}) scale(${v.k.toFixed(3)})`);
	},

	fit() {
		this.moved = false;
		const r = this.canvas.getBoundingClientRect(), b = this.box;

		if (!r.width)
			return;

		this.center(Math.max(0.65, Math.min(b.max, (r.width - 48) / b.w, (r.height - 48) / b.h)));
	},

	center(k) {
		const r = this.canvas.getBoundingClientRect(), b = this.box;

		this.view = { k, x: (r.width - b.w * k) / 2 - b.x * k, y: Math.max(24, (r.height - b.h * k) / 2) - b.y * k };
		this.apply();
	},

	zoom(f, cx, cy) {
		const r = this.canvas.getBoundingClientRect(), v = this.view, k = Math.max(0.3, Math.min(3, v.k * f));

		cx = cx ?? r.width / 2;
		cy = cy ?? r.height / 2;
		this.view = { k, x: cx - (cx - v.x) * k / v.k, y: cy - (cy - v.y) * k / v.k };
		this.moved = true;
		this.apply();
	},

	bindPan() {
		let drag = null;

		this.svg.addEventListener('pointerdown', (ev) => {
			/* Navigation Mode: the pointer selects, the hand pans */
			if (ev.target.closest('a, .u-junc') || this.opts.mode == 'pointer')
				return;

			drag = { x: ev.clientX, y: ev.clientY, vx: this.view.x, vy: this.view.y };
			this.svg.setPointerCapture(ev.pointerId);
			this.svg.classList.add('grab');
		});
		this.svg.addEventListener('pointermove', (ev) => {
			if (!drag)
				return;

			this.view.x = drag.vx + ev.clientX - drag.x;
			this.view.y = drag.vy + ev.clientY - drag.y;
			this.moved = true;
			this.apply();
		});
		for (const event of [ 'pointerup', 'pointercancel', 'lostpointercapture' ])
			this.svg.addEventListener(event, () => { drag = null; this.svg.classList.remove('grab'); });
		this.svg.addEventListener('wheel', (ev) => {
			const r = this.canvas.getBoundingClientRect();

			ev.preventDefault();
			this.zoom(ev.deltaY < 0 ? 1.1 : 0.9, ev.clientX - r.left, ev.clientY - r.top);
		}, { passive: false });
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
