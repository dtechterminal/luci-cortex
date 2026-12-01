'use strict';
'require view';
'require dom';
'require cortex.data as data';
'require cortex.ui as cui';

/*
 * Cortex topology: a top-down tree, internet -> upstream gateway -> this
 * router -> ports and radios -> clients, drawn as SVG with junction dots
 * that fold a branch, and pan/zoom. Licensed to the public under the
 * Apache License 2.0.
 */

const LEAF_W = 132;
const LEVEL_H = 150;
const G = 36;

function sprite(name) {
	return `${L.env.resource.replace(/\/resources\/?$/, '/cortex')}/icons.svg?v=${L.env.resource_version}#${name}`;
}

return view.extend({
	load() {
		return Promise.all([ data.useStyles(), data.load() ]).then((r) => r[1]);
	},

	render(snap) {
		this.snap = snap;
		this.folded = cui.store('cortex.topo.folded') || {};
		this.opts = Object.assign({ clients: true, idle: false, ip: true, speed: true }, cui.store('cortex.topo.opts') || {});
		this.view = { x: 0, y: 0, k: 1 };

		this.svg = cui.svgEl('svg', { 'class': 'u-topo-svg', 'role': 'group', 'aria-label': _('Network topology') });
		this.layer = cui.svgEl('g');
		this.svg.appendChild(this.layer);

		const set = (k, v) => { this.opts[k] = v; cui.store('cortex.topo.opts', this.opts); this.draw(); };

		const phonebar = cui.side([
			cui.toggle(_('Client Devices'), this.opts.clients, (v) => set('clients', v)),
			cui.toggle(_('Unused Ports'), this.opts.idle, (v) => set('idle', v)),
			cui.group('topo.labels', _('Labels'), [
				cui.check(_('IP Address'), null, this.opts.ip, (v) => set('ip', v)),
				cui.check(_('Link Speed'), null, this.opts.speed, (v) => set('speed', v))
			]),
			cui.links([ [ _('Expand All'), () => { this.folded = {}; cui.store('cortex.topo.folded', {}); this.draw(); } ] ])
		]);

		this.canvas = E('div', { 'class': 'u-topo' }, [
			this.svg,
			E('div', { 'class': 'u-zoom' }, [
				E('button', { 'type': 'button', 'aria-label': _('Fit'), 'data-tip': _('Fit'), 'click': () => this.fit() }, [ cui.icon('scan') ]),
				E('button', { 'type': 'button', 'aria-label': _('Zoom in'), 'click': () => this.zoom(1.25) }, [ cui.icon('plus') ]),
				E('button', { 'type': 'button', 'aria-label': _('Zoom out'), 'click': () => this.zoom(0.8) }, [ E('span', {}, [ '−' ]) ]),
				E('button', { 'type': 'button', 'aria-label': _('Recenter'), 'data-tip': _('Recenter'), 'click': () => this.center(this.view.k) }, [ cui.icon('pin') ]),
				E('button', { 'type': 'button', 'aria-label': _('Reset view'), 'data-tip': _('Reset view'), 'click': () => this.center(1) }, [ cui.icon('rotate-ccw') ])
			])
		]);

		this.bindPan();

		const root = E('div', { 'class': 'u-topo-page' }, [ phonebar, this.canvas ]);

		this.draw();
		window.setTimeout(() => { this.size_(); this.fit(); }, 0);
		window.addEventListener('resize', () => this.size_());

		data.poll(() => data.load().then((s) => { this.snap = s; this.draw(); }), 15);

		return root;
	},

	/* Tree model: { id, kind, glyph, label, sub, href, link, children } */
	tree() {
		const s = this.snap;
		const b = s.board || {};
		const gw = s.clients.filter((c) => c.gateway)[0];
		const lanIp = s.lan ? (s.lan['ipv4-address'] || [])[0]?.address : null;
		const o = this.opts;
		const sp = (p) => p.up ? (p.speed >= 1000 ? (p.speed == 1000 ? 'GbE' : `${p.speed / 1000} GbE`) : p.speed == 100 ? 'FE' : `${p.speed} M`) : '';
		const client = (c) => ({
			id: c.mac, glyph: `d-${c.kind}`, label: c.display, sub: o.ip && c.ip != c.display ? c.ip : '',
			href: L.url('admin/clients') + `#client=${c.mac}`, off: !c.online
		});

		const ports = s.ports.filter((p) => o.idle || p.up).map((p) => ({
			id: `port:${p.device}`, glyph: 'i-ethernet-port', label: p.label, sub: o.speed ? sp(p) : '', small: true,
			href: L.url('admin/ports') + `#port=${p.device}`, off: !p.up,
			children: o.clients ? p.clients.filter((c) => !c.gateway).map(client) : []
		}));

		const radios = s.radios.filter((r) => o.idle || !r.disabled).map((r) => ({
			id: `radio:${r.name}`, glyph: r.disabled ? 'i-wifi-off' : 'i-wifi', label: r.band, sub: r.disabled ? _('Disabled') : `${_('Ch.')} ${r.channel ?? '?'}`, small: true,
			href: L.url('admin/network/wireless'), off: r.disabled,
			children: o.clients ? s.clients.filter((c) => c.wireless && c.wireless.iface.radio === r).map(client) : []
		}));

		/* Wired clients the bridge has not placed on a port. */
		const loose = o.clients ? s.clients.filter((c) => !c.gateway && !c.wireless && !c.port && c.online).map(client) : [];

		const self = {
			id: 'self', glyph: 'd-gateway', label: b.hostname || '?', sub: o.ip ? (lanIp || '') : '', big: true,
			href: L.url('admin/devices') + '#device=self',
			children: ports.concat(radios, loose)
		};

		const up = gw ? {
			id: 'gw', glyph: 'd-router', label: gw.display, sub: _('Upstream gateway'),
			href: L.url('admin/clients') + `#client=${gw.mac}`,
			link: o.speed ? [ gw.via, gw.tech ].filter(Boolean).join(' · ') : '',
			children: [ self ]
		} : null;

		return { id: 'net', glyph: 'd-cloud', label: _('Internet'), sub: s.wans.length ? '' : _('via LAN gateway'), children: [ up || self ] };
	},

	/* Tidy layout: leaves get equal slots, parents centre over children. */
	layout(node, depth, x0) {
		const kids = this.folded[node.id] ? [] : (node.children || []);

		node.depth = depth;
		node.shown = kids;

		if (!kids.length) {
			node.x = x0 + LEAF_W / 2;
			return x0 + LEAF_W;
		}

		let x = x0;
		kids.forEach((k) => { x = this.layout(k, depth + 1, x); });
		node.x = (kids[0].x + kids[kids.length - 1].x) / 2;

		return x;
	},

	draw() {
		const root = this.tree();
		const width = this.layout(root, 0, 0);
		const g = this.layer;
		const el = cui.svgEl;
		const links = el('g', { 'class': 'u-topo-links' });
		const nodes = el('g');

		this.size = [ width, 0 ];

		const walk = (n) => {
			const y = n.depth * LEVEL_H;
			const gs = n.big ? 48 : n.small ? 28 : G;
			const a = el(n.href ? 'a' : 'g', { 'class': `u-tnode${n.off ? ' off' : ''}` });
			if (n.href)
				a.setAttribute('href', n.href);
			const title = el('title');
			title.textContent = [ n.label, n.sub, n.off ? _('Unavailable') : '' ].filter(Boolean).join(' · ');
			a.appendChild(title);
			const icon = el('svg', { 'class': 'cx-icon u-tnode-g', 'x': n.x - gs / 2, 'y': y + (G - gs) / 2, 'width': gs, 'height': gs, 'viewBox': '0 0 24 24' });

			icon.appendChild(el('use', { 'href': sprite(n.glyph) }));
			a.appendChild(el('rect', { 'class': 'u-tnode-hit', 'x': n.x - LEAF_W / 2 + 8, 'y': y - 4, 'width': LEAF_W - 16, 'height': G + 40, 'rx': 6 }));
			a.appendChild(icon);
			if (n.off)
				a.appendChild(el('circle', { 'class': 'u-tnode-unavailable', 'cx': n.x + gs / 2, 'cy': y + (G - gs) / 2 + 3, 'r': 4 }));

			const t = el('text', { 'x': n.x, 'y': y + G + 16, 'class': 'u-tnode-l' });
			t.textContent = String(n.label).length > 20 ? `${String(n.label).slice(0, 19)}…` : n.label;
			a.appendChild(t);

			if (n.sub) {
				const st = el('text', { 'x': n.x, 'y': y + G + 30, 'class': 'u-tnode-s' });
				st.textContent = n.sub;
				a.appendChild(st);
			}

			nodes.appendChild(a);

			const all = n.children || [];

			if (!all.length)
				return;

			const jy = y + G + 48;
			const by = (n.depth + 1) * LEVEL_H - 8;

			links.appendChild(el('path', { 'd': `M${n.x},${y + G + (n.sub ? 36 : 22)}V${jy}` }));

			n.shown.forEach((k) => {
				links.appendChild(el('path', { 'd': `M${n.x},${jy}H${k.x}V${by}` }));

				if (k.link) {
					const lt = el('text', { 'x': k.x + 6, 'y': (jy + by) / 2 + 10, 'class': 'u-tnode-s u-tlink-l' });
					lt.textContent = k.link;
					nodes.appendChild(lt);
				}

				walk(k);
			});

			/* Junction: folds or unfolds the branch. */
			const folded = !!this.folded[n.id];
			const j = el('g', { 'class': 'u-junc', 'role': 'button', 'tabindex': '0', 'data-branch': n.id,
				'aria-expanded': String(!folded), 'aria-label': (folded ? _('Expand %s') : _('Collapse %s')).format(n.label) });
			const txt = el('text', { 'x': n.x, 'y': jy + 4 });

			j.appendChild(el('circle', { 'cx': n.x, 'cy': jy, 'r': 10 }));
			txt.textContent = folded ? `+${all.length}` : '−';
			j.appendChild(txt);
			const toggle = (byKeyboard) => {
				if (folded) delete this.folded[n.id]; else this.folded[n.id] = true;
				cui.store('cortex.topo.folded', this.folded);
				this.draw();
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

		walk(root);
		dom.content(g, [ links, nodes ]);

		const depth = (n) => 1 + Math.max(0, ...(n.shown || []).map(depth));
		this.size[1] = depth(root) * LEVEL_H;
		this.apply();
	},

	/* Fill the window below whatever banners sit above the canvas. */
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
		const r = this.canvas.getBoundingClientRect();
		const [ w, h ] = this.size;

		if (!r.width)
			return;

		this.center(Math.max(0.4, Math.min(1.2, (r.width - 48) / w, (r.height - 48) / h)));
	},

	center(k) {
		const r = this.canvas.getBoundingClientRect();
		const [ w, h ] = this.size;
		this.view = { k: k, x: (r.width - w * k) / 2, y: Math.max(24, (r.height - h * k) / 2) };
		this.apply();
	},

	zoom(f, cx, cy) {
		const r = this.canvas.getBoundingClientRect();
		const v = this.view;
		const k = Math.max(0.3, Math.min(3, v.k * f));

		cx = cx ?? r.width / 2;
		cy = cy ?? r.height / 2;
		this.view = { k: k, x: cx - (cx - v.x) * k / v.k, y: cy - (cy - v.y) * k / v.k };
		this.apply();
	},

	bindPan() {
		let drag = null;

		this.svg.addEventListener('pointerdown', (ev) => {
			if (ev.target.closest('a, .u-junc'))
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
