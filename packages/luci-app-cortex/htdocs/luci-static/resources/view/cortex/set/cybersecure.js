'use strict';
'require view';
'require cortex.dom as dom';
'require rpc';
'require uci';
'require cortex.set as set';
'require cortex.data as data';
'require cortex.renew as renew';
'require cortex.ui as cui';
'require cortex.modal as ui';
'require cortex.flowdrive as drive';
'require cortex.e as E';

/*
 * Settings > CyberSecure: Encrypted DNS (https-dns-proxy), Content Filter
 * (adblock-fast; the switch is staged as UCI, its status comes from its rpcd
 * plugin) and Traffic Logging (what Insights > Flows records). What this router
 * has no software for is not listed. Licensed to the public under the Apache
 * License 2.0.
 */

const callStatus = rpc.declare({ object: 'luci.adblock-fast', method: 'getInitStatus', params: [ 'name' ], expect: { 'adblock-fast': {} } });
/* procd's view of the DoH proxy: one instance per resolver */
const callDoh = rpc.declare({ object: 'service', method: 'list', params: [ 'name' ], expect: { 'https-dns-proxy': {} } });

/* DoH providers: resolver URL and the IPv4 + IPv6 addresses the proxy
   uses to look up the resolver's own name (bootstrap), so DNS over HTTPS
   works on either IP version */
const PROVIDERS = [
	[ 'cloudflare', 'Cloudflare', 'https://cloudflare-dns.com/dns-query', '1.1.1.1,1.0.0.1,2606:4700:4700::1111,2606:4700:4700::1001' ],
	[ 'cloudflare-security', _('Cloudflare (malware blocking)'), 'https://security.cloudflare-dns.com/dns-query', '1.1.1.2,1.0.0.2,2606:4700:4700::1112,2606:4700:4700::1002' ],
	[ 'cloudflare-family', _('Cloudflare (malware and adult content blocking)'), 'https://family.cloudflare-dns.com/dns-query', '1.1.1.3,1.0.0.3,2606:4700:4700::1113,2606:4700:4700::1003' ],
	[ 'google', 'Google', 'https://dns.google/dns-query', '8.8.8.8,8.8.4.4,2001:4860:4860::8888,2001:4860:4860::8844' ],
	[ 'quad9', _('Quad9 (malware blocking)'), 'https://dns.quad9.net/dns-query', '9.9.9.9,149.112.112.112,2620:fe::fe,2620:fe::9' ],
	[ 'adguard', _('AdGuard (ad blocking)'), 'https://dns.adguard-dns.com/dns-query', '94.140.14.14,94.140.15.15,2a10:50c0::ad1:ff,2a10:50c0::ad2:ff' ],
	[ 'mullvad', 'Mullvad', 'https://dns.mullvad.net/dns-query', '194.242.2.2,2a07:e340::2' ],
	[ 'opendns', 'OpenDNS', 'https://doh.opendns.com/dns-query', '208.67.222.222,208.67.220.220,2620:119:35::35,2620:119:53::53' ]
];
const providerOf = (url) => PROVIDERS.filter((p) => p[2] == url)[0];
const hostOf = (url) => (/^https:\/\/([^/:]+)/.exec(url || '') || [])[1] || url || '';
const nameOf = (url) => providerOf(url)?.[1] || hostOf(url);

/* the proxy's listener ports: from upstream's first one up to the last one
   cortex-doh's prune cleans up after (DOH_PORT_FIRST and DOH_PORT_LAST in
   /etc/init.d/cortex-doh; change both together) */
const DOH_PORT_FIRST = 5053, DOH_PORT_LAST = 5099;

const STATUS = {
	statusSuccess: _('Active'), statusStopped: _('Stopped'), statusFail: _('Failed'), statusDownloading: _('Downloading lists'),
	statusProcessing: _('Processing lists'), statusRestarting: _('Restarting'), statusPaused: _('Paused'), statusStarting: _('Starting')
};

return view.extend({
	load() {
		return Promise.all([ set.useStyles(), set.loadOpt([ 'adblock-fast', 'firewall', 'https-dns-proxy', 'cortex' ]), set.quiet(callStatus('adblock-fast'), {}),
			set.quiet(callDoh('https-dns-proxy'), null), set.quiet(drive.status(), null) ]);
	},

	render([ , , st, doh, flows ]) {
		this.st = st || {};
		this.doh = doh;
		this.flows = flows;
		this.tab = [ 'filter', 'logging' ].find((t) => location.hash == `#${t}`) ?? 'dns';
		this.root = E('div', { 'class': 'u-set' });
		this.draw();
		renew.page(this, { on: 'services', feed: 'adblock', draw: this.draw, uci: [ 'adblock-fast', 'firewall', 'https-dns-proxy', 'cortex' ],
			load: () => Promise.all([ set.quiet(callStatus('adblock-fast'), this.st), set.quiet(callDoh('https-dns-proxy'), this.doh), set.quiet(drive.status(), this.flows) ]).then(([ s, d, flows ]) => {
				this.st = s || {};
				Object.assign(this, { doh: d, flows });
			}) });

		return this.root;
	},

	/* resolver sections of https-dns-proxy */
	dohServers() {
		return uci.sections('https-dns-proxy', 'https-dns-proxy');
	},

	/* Encrypted DNS (https-dns-proxy): the switch, its state and the
	   servers. The switch is cortex.doh.enabled, applied by
	   /etc/init.d/cortex-doh (see there why not in https-dns-proxy). */
	encDns() {
		const redir = uci.get('firewall', 'cortex_dns_redirect');
		const redirect = (f) => {
			if (!redir) return;
			f.check('redirect', _('Redirect DNS'), redir.enabled == '1', _('Answer every device\'s DNS from the router'), { helpPopover: true,
				help: _('Devices with a hard-coded DNS server (8.8.8.8, say) are answered by the router instead, over IPv4 and IPv6, so Encrypted DNS and Ad Blocking cover them too. DNS over TLS (port 853) is blocked so they fall back to normal DNS. Apps that use DNS over HTTPS are not affected.') });
		};
		const saveRedirect = (v) => {
			if (!redir || v.redirect == null) return;
			set.put('firewall', 'cortex_dns_redirect', 'enabled', v.redirect ? '1' : '0');
			if (uci.get('firewall', 'cortex_dot_block'))
				set.put('firewall', 'cortex_dot_block', 'enabled', v.redirect ? '1' : '0');
		};

		if (!uci.get('https-dns-proxy', 'config')) {
			const f = new set.Form();
			redirect(f);
			return [ set.info(_('This router\'s firmware has no encrypted DNS (package https-dns-proxy).')),
				redir ? set.editor({ flat: true, form: f, back: () => this.reload(), saved: () => this.reload(), save: saveRedirect }) : '' ];
		}

		const on = uci.get('cortex', 'doh', 'enabled') != '0';
		const servers = this.dohServers();
		const all = Object.values(this.doh?.instances || {});
		const up = all.filter((i) => i.running).length;
		const f = new set.Form();

		f.check('doh', _('Encrypted DNS'), on, _('Send DNS lookups over HTTPS'), { helpPopover: true,
			help: _('The router answers every device\'s DNS queries and forwards them encrypted (DNS over HTTPS), over IPv4 and IPv6, so the ISP cannot read or change them. Off: lookups go in plain text to the DNS servers the ISP hands out.') });
		f.text(_('Status'), set.status(on && up > 0, !on ? _('Off') : up == 0 ? _('Stopped') :
			up < all.length ? _('Active (%d of %d servers)').format(up, all.length) : _('Active')));
		if (on && !servers.length)
			f.text('', set.info(_('No DoH server is configured: add one, or DNS stops working.')));
		redirect(f);

		return [
			set.editor({
				flat: true,
				form: f,
				back: () => this.reload(),
				saved: () => this.reload(),
				save: (v) => {
					if (!uci.get('cortex', 'doh'))
						uci.add('cortex', 'doh', 'doh');
					set.put('cortex', 'doh', 'enabled', v.doh ? '1' : '0');
					saveRedirect(v);
				}
			}),
			set.row(_('Servers'), [
				set.table([
					[ _('Name'), (s) => E('span', { 'class': 'u-two' }, [ E('strong', {}, [ nameOf(s.resolver_url) ]), E('small', { 'class': 'u-muted' }, [ s.resolver_url || '-' ]) ]) ],
					[ _('Bootstrap DNS'), (s) => E('span', { 'class': 'u-addrs' }, data.splitList(s.bootstrap_dns).map((a) => E('span', {}, [ a ]))) ],
					[ _('Status'), (s) => {
						const i = all.filter((x) => (x.command || []).indexOf(s.resolver_url) >= 0)[0];
						return set.status(!!i?.running, !on ? _('Off') : i?.running ? _('Running') : _('Stopped'));
					} ]
				], servers, (s) => this.editServer(s), _('No DoH servers.')),
				set.links([ [ _('Create New'), () => this.editServer(null) ] ])
			], _('Lookups are shared out among them; one that does not answer is left out.'), 'widest')
		];
	},

	/* one resolver section in the drawer: a known provider or a custom URL */
	editServer(s) {
		const f = new set.Form();
		const known = s ? providerOf(s.resolver_url) : PROVIDERS[0];
		const used = this.dohServers().filter((x) => x['.name'] != s?.['.name']).map((x) => x.resolver_url);
		const title = s ? nameOf(s.resolver_url) : _('Add DoH Server');

		f.select('provider', _('Provider'), known ? known[0] : 'custom',
			PROVIDERS.map((p) => [ p[0], p[1] ]).concat([ [ 'custom', _('Custom') ] ]), {
				validate: (v) => v != 'custom' && used.indexOf(PROVIDERS.filter((p) => p[0] == v)[0][2]) >= 0 ? _('This server is already in the list.') : null
			});
		f.input('url', _('Server URL'), known ? '' : s?.resolver_url || '', {
			placeholder: 'https://dns.example.com/dns-query',
			show: (v) => v.provider == 'custom',
			validate: (v, a) => {
				if (a.provider != 'custom') return null;
				if (!/^https:\/\/[a-zA-Z0-9.-]+(:\d{1,5})?\/\S*$/.test(v)) return _('Enter an https:// URL, e.g. https://dns.example.com/dns-query.');
				return used.indexOf(v) >= 0 ? _('This server is already in the list.') : null;
			}
		});
		f.input('boot', _('Bootstrap DNS'), known ? '' : s?.bootstrap_dns || '', {
			placeholder: '9.9.9.9, 2620:fe::fe',
			show: (v) => v.provider == 'custom',
			help: _('IPv4 and IPv6 addresses of plain DNS servers, used only to look up the server\'s own name. Separate them with commas. Empty: Cloudflare and Google.'),
			validate: (v, a) => a.provider != 'custom' || !v || data.splitList(v).every(data.isIp) ? null : _('Enter IPv4 or IPv6 addresses, separated by commas.')
		});

		cui.drawer(title, (close) => set.editor({
			title: title, creating: !s, applyLabel: !s ? _('Add') : null, form: f,
			back: () => { close(); this.reload(); },
			saved: () => { close(); this.reload(); },
			save: (v) => {
				const p = PROVIDERS.filter((x) => x[0] == v.provider)[0];
				let sid = s?.['.name'];

				if (!sid) {
					/* the next free listener port (dnsmasq forwards to it) */
					const ports = this.dohServers().map((x) => +x.listen_port).filter(Boolean);
					let port = DOH_PORT_FIRST;
					while (ports.indexOf(port) >= 0) port++;
					if (port > DOH_PORT_LAST)
						throw new Error(_('No free listener port: remove a DoH server first.'));
					sid = uci.add('https-dns-proxy', 'https-dns-proxy');
					set.put('https-dns-proxy', sid, 'listen_port', String(port));
				}
				set.put('https-dns-proxy', sid, 'resolver_url', p ? p[2] : v.url);
				set.put('https-dns-proxy', sid, 'bootstrap_dns', p ? p[3] : data.splitList(v.boot).join(',') || null);
			},
			remove: s ? () => uci.remove('https-dns-proxy', s['.name']) : null,
			removeLabel: _('Remove Server')
		}));
	},

	reload() {
		for (const c of [ 'https-dns-proxy', 'cortex', 'firewall' ]) uci.unload(c);
		return Promise.all([ uci.load('https-dns-proxy'), uci.load('cortex'), set.quiet(uci.load('firewall'), null), set.quiet(callDoh('https-dns-proxy'), null) ])
			.then(([ , , , doh ]) => { this.doh = doh; this.draw(); });
	},

	content() {
		const cfg = uci.get('adblock-fast', 'config');

		if (!cfg)
			return [ set.info(_('Ad Blocking needs the adblock-fast package, which is not installed.')) ];

		const on = cfg.enabled == '1';
		const lists = uci.sections('adblock-fast', 'file_url');
		const used = lists.filter((l) => l.enabled != '0' && (l.action || 'block') == 'block').length;
		const st = this.st;
		const f = new set.Form();

		f.check('adblock', _('Ad Blocking'), on, _('Block ads and trackers for every device'), { helpPopover: true,
			help: _('Answers DNS queries for listed domains with nothing, through the router\'s DNS server. Devices with their own DNS server bypass it unless Redirect DNS (under Encrypted DNS) is on.') });
		f.text(_('Status'), E('span', {}, [
			set.status(st.status == 'statusSuccess', STATUS[st.status] || (st.status ? st.status : _('Unknown'))),
			+st.entries ? ` · ${_('%s blocked domains').format(data.fmtCount(+st.entries))}` : ''
		]));
		f.text(_('Blocklists'), E('span', {}, [ _('%d of %d enabled').format(used, lists.length), ' ', E('a', { 'href': L.url('admin/services/adblock-fast') }, [ _('Manage') ]) ]));
		const names = (key, opt, label, help) => {
			const ctl = E('textarea', { 'class': 'cbi-input-textarea', 'rows': 4, 'aria-label': label, 'placeholder': 'example.com', 'spellcheck': 'false', 'input': () => f.changed() }, [ L.toArray(cfg[opt]).join('\n') ]);

			return f.add({ key, ctl, help, helpPopover: true, get: () => ctl.value.trim(), validate: (v) => data.splitList(v).every(data.isDomain) ? null : _('Enter domains, such as example.com, one in each line.') }, label);
		};
		names('block', 'blocked_domain', _('Blocked Domains'), _('Blocked with everything below them, also when no list has them.'));
		names('allow', 'allowed_domain', _('Allowed Domains'), _('Never blocked, also when a list has them.'));
		if (!used)
			f.text('', set.info(_('No blocklist is enabled yet: turn one on under Manage, or Ad Blocking has nothing to block.')));
		if (st.status != 'statusSuccess')
			f.text('', set.info(_('While the service is stopped, a change here takes effect at its next start: the next WAN connection or a reboot.')));

		return [ set.editor({
			flat: true,
			form: f,
			back: () => { uci.unload('adblock-fast'); uci.load('adblock-fast').then(() => this.draw()); },
			saved: () => this.draw(),
			save: (v) => {
				set.put('adblock-fast', 'config', 'enabled', v.adblock ? '1' : '0');
				for (const [ opt, text ] of [ [ 'blocked_domain', v.block ], [ 'allowed_domain', v.allow ] ])
					if (data.splitList(text).join() != L.toArray(cfg[opt]).join()) set.put('adblock-fast', 'config', opt, data.splitList(text));
			}
		}) ];
	},

	/* what Insights > Flows records; changed at once, like there */
	logging() {
		const st = this.flows, h = st?.history;

		if (!st?.mode)
			return [ set.info(_('The router did not answer. Reload this page to try again.')) ];

		const rec = E('div', { 'class': 'u-fradios', 'role': 'radiogroup', 'aria-label': _('Record'), 'data-own': '' }, Object.entries(drive.MODE).map(([ m, t ]) => E('label', { 'class': 'u-fcheck' }, [
			E('input', { 'type': 'radio', 'name': 'cs-mode', 'value': m, 'checked': st.mode == m ? '' : null, 'change': () => {
				rec.inert = true;
				drive.setMode(m).catch((e) => { console.warn(e); ui.addNotification(null, E('p', {}, [ _('The recording mode could not be changed.') ]), 'danger'); })
					.then(() => set.quiet(drive.status(), st)).then((now) => { this.flows = now; this.draw(); });
			} }), E('span', {}, [ t ]) ])));

		return [ E('div', { 'class': 'u-form' }, [
			set.row(_('Record Flows'), [ rec, E('div', { 'class': 'u-fhelp' }, [ drive.MODE_NOTE ]) ], _('Every connection to or from the Internet: who, where to, and whether it was blocked.'), 'wide'),
			h ? set.row(_('Keep on USB Drive'), [ E('div', { 'class': 'u-fstatic' }, [ set.status(h.on && !drive.problem(h), !h.on ? _('Off') : drive.problem(h) ?? _('On')) ]),
				set.links([ [ _('Manage'), L.url('admin/settings/storage') ] ]) ], null, 'wide') : '',
			set.row(_('Activity Logs'), set.links([ [ _('Flows'), () => { cui.store('cortex.ins.view', 'flows'); location.href = L.url('admin/insights'); } ], [ _('Activity'), () => { cui.store('cortex.ins.view', 'activity'); location.href = L.url('admin/insights'); } ], [ _('Logs'), L.url('admin/status/logs/events') ] ]), null, 'wide')
		]) ];
	},

	draw() {
		const cards = [
			{ id: 'dns', label: _('Encrypted DNS'), icon: 'lock', text: _('Look up names so that nobody on the way can read or change them.') },
			{ id: 'filter', label: _('Content Filter'), icon: 'ban', text: _('Block ads, trackers and domains of your choice for every device.') },
			{ id: 'logging', label: _('Traffic Logging'), icon: 'scroll-text', text: _('Record connections, and keep them on a USB drive.') }
		];

		dom.content(this.root, [ set.cards(cards, this.tab, (t) => { this.tab = t; history.replaceState(null, '', `#${t}`); this.draw(); },
			this.tab == 'dns' ? this.encDns() : this.tab == 'filter' ? this.content() : this.logging()) ]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
