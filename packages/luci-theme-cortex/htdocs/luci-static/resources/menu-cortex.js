'use strict';
'require baseclass';
'require dom';
'require ui';
'require rpc';
'require poll';

/*
 * Cortex theme navigation: the icon rail (Cortex views, Settings, Logs),
 * the settings navigation that groups every other LuCI page, capsule tabs
 * for the third menu level, the user menu and the phone side sheet.
 * Licensed to the public under the Apache License 2.0.
 */

/* [ menu node under admin, icon, label, group ]. The 10.6 classic rail
   order: Dashboard, Topology, Devices, Client Devices, Ports, AirView,
   Insights, Admins, then Settings and Logs below the divider. AirView and
   Admins open the router's real counterparts (see RAIL_ALIAS). */
const RAIL = [
	[ 'dashboard', 'gauge', _('Dashboard'), 0 ],
	[ 'topology', 'waypoints', _('Topology'), 0 ],
	[ 'devices', 'router', _('Devices'), 0 ],
	[ 'clients', 'monitor-smartphone', _('Client Devices'), 0 ],
	[ 'ports', 'ethernet-port', _('Ports'), 0 ],
	[ 'radios', 'radio-tower', _('Radios'), 0 ],
	[ 'insights', 'chart-column', _('Insights'), 0 ],
	[ 'admins', 'users-round', _('Admins'), 0 ],
	[ 'settings', 'settings', _('Settings'), 1 ],
	[ 'status/logs', 'scroll-text', _('Logs'), 1 ]
];

/* Rail slots without a Cortex view of their own: the first installed page
   wins. Admins is the local administrator account. */
const RAIL_ALIAS = {
	admins: [ 'settings/management#password', 'system/admin' ]
};

/* Cortex views that need a page of their own: the setup wizard, and the
   web phone (a call must not outlive its page) */
const PAGE_LOAD = { 'cortex/setup': 1, 'cortex/webphone': 1 };
/* a tab open this long (ms) loads the next page: the packages may have been
   updated, and old and new modules do not mix */
const PAGE_AGE = 1800000;
/* views whose modules have been asked for */
const WARM = {};

/* Nodes that are not settings pages. */
const NOT_SETTINGS = { dashboard: 1, topology: 1, devices: 1, clients: 1, ports: 1, radios: 1, insights: 1, logout: 1, 'status/logs': 1 };

/*
 * Settings groups. A page goes to the first group listing its exact path
 * ("cat/page"); failing that, to the first group listing its category
 * ("cat"); failing that, to Other, so no installed page is ever hidden.
 */
const GROUPS = [
	[ 'overview', 'layout-grid', _('Overview'), [ 'status/overview' ] ],
	[ 'wifi', 'wifi', _('WiFi'), [ 'network/wireless', 'status/channel_analysis' ] ],
	[ 'networks', 'network', _('Networks'), [ 'network/network', 'network/switch-vlan', 'network/switch', 'network/dhcp', 'network/dns', 'network/routes', 'network' ] ],
	[ 'internet', 'globe', _('Internet'), [ 'network/diagnostics', 'services/ddns' ] ],
	[ 'vpn', 'lock', _('VPN'), [ 'status/wireguard', 'vpn' ] ],
	[ 'security', 'shield', _('Security'), [ 'network/firewall', 'services/adblock-fast', 'services/adblock', 'services/banip' ] ],
	[ 'traffic', 'chart-line', _('Traffic'), [ 'network/sqm', 'services/nlbw', 'status/realtime', 'statistics' ] ],
	[ 'services', 'layers', _('Services'), [ 'services' ] ],
	[ 'system', 'server-cog', _('System'), [ 'system' ] ],
	[ 'status', 'activity', _('Status'), [ 'status' ] ],
	[ 'other', 'puzzle', _('Other'), [] ]
];

/* A divider follows these groups. */
const SEP_AFTER = { overview: 1, traffic: 1 };

/* Native settings pages (luci-app-cortex, admin/settings/*). When they
   exist, every other page moves under "Advanced (LuCI)". The 11.1 sidebar:
   Overview | WiFi, Networks, Internet, VPN, CyberSecure | Policy Engine
   (collapsible) | the router's model: Updates, Management, Phone. A page
   not listed here joins the second section in its menu order; a page with
   pages of its own is a collapsible parent, except in the device section,
   where its pages (Hardware extensions › Phone) are listed directly. */
const NATIVE_SECTION = { overview: 0, policy: 2, updates: 3, management: 3, hardware: 3, webphone: 3 };
/* a page of ours outside admin/settings -> the one it is listed with, where there is one */
const BESIDE = { webphone: 'settings/hardware/phone' };
const NATIVE_ICON = { overview: 'binoculars', wifi: 'wifi', networks: 'network', internet: 'globe', vpn: 'monitor-check', cybersecure: 'shield', storage: 'plug',
	policy: 'list', zones: 'grid-2x2', objects: 'box', table: 'list-checks', routing: 'route',
	updates: 'hard-drive-download', management: 'server-cog', phone: 'phone', webphone: 'phone-call' };
const MODEL = 'cortex.model';

function media() {
	return document.body.getAttribute('data-media') || '';
}

function icon(name, cls) {
	const ns = 'http://www.w3.org/2000/svg';
	const svg = document.createElementNS(ns, 'svg');
	const use = document.createElementNS(ns, 'use');

	svg.setAttribute('class', cls || 'cx-icon');
	svg.setAttribute('aria-hidden', 'true');
	use.setAttribute('href', `${media()}/icons.svg?v=${L.env.resource_version}#i-${name}`);
	svg.appendChild(use);

	return svg;
}

function byId(id) {
	return document.getElementById(id);
}

/* the setup wizard's first-run marker (luci-app-cortex, rpcd cortex.setup) */
const callSetupStatus = rpc.declare({ object: 'cortex.setup', method: 'status', expect: { '': {} } });
const callBoard = rpc.declare({ object: 'system', method: 'board', expect: { '': {} } });

function store(k, v) {
	try {
		if (v === undefined)
			return localStorage.getItem(k);
		localStorage.setItem(k, v);
	}
	catch (e) {}
	return null;
}

/* the device section's heading: the board model without its vendor
   ("Nokia G-2425G" -> "G-2425G"), as 11.1 shows "UDM SE" */
function modelName(m) {
	const w = String(m || '').trim().split(/\s+/);

	return w.length > 1 ? w.slice(1).join(' ') : w[0] || '';
}
const SETUP_SEEN = 'cortex.setup.checked';

return baseclass.extend({
	__init__() {
		this.bindChrome();
		this.quietApply();
		/* what the browser would have blocked on this page (header.ut) */
		const blocked = window.cxBlocked;
		if (blocked) {
			blocked.told = () => L.require('cortex.pagereports').then((r) => r.start(blocked)).catch(() => {});
			if (blocked.length) blocked.told();
		}
		const menu = ui.menu.load().then((tree) => { this.render(tree); return tree; });

		/* luci-app-cortex; without it every page is loaded */
		L.require('cortex.net').then((net) => {
			menu.then((tree) => {
				this.follow(tree, net);
				return this.setupGate(tree);
			/* firmware update popup (cortex-update) once the page has its data;
			   never over the setup wizard or while moving to it */
			}).then((wizard) => wizard ? null : net.idle(() => L.require('cortex.update').then((u) => u.popup()))).catch(() => {});
		}).catch(() => {});
	},

	/* the menu node of an address when it is a Cortex view that can follow
	   another one without a page load: { node, path (aliases resolved), asked } */
	viewAt(tree, url) {
		const base = L.env.scriptname;
		const asked = url.pathname.indexOf(`${base}/admin/`) == 0 ? url.pathname.slice(base.length + 1).split('/').filter(Boolean) : null;
		const at = (p) => p.reduce((n, k) => n?.children?.[k], tree);

		if (!asked || url.origin != location.origin || url.search)
			return null;

		let path = asked, node = at(path);

		for (let i = 0; i < 4 && node && node.action?.type != 'view'; i++) {
			path = node.action?.type == 'alias' ? node.action.path.split('/') :
				node.action?.type == 'firstchild' ? path.concat(ui.menu.getChildren(node)[0]?.name ?? '') : [];
			node = path.length ? at(path) : null;
		}

		return node?.satisfied && /^cortex\//.test(node.action?.path) && !PAGE_LOAD[node.action.path] ? { node, path, asked } : null;
	},

	/*
	 * From one Cortex view to another without loading a page: the frame,
	 * the modules and the last answers stay (cortex/net.js), only the view
	 * is replaced. The browser's navigation events cover links, addresses
	 * set by a view, back and forward. Everything else (LuCI's own pages,
	 * the wizard, the web phone, a reload, the page shown now, a tab older
	 * than PAGE_AGE, browsers without navigation events) is a normal page load.
	 */
	follow(tree, net) {
		const nav = window.navigation;
		const main = byId('u-main');
		const scrolls = new Map();

		/* fetch what a view needs when the pointer or a finger is on its link */
		const warm = (ev) => {
			const a = ev.target.closest?.('a[href]');
			const to = a && this.viewAt(tree, new URL(a.href, location.href));

			if (to && net.begun() && !WARM[to.node.action.path])
				WARM[to.node.action.path] = L.require(this.moduleOf(to.node)).catch(() => {});
		};

		document.addEventListener('click', (ev) => {
			/* before the page goes: it must not keep what this session saw */
			if (/\/admin\/logout$/.test(ev.target.closest?.('a[href]')?.pathname))
				net.forget();
		}, true);

		if (!nav || !this.viewAt(tree, location))
			return;

		[ 'pointerover', 'focusin', 'touchstart' ].forEach((t) => document.addEventListener(t, warm, { passive: true }));

		nav.addEventListener('navigate', (ev) => {
			const url = new URL(ev.destination.url);
			const back = ev.navigationType == 'traverse';

			if (!ev.canIntercept || ev.hashChange || ev.downloadRequest != null || ev.formData || ev.navigationType == 'reload' ||
			    performance.now() > PAGE_AGE ||
			    /* a view's own pushState() */
			    (ev.destination.sameDocument && !back) || url.pathname == location.pathname)
				return;

			const to = this.viewAt(tree, url);

			if (!to)
				return;

			/* settings are being saved or applied: LuCI loads the page again
			   afterwards, and would throw away what is typed on the next one */
			if (this.applying || net.held()) {
				if (ev.cancelable) ev.preventDefault();
				return;
			}

			scrolls.set(nav.currentEntry.key, [ window.scrollY, main.scrollTop ]);
			ev.intercept({ scroll: 'manual', handler: () => new Promise((ok) => ok(this.open(tree, net, to))).then(() => {
				const [ y, m ] = (back && scrolls.get(nav.currentEntry.key)) || [ 0, 0 ];

				window.scrollTo(0, y);
				main.scrollTop = m;
			}).catch((e) => {
				/* load the page instead */
				console.warn(e);
				location.reload();
			}) });
		});
	},

	moduleOf: (node) => `view.${node.action.path.replace(/\//g, '.')}`,

	/* replace the view; resolves when the new one shows */
	open(tree, net, { node, path, asked }) {
		const body = document.body;
		const kind = body.dataset.side.split(' ').includes(path[1]) || path[1] == 'status' ? 'side' : path[1] == 'dashboard' ? 'app' : 'set';
		const was = [ 'app', 'side', 'set' ].find((k) => body.classList.contains(`u-k-${k}`));

		net.leave();
		ui.hideModal();
		ui.hideTooltip({ target: null });
		ui.hideIndicator('poll-status');

		L.env.requestpath = asked;
		L.env.dispatchpath = path;
		L.env.nodespec = node;
		body.dataset.page = asked.join('-');
		/* the frame takes its new place at once: it slides only when the user
		   folds the side panel */
		const main = byId('u-main');

		main.style.transition = 'none';
		body.classList.replace(`u-k-${was}`, `u-k-${kind}`);
		document.title = `${document.title.split(' | ')[0]} | ${_(node.title || '')}`.replace(/ \| $/, '');

		if (kind != 'set' || was != 'set') {
			const side = byId('u-side');

			if (was == 'set') {
				const tpl = E('template', { 'id': 'u-snav-tpl' });

				side.replaceWith(tpl);
				tpl.content.append(side);
			}
			else
				side?.remove();
			if (kind == 'set')
				byId('u-snav-tpl').replaceWith(byId('u-snav-tpl').content.firstElementChild);
			else if (kind == 'side')
				byId('u-scrim').before(E('aside', { 'id': 'u-side', 'class': 'u-sidep', 'aria-label': _('Filters') }));
		}
		if (kind != 'side')
			body.classList.remove('u-fold');
		this.setSideOpen(false, false);
		document.querySelector('.u-setbar')?.remove();
		this.render(tree);

		dom.content(byId('view'), E('div', { 'class': 'spinning' }, [ _('Loading view…') ]));

		/* the timeout: what the last view waited for ends first */
		return Promise.all([ L.require(this.moduleOf(node)), new Promise((ok) => window.setTimeout(ok, 0)) ]).then(([ v ]) => {
			if (L.env.dispatchpath !== path)
				return null;
			net.start(v);

			return new Promise((ok) => net.onShow(() => {
				main.offsetWidth;
				main.style.transition = '';
				ok();
			}));
		});
	},

	/*
	 * The setup wizard (admin/setup) opens by itself once per login (browser
	 * session and LuCI session), while the router has not finished or skipped
	 * it (cortex.setup.done). -> true on the wizard page or when moving
	 * there. Without the wizard's menu node (package or ACL missing) it
	 * asks nothing.
	 */
	setupGate(tree) {
		const path = L.env.dispatchpath || [];
		const node = tree?.children?.admin?.children?.setup;

		if (path[0] != 'admin' || !L.env.sessionid)
			return Promise.resolve(false);
		if (path[1] == 'setup')
			return Promise.resolve(true);
		if (!node?.satisfied)
			return Promise.resolve(false);

		try {
			if (sessionStorage.getItem(`${SETUP_SEEN}.${L.env.sessionid}`))
				return Promise.resolve(false);
			sessionStorage.setItem(`${SETUP_SEEN}.${L.env.sessionid}`, '1');
		}
		catch (e) {
			return Promise.resolve(false);
		}

		return L.resolveDefault(callSetupStatus(), null).then((st) => {
			if (st?.done !== false)
				return false;

			location.href = L.url('admin/setup');
			return true;
		});
	},

	/*
	 * Apply progress as a toast, as UniFi shows it: "Applying changes…" with
	 * a spinner (no rollback countdown), then "Changes applied" with a tick,
	 * and the page stays visible. Only LuCI's plain progress and success
	 * notices move to the toast; anything that needs a decision (rollback,
	 * connectivity change, unreachable, failures) is still LuCI's dialog.
	 */
	quietApply() {
		const menu = this;
		const ch = ui.changes;
		const orig = ch.displayStatus;
		const pre = (s) => s.split('%')[0].replace(/[\s…]+$/, '');
		const MAP = [
			[ pre(_('Starting configuration apply…')), 'busy', _('Applying changes…') ],
			[ pre(_('Applying configuration changes… %ds')), 'busy', _('Applying changes…') ],
			[ pre(_('Configuration changes applied.')), 'ok', _('Changes applied') ],
			[ pre(_('Reverting configuration…')), 'busy', _('Reverting changes…') ],
			[ pre(_('Changes have been reverted.')), 'ok', _('Changes reverted') ],
			[ pre(_('There are no changes to apply')), 'info', _('No changes to apply') ]
		];
		let box = null;
		const show = (kind, text) => {
			if (!box) {
				box = E('div', { 'id': 'u-toast', 'class': 'u-toast', 'role': 'status', 'aria-live': 'polite' }, [ E('span', { 'class': 'u-toast-i', 'aria-hidden': 'true' }), E('span', { 'class': 'u-toast-t' }) ]);
				document.body.appendChild(box);
				requestAnimationFrame(() => box && box.classList.add('in'));
			}
			box.dataset.kind = kind;
			if (box.lastChild.textContent != text)
				box.lastChild.textContent = text;
			/* LuCI reloads the page right after success: carry the toast over */
			try { kind == 'ok' ? sessionStorage.setItem('u-toast', text) : sessionStorage.removeItem('u-toast'); } catch (e) {}
		};
		const hide = () => {
			if (!box)
				return;
			const b = box;
			box = null;
			b.classList.remove('in');
			window.setTimeout(() => b.remove(), 250);
		};

		let carried = null;
		try { carried = sessionStorage.getItem('u-toast'); sessionStorage.removeItem('u-toast'); } catch (e) {}
		if (carried) {
			show('ok', carried);
			try { sessionStorage.removeItem('u-toast'); } catch (e) {}
			window.setTimeout(() => box?.dataset.kind == 'ok' && hide(), 2500);
		}

		ch.displayStatus = function(type, content) {
			const t = String(type || '');
			const text = (Array.isArray(content) ? '' : content?.textContent || '').trim();
			const hit = /^notice\b/.test(t) && (!content ? [ '', 'busy', _('Applying changes…') ] : MAP.find((m) => m[0] && text.indexOf(m[0]) == 0));

			menu.applying = !!hit && hit[1] != 'info';

			if (hit) {
				/* LuCI pauses polling while its dialog is up; keep that */
				if (!this.was_polling) {
					this.was_polling = poll.active();
					poll.stop();
				}
				ui.hideModal();
				show(hit[1], hit[2]);
				return;
			}

			hide();
			return orig.call(this, type, content);
		};
	},

	bindChrome() {
		const body = document.body;
		const user = byId('u-user');
		const menu = byId('u-usermenu');
		const scrim = byId('u-scrim');
		const root = document.documentElement;

		const closeMenu = () => {
			if (!menu || menu.hidden)
				return;

			menu.hidden = true;
			user.setAttribute('aria-expanded', 'false');
		};

		const syncMode = () => {
			const m = root.getAttribute('data-cx-mode') || 'auto';

			menu?.querySelectorAll('[data-mode]').forEach((b) =>
				b.setAttribute('aria-pressed', String(b.getAttribute('data-mode') == m)));
		};

		user?.addEventListener('click', (ev) => {
			ev.stopPropagation();
			menu.hidden = !menu.hidden;
			user.setAttribute('aria-expanded', String(!menu.hidden));
			syncMode();
		});

		menu?.addEventListener('click', (ev) => {
			const b = ev.target.closest('[data-mode]');

			ev.stopPropagation();

			if (b && typeof window.cortexSetMode == 'function') {
				window.cortexSetMode(b.getAttribute('data-mode'));
				syncMode();
			}
		});

		document.addEventListener('click', closeMenu);
		scrim?.addEventListener('click', () => this.setSideOpen(false));
		document.addEventListener('keydown', (ev) => {
			if (body.classList.contains('modal-overlay-active'))
				return;

			if (ev.key == 'Escape') {
				closeMenu();
				this.setSideOpen(false);
			}
			if (ev.key != 'Tab' || !body.classList.contains('u-side-open'))
				return;

			const items = Array.from(byId('u-side').querySelectorAll('a[href], button:enabled, input:enabled'))
				.filter((el) => el.tabIndex >= 0 && el.getClientRects().length);
			const first = items[0], last = items[items.length - 1];

			if (first && (!items.includes(document.activeElement) || document.activeElement == (ev.shiftKey ? first : last))) {
				ev.preventDefault();
				(ev.shiftKey ? last : first).focus();
			}
		});
	},

	setSideOpen(open, restore = true) {
		const button = document.querySelector('.u-setbar');
		if (!button || document.body.classList.contains('u-side-open') == open)
			return;

		document.body.classList.toggle('u-side-open', open);
		button.setAttribute('aria-expanded', String(open));
		if (open) {
			const side = byId('u-side');

			side.tabIndex = -1;
			side.focus();
		}
		else if (restore)
			button.focus();
	},

	render(tree) {
		const admin = ui.menu.getChildren(tree).filter((m) => m.name == 'admin')[0];

		if (!admin)
			return;

		const path = L.env.dispatchpath || [];
		const cats = ui.menu.getChildren(admin);
		const pages = this.settingsPages(cats);
		const own = pages.filter((p) => p.cat == 'settings');
		const native = own.concat(pages.filter((p) => own.some((o) => [ o ].concat(o.kids || []).some((k) => k.key == BESIDE[p.key]))));
		const groups = this.groupPages(pages.filter((p) => !native.includes(p)));
		const first = native[0] || (groups.length ? groups[0].pages[0] : null);

		this.renderRail(cats, path, first);

		if (document.body.classList.contains('u-k-set'))
			this.renderSettingsNav(groups, path, native);

		this.renderTabs(tree, path);
	},

	/* Every LuCI page that belongs under Settings, as { key, url, title }. */
	settingsPages(cats) {
		const out = [];

		cats.forEach((cat) => {
			if (NOT_SETTINGS[cat.name])
				return;

			const kids = ui.menu.getChildren(cat);

			if (!kids.length) {
				out.push({ key: cat.name, cat: cat.name, url: L.url('admin', cat.name), title: _(cat.title) });
				return;
			}

			kids.forEach((kid) => {
				const key = `${cat.name}/${kid.name}`;
				/* a native section with pages of its own (Policy Engine) */
				const sub = cat.name == 'settings' ? ui.menu.getChildren(kid).map((k) => ({
					key: `${key}/${k.name}`, name: k.name, url: L.url('admin', cat.name, kid.name, k.name), title: _(k.title) })) : [];

				if (!NOT_SETTINGS[key])
					out.push({ key: key, cat: cat.name, url: L.url('admin', cat.name, kid.name), title: _(kid.title), kids: sub.length ? sub : null });
			});
		});

		return out;
	},

	groupPages(pages) {
		const groups = GROUPS.map(([ name, ic, title, keys ]) => ({ name, icon: ic, title, keys, pages: [] }));
		const byGroup = (p) =>
			groups.filter((g) => g.keys.indexOf(p.key) >= 0)[0] ||
			groups.filter((g) => g.keys.indexOf(p.cat) >= 0)[0] ||
			groups[groups.length - 1];

		pages.forEach((p) => byGroup(p).pages.push(p));

		/* Keep the order of the group's list, then the menu order. */
		groups.forEach((g) => {
			const rank = (p) => { const i = g.keys.indexOf(p.key); return i < 0 ? 999 : i; };
			g.pages = g.pages.map((p, i) => [ rank(p), i, p ]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
		});

		return groups.filter((g) => g.pages.length);
	},

	renderRail(cats, path, firstSettings) {
		const top = byId('u-railtop');
		const bot = byId('u-railbot');
		const has = {};

		if (!top || !bot)
			return;
		top.replaceChildren();
		bot.replaceChildren();

		cats.forEach((c) => {
			has[c.name] = c;

			const logs = c.name == 'status' ? ui.menu.getChildren(c).filter((k) => k.name == 'logs')[0] : null;

			/* The Cortex event list, when installed, is the Logs landing tab. */
			if (logs)
				has['status/logs'] = c.children?.logs?.children?.events ? 'status/logs/events' : 'status/logs';
		});

		const node = (key) => key.split('/').reduce((n, k) => n?.children?.[k], { children: has });

		RAIL.forEach(([ name, ic, label, group ]) => {
			let href, active;

			if (RAIL_ALIAS[name]) {
				const to = RAIL_ALIAS[name].filter((k) => node(k.split('#')[0]))[0];

				if (!to)
					return;

				const [ key, frag ] = to.split('#');

				href = L.url.apply(L, [ 'admin' ].concat(key.split('/'))) + (frag ? `#${frag}` : '');
				active = !frag && key.split('/').every((p, i) => path[i + 1] == p);
			}
			else if (name == 'settings') {
				if (!firstSettings)
					return;

				href = firstSettings.url;
				active = document.body.classList.contains('u-k-set') &&
					!(path[1] == 'status' && path[2] == 'channel_analysis') && !(path[1] == 'system' && path[2] == 'admin');
			}
			else if (!has[name]) {
				return;
			}
			else {
				const parts = name.split('/');

				href = L.url.apply(L, [ 'admin' ].concat(typeof has[name] == 'string' ? has[name].split('/') : parts));
				active = parts.every((p, i) => path[i + 1] == p);
			}

			(group ? bot : top).appendChild(E('li', {}, E('a', {
				'class': `u-rail-i${active ? ' active' : ''}`,
				'href': href,
				'data-label': label,
				'aria-label': label,
				'aria-current': active ? 'page' : null
			}, [ icon(ic) ])));
		});
	},

	renderSettingsNav(groups, path, native) {
		const list = byId('u-snav-list');
		const query = byId('u-snav-q');
		const main = byId('maincontent');
		const cur = (p) => (p.key == path[1] && path.length <= 3) || p.key == `${path[1]}/${path[2]}` || p.key == path.slice(1, 4).join('/');
		let current = null;

		if (!list)
			return;

		const draw = (q) => {
			const nodes = [];

			q = (q || '').trim().toLowerCase();

			if (native.length)
				return list.replaceChildren(...this.nativeNav(groups, native, cur, q, (c) => current = current || c));

			groups.forEach((g) => {
				const hit = (p) => !q || g.title.toLowerCase().indexOf(q) >= 0 || p.title.toLowerCase().indexOf(q) >= 0;
				const shown = g.pages.filter(hit);
				const isCur = g.pages.some(cur);

				if (!shown.length)
					return;

				if (isCur && !current)
					current = { group: g, page: g.pages.filter(cur)[0] };

				const subs = (q || isCur) && g.pages.length > 1;

				nodes.push(E('li', {}, [
					E('a', {
						'class': `u-snav-i${isCur ? ' active' : ''}`,
						'href': shown[0].url
					}, [ icon(g.icon), E('span', {}, [ g.title ]) ]),
					subs ? E('ul', { 'class': 'u-snav-sub' }, shown.map((p) => E('li', {}, E('a', {
						'class': cur(p) ? 'active' : null,
						'href': p.url
					}, [ p.title ])))) : ''
				]));

				if (SEP_AFTER[g.name] && !q)
					nodes.push(E('li', { 'class': 'u-snav-sep', 'role': 'separator' }));
			});

			list.replaceChildren(...nodes);
		};

		draw(query?.value);
		if (query)
			query.oninput = () => draw(query.value);

		/* Phone: a bar with the menu button and the page's name; it stays in
		   view and opens the navigation as a sheet over the page. */
		if (main) {
			const crumbs = current ? [ current.group.title ].concat(current.page && current.group.pages.length > 1 ? [ current.page.title ] : []) : [];

			main.insertBefore(E('button', {
				'type': 'button',
				'class': 'u-setbar',
				'aria-controls': 'u-side',
				'aria-expanded': 'false',
				'aria-label': crumbs.length ? `${_('Settings')} › ${crumbs.join(' › ')}` : _('Settings'),
				'click': () => this.setSideOpen(true)
			}, [ icon('menu'), E('span', {}, [ crumbs.at(-1) ?? _('Settings') ]) ]), main.firstChild);
		}

		window.onresize = () => {
			if (document.body.classList.contains('u-side-open') && !main.querySelector('.u-setbar')?.getClientRects().length)
				this.setSideOpen(false, false);
		};
		list.onclick = (ev) => {
			if (ev.target.closest('a'))
				this.setSideOpen(false, false);
		};
	},

	/* Native pages in their 11.1 sections, then "Advanced (LuCI)" holding
	   the grouped LuCI pages. */
	nativeNav(groups, native, cur, q, setCur) {
		const hit = (t) => !q || t.toLowerCase().indexOf(q) >= 0;
		const nodes = [];
		const advCur = groups.some((g) => g.pages.some(cur));
		const sections = [ [], [], [], [] ];
		const sep = () => E('li', { 'class': 'u-snav-sep', 'role': 'separator' });
		const row = (p, name, crumb) => {
			const c = cur(p);

			if (c)
				setCur({ group: crumb, page: p });

			return E('li', {}, E('a', { 'class': `u-snav-i${c ? ' active' : ''}`, 'href': p.url, 'aria-current': c ? 'page' : null },
				[ icon(NATIVE_ICON[name] || 'settings'), E('span', {}, [ p.title ]) ]));
		};

		native.forEach((p) => {
			const name = p.key.split('/')[1] ?? p.key;

			sections[NATIVE_SECTION[name] ?? 1].push(Object.assign({ name }, p));
		});

		sections.forEach((sec, i) => {
			const items = [];

			sec.forEach((p) => {
				const kids = (p.kids || []).filter((k) => hit(k.title) || hit(p.title));

				if (p.kids && i == 3)
					return kids.forEach((k) => items.push(row(k, k.name, { title: k.title, pages: [ k ] })));

				if (!p.kids)
					return hit(p.title) ? items.push(row(p, p.name, { title: p.title, pages: [ p ] })) : null;

				if (!kids.length)
					return;

				/* a collapsible parent (Policy Engine); searching or one of
				   its pages being open shows its pages */
				const id = `u-snav-${p.name}`;
				let shut = !q && !p.kids.some(cur) && store(`cortex.snav.${p.name}`) == '1';
				const sub = E('ul', { 'class': 'u-snav-kids', 'id': id, 'hidden': shut ? '' : null },
					kids.map((k) => row(k, k.name, { title: p.title, pages: p.kids })));
				const btn = E('button', { 'type': 'button', 'class': 'u-snav-i u-snav-par', 'aria-expanded': String(!shut), 'aria-controls': id, 'click': () => {
					shut = !shut;
					sub.hidden = shut;
					btn.setAttribute('aria-expanded', String(!shut));
					store(`cortex.snav.${p.name}`, shut ? '1' : '');
				} }, [ icon(NATIVE_ICON[p.name] || 'list'), E('span', {}, [ p.title ]), icon('chevron-up', 'cx-icon u-snav-chev') ]);

				items.push(E('li', {}, [ btn, sub ]));
			});

			if (!items.length)
				return;

			if (nodes.length)
				nodes.push(sep());

			if (i == 3)
				nodes.push(this.modelCap());

			nodes.push(...items);
		});

		const adv = groups.map((g) => {
			const shown = g.pages.filter((p) => hit(p.title) || hit(g.title));
			const isCur = g.pages.some(cur);

			if (!shown.length)
				return '';

			if (isCur)
				setCur({ group: { title: `${_('Advanced')} › ${g.title}`, pages: g.pages }, page: g.pages.filter(cur)[0] });

			return E('li', {}, [
				E('a', { 'class': isCur ? 'cur' : null, 'href': shown[0].url }, [ g.title ]),
				(isCur || q) && g.pages.length > 1 ? E('ul', { 'class': 'u-snav-sub' }, shown.map((p) => E('li', {}, E('a', {
					'class': cur(p) ? 'active' : null, 'href': p.url }, [ p.title ])))) : ''
			]);
		}).filter(Boolean);

		if (adv.length) {
			if (nodes.length && !nodes[nodes.length - 1].classList.contains('u-snav-sep'))
				nodes.push(E('li', { 'class': 'u-snav-sep', 'role': 'separator' }));

			nodes.push(E('li', {}, [
				E('a', { 'class': `u-snav-i${advCur ? ' active' : ''}`, 'href': groups[0].pages[0].url },
					[ icon('layers'), E('span', {}, [ _('Advanced (LuCI)') ]) ]),
				advCur || q ? E('ul', { 'class': 'u-snav-sub u-snav-adv' }, adv) : ''
			]));
		}

		return nodes;
	},

	/* the device section's caption: the model, kept per browser so the
	   heading does not jump on the next page */
	modelCap() {
		const cap = E('li', { 'class': 'u-snav-cap' }, [ store(MODEL) || _('Router') ]);

		this.board = this.board || L.resolveDefault(callBoard(), {});
		this.board.then((b) => {
			const m = modelName(b?.model);

			if (m) {
				cap.textContent = m;
				store(MODEL, m);
			}
		});

		return cap;
	},

	/* Third menu level and deeper: capsule tabs above the page. */
	/* Walks the raw tree: getChildren() swaps an alias node's children for
	   its target's, which would hide e.g. System Log | Kernel Log. */
	renderTabs(tree, path) {
		let node = tree;

		for (let i = 0; node && i < 3; i++)
			node = node.children?.[path[i]];

		/* native settings sections list their pages in the settings navigation;
		   LG01: the Cortex Logs page has no tab strip (10.6), its System Log
		   and Kernel Log stay reachable from the page's advanced links */
		const events = path[1] == 'status' && path[2] == 'logs' && path[3] == 'events';

		if (node && path.length >= 3 && path[1] != 'settings' && !events)
			this.renderTabMenu(node, path.slice(0, 3).join('/'), 0);
	},

	renderTabMenu(node, url, level) {
		const container = byId('tabmenu');
		const children = ui.menu.getChildren(node);
		const ul = E('ul', { 'class': 'tabs' });
		let activeNode = null;

		if (!container)
			return;

		children.forEach((child) => {
			const isActive = (L.env.dispatchpath[3 + level] == child.name);

			ul.appendChild(E('li', { 'class': `tabmenu-item-${child.name}${isActive ? ' active' : ''}` }, [
				E('a', { 'href': L.url(url, child.name) }, [ _(child.title) ])
			]));

			if (isActive)
				activeNode = child;
		});

		if (!ul.children.length)
			return;

		container.appendChild(ul);
		container.style.display = '';

		if (activeNode)
			this.renderTabMenu(activeNode, `${url}/${activeNode.name}`, level + 1);
	}
});
