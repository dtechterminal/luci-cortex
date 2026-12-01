'use strict';
'require baseclass';
'require ui';

/*
 * Cortex theme navigation: icon rail (top-level sections), section
 * sub-navigation (second level), underline tabs (third level and deeper),
 * breadcrumbs, the mobile drawer and the light/dark/auto switch.
 * Licensed to the public under the Apache License 2.0.
 */

const ICONS = {
	dashboard: 'layout-dashboard',
	clients: 'users',
	topology: 'network',
	status: 'activity',
	system: 'settings',
	services: 'layers',
	network: 'ethernet-port',
	vpn: 'shield',
	statistics: 'chart-line',
	nlbw: 'chart-spline',
	docker: 'box',
	nas: 'hard-drive',
	logout: 'log-out'
};

const MODE_ICONS = { auto: 'monitor', light: 'sun', dark: 'moon' };

function media() {
	return document.body.getAttribute('data-media') || '';
}

function icon(name, cls) {
	const ns = 'http://www.w3.org/2000/svg';
	const svg = document.createElementNS(ns, 'svg');
	const use = document.createElementNS(ns, 'use');

	svg.setAttribute('class', cls || 'cx-icon');
	svg.setAttribute('aria-hidden', 'true');
	use.setAttribute('href', `${media()}/icons.svg#i-${name}`);
	svg.appendChild(use);

	return svg;
}

return baseclass.extend({
	__init__() {
		this.bindChrome();
		ui.menu.load().then((tree) => this.render(tree));
	},

	bindChrome() {
		const body = document.body;
		const burger = document.getElementById('cx-burger');
		const scrim = document.getElementById('cx-scrim');
		const modeBtn = document.getElementById('cx-mode');

		burger?.addEventListener('click', () => body.classList.toggle('cx-nav-open'));
		scrim?.addEventListener('click', () => body.classList.remove('cx-nav-open'));
		document.addEventListener('keydown', (ev) => {
			if (ev.key === 'Escape')
				body.classList.remove('cx-nav-open');
		});

		if (!modeBtn)
			return;

		const labels = { auto: _('Automatic'), light: _('Light'), dark: _('Dark') };
		const order = [ 'auto', 'light', 'dark' ];
		const current = () => document.documentElement.getAttribute('data-cx-mode') || 'auto';
		const sync = () => {
			const m = current();
			modeBtn.querySelector('use').setAttribute('href', `${media()}/icons.svg#i-${MODE_ICONS[m]}`);
			modeBtn.setAttribute('data-label', `${_('Appearance')}: ${labels[m]}`);
			modeBtn.setAttribute('title', `${_('Appearance')}: ${labels[m]}`);
		};

		modeBtn.addEventListener('click', () => {
			const next = order[(order.indexOf(current()) + 1) % order.length];

			if (typeof window.cortexSetMode === 'function')
				window.cortexSetMode(next);

			sync();
		});

		sync();
	},

	render(tree) {
		const path = L.env.dispatchpath || [];
		const modes = ui.menu.getChildren(tree);
		const want = (L.env.requestpath && L.env.requestpath.length) ? L.env.requestpath[0] : path[0];
		const mode = modes.filter((m) => m.name == want)[0] || modes[0];

		this.renderModeMenu(modes, mode);

		if (!mode)
			return;

		const railnav = document.getElementById('cx-railnav');
		const railfoot = document.getElementById('cx-railfoot');
		const cats = ui.menu.getChildren(mode);
		let active = null;

		cats.forEach((cat) => {
			const kids = ui.menu.getChildren(cat);
			const isActive = (path[1] == cat.name);
			const title = _(cat.title);
			const link = E('a', {
				'class': 'cx-rail-item' + (isActive ? ' active' : ''),
				'href': L.url(mode.name, cat.name),
				'data-label': title,
				'aria-label': title
			}, [
				icon(ICONS[cat.name] || 'puzzle'),
				E('span', { 'class': 'cx-rail-label' }, [ title ])
			]);
			const li = E('li', { 'class': (isActive ? 'open' : '') }, [ link ]);

			if (kids.length) {
				link.appendChild(icon('chevron-down', 'cx-icon cx-rail-chev'));
				li.appendChild(E('ul', { 'class': 'cx-rail-sub' }, kids.map((kid) =>
					E('li', {}, E('a', {
						'class': (isActive && path[2] == kid.name) ? 'active' : '',
						'href': L.url(mode.name, cat.name, kid.name)
					}, [ _(kid.title) ])))));

				/* In the mobile drawer a section opens in place instead of
				   jumping to its first page. */
				link.addEventListener('click', (ev) => {
					if (!document.body.classList.contains('cx-nav-open'))
						return;

					ev.preventDefault();
					li.classList.toggle('open');
				});
			}

			(cat.name == 'logout' ? railfoot : railnav).appendChild(li);

			if (isActive)
				active = { node: cat, kids: kids };
		});

		const crumbs = [];

		if (active) {
			crumbs.push(_(active.node.title));

			if (active.kids.length) {
				this.renderSubnav(mode, active.node, active.kids, path[2]);

				const page = active.kids.filter((k) => k.name == path[2])[0];

				if (page) {
					crumbs.push(_(page.title));
					this.renderTabMenu(page, `${mode.name}/${active.node.name}/${page.name}`, 0, crumbs);
				}
			}
		}

		this.renderCrumbs(crumbs);
	},

	renderSubnav(mode, cat, kids, current) {
		const aside = document.getElementById('cx-subnav');

		if (!aside)
			return;

		aside.querySelector('.cx-subnav-head').appendChild(document.createTextNode(_(cat.title)));

		const ul = aside.querySelector('ul');

		kids.forEach((kid) => {
			ul.appendChild(E('li', {}, E('a', {
				'class': (kid.name == current) ? 'active' : '',
				'href': L.url(mode.name, cat.name, kid.name)
			}, [ _(kid.title) ])));
		});

		document.body.classList.add('cx-sub');
	},

	renderTabMenu(node, url, level, crumbs) {
		const container = document.getElementById('tabmenu');
		const children = ui.menu.getChildren(node);
		const ul = E('ul', { 'class': 'tabs' });
		let activeNode = null;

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

		if (activeNode) {
			crumbs.push(_(activeNode.title));
			this.renderTabMenu(activeNode, `${url}/${activeNode.name}`, level + 1, crumbs);
		}
	},

	renderCrumbs(crumbs) {
		const el = document.getElementById('cx-crumbs');

		if (!el || !crumbs.length)
			return;

		crumbs.forEach((title, i) => {
			el.appendChild(icon('chevron-right', 'cx-icon cx-crumb-sep'));
			el.appendChild(E('span', { 'class': (i == crumbs.length - 1) ? 'cx-crumb-cur' : 'cx-crumb' }, [ title ]));
		});
	},

	renderModeMenu(modes, active) {
		const ul = document.getElementById('modemenu');

		if (!ul || modes.length < 2)
			return;

		modes.forEach((child) => {
			ul.appendChild(E('li', { 'class': (child === active) ? 'active' : '' }, [
				E('a', { 'href': L.url(child.name) }, [ _(child.title) ])
			]));
		});

		ul.style.display = '';
	}
});
