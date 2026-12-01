'use strict';
'require view';
'require poll';
'require dom';
'require cortex.data as data';

/*
 * Cortex topology: internet -> this router -> ports and radios -> clients.
 * Wired clients are placed behind the bridge port their MAC was learned on.
 * Licensed to the public under the Apache License 2.0.
 */

const MAX_LEAVES = 12;

function node(icon, title, sub, cls, href) {
	return E(href ? 'a' : 'div', { 'class': `cx-node ${cls || ''}`, 'href': href || null }, [
		E('span', { 'class': 'cx-node-icon' }, [ data.icon(icon) ]),
		E('span', { 'class': 'cx-node-text' }, [
			E('span', { 'class': 'cx-node-title' }, [ title ]),
			sub ? E('span', { 'class': 'cx-node-sub' }, [ sub ]) : ''
		])
	]);
}

function branch(head, children) {
	return E('li', {}, [ head ].concat(children && children.length ? [ E('ul', {}, children) ] : []));
}

return view.extend({
	load() {
		data.useStyles();

		return data.load();
	},

	render(snap) {
		this.box = E('div', { 'class': 'cx-card cx-topo' });
		this.summary = E('div', { 'class': 'cx-topo-summary' });

		this.draw(snap);
		poll.add(() => data.load().then((s) => this.draw(s)), 15);

		return E('div', { 'class': 'cx-app cx-topology' }, [
			E('div', { 'class': 'cx-page-head' }, [
				E('h2', { 'class': 'cx-page-title' }, [ _('Topology') ]),
				this.summary
			]),
			this.box
		]);
	},

	leaves(list) {
		const out = list.slice(0, MAX_LEAVES).map((c) => branch(node(
			c.kind,
			c.display,
			[ c.ip, c.wireless && c.signal != null ? `${c.signal} dBm` : null ].filter(Boolean).join(' · '),
			`leaf ${c.wireless ? 'w' : ''} ${c.gateway ? 'gw' : ''}`,
			L.url('admin/clients')
		)));

		if (list.length > MAX_LEAVES)
			out.push(branch(node('ellipsis-vertical', _('%d more').format(list.length - MAX_LEAVES), null, 'leaf more', L.url('admin/clients'))));

		return out;
	},

	draw(snap) {
		const b = snap.board || {};
		const online = snap.clients.filter((c) => c.online);
		const wan = snap.wans[0];
		const lanAddr = ((snap.lan?.['ipv4-address'] || [])[0] || {}).address;
		let netSub, netCls;

		if (wan) {
			netSub = wan.up ? `${wan.interface} · ${((wan['ipv4-address'] || [])[0] || {}).address || wan.proto}` : `${wan.interface} · ${_('down')}`;
			netCls = wan.up ? 'ok' : 'bad';
		}
		else if (snap.uplink) {
			netSub = `${_('via')} ${snap.uplink.gateway}`;
			netCls = 'ok';
		}
		else {
			netSub = _('No uplink');
			netCls = 'idle';
		}

		const links = [];
		const idle = [];

		snap.ports.slice().sort((a, b) => String(a.device).localeCompare(b.device, undefined, { numeric: true })).forEach((p) => {
			const kids = p.clients.filter((c) => c.online);

			if (!p.up && !kids.length) {
				idle.push(p.label);
				return;
			}

			links.push(branch(node('ethernet-port', p.label,
				p.up ? `${p.speed ? (p.speed >= 1000 ? `${p.speed / 1000} Gbps` : `${p.speed} Mbps`) : _('Link up')}` : _('No link'),
				`link ${p.up ? '' : 'off'}`), this.leaves(kids)));
		});

		snap.radios.forEach((r) => {
			const kids = online.filter((c) => c.wireless && c.wireless.iface.radio === r);

			if (r.disabled && !kids.length) {
				idle.push(`${_('Wi-Fi')} ${r.band}`);
				return;
			}

			const ssids = r.ifaces.map((w) => w.ssid).filter(Boolean).join(', ');

			links.push(branch(node(r.up ? 'wifi' : 'wifi-off', `${_('Wi-Fi')} ${r.band}`, ssids || (r.up ? _('Active') : _('Down')), `link ${r.up ? '' : 'off'}`), this.leaves(kids)));
		});

		const loose = online.filter((c) => !c.wireless && !c.port);

		if (loose.length)
			links.push(branch(node('network', _('LAN'), _('Port not known'), 'link'), this.leaves(loose)));

		const tree = E('ul', { 'class': 'cx-tree' }, [
			branch(node('globe', _('Internet'), netSub, `root ${netCls}`), [
				branch(node('router', b.hostname || _('Router'), [ b.model, lanAddr ].filter(Boolean).join(' · '), 'dev'), links)
			])
		]);

		dom.content(this.box, [ E('div', { 'class': 'cx-topo-scroll' }, [ tree ]) ]);

		dom.content(this.summary, [
			E('span', { 'class': 'cx-pill' }, [ N_(online.length, '%d client', '%d clients').format(online.length) ]),
			idle.length ? E('span', { 'class': 'cx-pill idle', 'title': idle.join(', ') }, [ `${_('Idle')}: ${idle.join(', ')}` ]) : ''
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
