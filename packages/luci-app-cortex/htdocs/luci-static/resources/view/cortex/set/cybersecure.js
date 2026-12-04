'use strict';
'require view';
'require dom';
'require rpc';
'require uci';
'require cortex.set as set';

/*
 * Settings > CyberSecure (UniFi Network 11.1): Threat Management, Content
 * Filter and Traffic Logging. Ad Blocking is adblock-fast (switch staged as
 * UCI, status from its rpcd plugin); features this router has no package
 * for say so and why. Licensed to the public under the Apache License 2.0.
 */

const callStatus = rpc.declare({ object: 'luci.adblock-fast', method: 'getInitStatus', params: [ 'name' ], expect: { 'adblock-fast': {} } });

const STATUS = {
	statusSuccess: _('Active'), statusStopped: _('Stopped'), statusFail: _('Failed'), statusDownloading: _('Downloading lists'),
	statusProcessing: _('Processing lists'), statusRestarting: _('Restarting'), statusPaused: _('Paused'), statusStarting: _('Starting')
};

return view.extend({
	load() {
		return Promise.all([ set.useStyles(), set.quiet(uci.load('adblock-fast'), null), set.quiet(callStatus('adblock-fast'), {}) ]);
	},

	render([ , , st ]) {
		this.st = st || {};
		this.root = E('div', { 'class': 'u-set' });
		this.draw();

		return this.root;
	},

	na(text, why) {
		return E('div', {}, [ set.chip(text, 'off'), E('div', { 'class': 'u-fhelp' }, [ why ]) ]);
	},

	threats() {
		const f = new set.Form();

		f.text(_('Region Blocking'), this.na(_('Not installed'), _('Needs banIP with GeoIP country sets (packages banip, gawk, libreadline8; about 0.4 MB more in the image, plus the country lists in RAM).')));
		f.text(_('Encrypted DNS'), this.na(_('Not installed'), _('Needs https-dns-proxy (with libcares and libev, about 0.15 MB more in the image) or stubby (with getdns and libyaml, about 0.22 MB).')));
		f.text(_('Intrusion Prevention'), this.na(_('Unavailable'), _('This router has no intrusion detection engine. Snort 3 alone needs about 8 MB of flash and far more memory than this router has.')));

		return f.node;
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

		f.check('adblock', _('Ad Blocking'), on, _('Block ads and trackers for every device'), { toggle: true,
			help: _('Answers DNS queries for listed domains with nothing, through the router\'s DNS server.') });
		f.text(_('Status'), E('span', {}, [
			set.status(st.status == 'statusSuccess', STATUS[st.status] || (st.status ? st.status : _('Unknown'))),
			+st.entries ? ` · ${_('%d blocked domains').format(+st.entries)}` : ''
		]));
		f.text(_('Blocklists'), E('span', {}, [ _('%d of %d enabled').format(used, lists.length) ]));
		f.text(_('Allowed Domains'), E('span', {}, [ String(L.toArray(cfg.allowed_domain).length) ]));
		f.text(_('Blocked Domains'), E('span', {}, [ String(L.toArray(cfg.blocked_domain).length) ]));
		if (!used)
			f.text('', set.info(_('No blocklist is enabled yet: turn one on under Manage, or Ad Blocking has nothing to block.')));
		if (st.status != 'statusSuccess')
			f.text('', set.info(_('While the service is stopped, a change here takes effect at its next start: the next WAN connection or a reboot.')));

		return [ set.editor({
			flat: true,
			form: f,
			back: () => { uci.unload('adblock-fast'); uci.load('adblock-fast').then(() => this.draw()); },
			saved: () => this.draw(),
			save: (v) => set.put('adblock-fast', 'config', 'enabled', v.adblock ? '1' : '0')
		}) ];
	},

	draw() {
		const installed = !!uci.get('adblock-fast', 'config');

		dom.content(this.root, [
			set.box(_('Threat Management'), 'shield', [
				E('p', { 'class': 'u-muted' }, [ _('Threat detection, Region Blocking and Intrusion Prevention.') ]),
				this.threats()
			]),
			set.box(_('Content Filter'), 'ban', [
				E('p', { 'class': 'u-muted' }, [ _('Block domains with DNS-level lists and Ad Blocking.') ]),
				...this.content()
			], installed ? [ [ _('Manage'), L.url('admin/services/adblock-fast') ] ] : null),
			set.box(_('Traffic Logging'), 'scroll-text', [
				E('p', { 'class': 'u-muted' }, [ _('Traffic per device and application, and the router\'s event log.') ])
			], [ [ _('Insights'), L.url('admin/insights') ], [ _('Logs'), L.url('admin/status/logs/events') ] ])
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
