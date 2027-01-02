'use strict';
'require view';
'require cortex.dom as dom';
'require cortex.modal as ui';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.voice as voice';
'require cortex.sipua as sipua';
'require cortex.e as E';

/*
 * The Web Phone (admin/webphone): a browser softphone that registers as an
 * extension of the router's Asterisk over a secure websocket and makes and
 * takes calls through your SIP account, with the browser's microphone and
 * speaker. The credentials come from cortex.voice webphone_login (a random
 * per-router password, LAN only); the SIP stack is cortex/sipua.js.
 *
 * Media is WebRTC (DTLS-SRTP), so it needs the voice add-on built with
 * res_srtp, and the browser must trust the router's self-signed
 * certificate on the secure port: the first time, the page offers to open
 * that port so the warning can be accepted once.
 *
 * Incoming calls ring here and on the phone port at once; the first to
 * answer takes the call (the others stop ringing). One call at a time.
 * Licensed to the public under the Apache License 2.0.
 */

const PAD = [ [ '1', '' ], [ '2', 'ABC' ], [ '3', 'DEF' ], [ '4', 'GHI' ], [ '5', 'JKL' ], [ '6', 'MNO' ],
	[ '7', 'PQRS' ], [ '8', 'TUV' ], [ '9', 'WXYZ' ], [ '*', '' ], [ '0', '+' ], [ '#', '' ] ];

/* a short human label for a UA/call state */
const UA_STATE = {
	connecting: _('Connecting…'), registered: _('Ready'), disconnected: _('Reconnecting…'),
	failed: _('Sign-in failed'), stopped: _('Disconnected')
};

return view.extend({
	load() {
		return Promise.all([ set.useStyles(), voice.webLogin().catch((e) => {
			/* an RPC error is a stack trace, not something to show: keep
			 * it for the console and say it plainly on the page */
			console.warn('webphone_login:', e);
			return { ok: false, failed: true };
		}) ]);
	},

	render([ , login ]) {
		this.login = login;
		this.root = E('div', { 'class': 'u-set u-wp' });

		if (!login || !login.ok) {
			dom.content(this.root, this.offline(login));
			return this.root;
		}

		/* browsers only give a page the microphone over https (Android
		 * Chrome has no way around it): on plain http every call would end
		 * before it starts, so send the user to the https page instead */
		if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
			dom.content(this.root, this.insecure());
			return this.root;
		}

		this.build();
		this.connect();

		return this.root;
	},

	/* the web phone is off / not started / add-on missing: explain, with a
	 * link to its settings */
	offline(login) {
		return set.box(_('Web Phone'), 'phone-call', [
			E('div', { 'class': 'u-sinfo warn' }, [ data.icon('triangle-alert'), E('span', {}, [
				...(login?.failed ? [ _('The router did not answer.'), ' ', _('Reload this page to try again.') ] : [
					login?.error || _('The web phone is not available.'), ' ',
					_('Turn it on under Settings › Phone › Web Phone, then open this page again.')
				])
			]) ]),
			E('div', { 'class': 'u-frow' }, [ E('div', { 'class': 'u-flabel' }), E('div', { 'class': 'u-sacts' }, [
				E('a', { 'class': 'btn cbi-button-action', 'href': L.url(data.PHONE_PAGE) }, [ _('Open Phone settings') ])
			]) ])
		], null, 'wp-off');
	},

	/* the page is on plain http: the microphone is blocked, so offer this
	 * same page over https (the router's own certificate, port 443) */
	insecure() {
		const u = new URL(window.location.href);

		u.protocol = 'https:';
		u.port = '';

		return set.box(_('Web Phone'), 'phone-call', [
			E('div', { 'class': 'u-sinfo warn' }, [ data.icon('triangle-alert'), E('span', {}, [
				_('This page was opened over plain http, and browsers only allow the microphone on secure (https) pages, so calls cannot work here.'), ' ',
				_('Open the secure page instead. The browser warns once about the router\'s own certificate: accept it, then sign in again.')
			]) ]),
			E('div', { 'class': 'u-frow' }, [ E('div', { 'class': 'u-flabel' }), E('div', { 'class': 'u-sacts' }, [
				E('a', { 'class': 'btn cbi-button-action', 'href': u.href }, [ _('Open over https') ])
			]) ])
		], null, 'wp-http');
	},

	build() {
		const audio = this.audio = E('audio', { 'autoplay': '', 'style': 'display:none' });

		this.elStatus = E('span', { 'class': 'u-wp-status' }, [ _('Starting…') ]);
		this.elDot = E('span', { 'class': 'u-wp-dot' });
		this.elPeer = E('div', { 'class': 'u-wp-peer' });
		this.elSub = E('div', { 'class': 'u-wp-sub' });
		this.elInput = E('input', { 'type': 'text', 'class': 'u-wp-input', 'inputmode': 'tel', 'autocomplete': 'off',
			'placeholder': _('Enter a number'), 'aria-label': _('Number to dial'), 'keydown': (ev) => {
				if (ev.key == 'Enter') { ev.preventDefault(); this.dial(); }
			} });

		const pad = E('div', { 'class': 'u-wp-pad' }, PAD.map(([ d, sub ]) => E('button', {
			'type': 'button', 'class': 'u-wp-key', 'click': () => this.press(d) }, [
			E('span', { 'class': 'u-wp-key-d' }, [ d ]), E('span', { 'class': 'u-wp-key-s' }, [ sub ]) ])));

		this.elCall = E('button', { 'type': 'button', 'class': 'u-wp-call', 'title': _('Call'), 'click': () => this.dial() }, [ data.icon('phone-call') ]);
		this.elHangup = E('button', { 'type': 'button', 'class': 'u-wp-hangup', 'title': _('Hang up'), 'click': () => this.hangup() }, [ data.icon('phone') ]);
		this.elAnswer = E('button', { 'type': 'button', 'class': 'u-wp-answer', 'title': _('Answer'), 'click': () => this.answer() }, [ data.icon('phone-call') ]);
		this.elMute = E('button', { 'type': 'button', 'class': 'u-wp-small', 'title': _('Mute'), 'click': () => this.toggleMute() }, [ data.icon('circle-dashed') ]);
		this.elBack = E('button', { 'type': 'button', 'class': 'u-wp-small', 'title': _('Backspace'), 'click': () => this.press(null) }, [ data.icon('x') ]);

		this.elActions = E('div', { 'class': 'u-wp-actions' });
		this.elBanner = E('div', { 'class': 'u-sinfo', 'hidden': '' });

		const num = this.login.extension ? E('div', { 'class': 'u-wp-ext' }, [
			_('This web phone is extension %s. Dial %s from the phone to ring it.').format(this.login.extension, this.login.extension),
			this.login.line_extension ? ' ' + _('Dial %s to ring the phone port.').format(this.login.line_extension) : ''
		]) : '';

		const box = set.box(_('Web Phone'), 'phone-call', [
			this.elBanner,
			E('div', { 'class': 'u-wp-head' }, [ this.elDot, this.elStatus ]),
			E('div', { 'class': 'u-wp-screen' }, [ this.elPeer, this.elSub, this.elInput ]),
			pad,
			this.elActions,
			num,
			audio
		], null, 'wp-dialer');

		box.classList.add('u-wp-dialer');
		dom.content(this.root, [ box, this.help() ]);

		this.showIdle();
	},

	/* ---- UA lifecycle ---- */

	host() { return this.login.host || window.location.hostname; },

	/* the secure port's own page, to accept its certificate */
	portUrl() { return `https://${this.host()}:${this.login.port}/`; },

	connect() {
		const host = this.host();
		/* Asterisk's websocket path (login.ws_path; cortex.voice fills in
		 * an older router's) */
		const url = `wss://${host}:${this.login.port}${this.login.ws_path}`;

		this.ua = new sipua.UA({
			url, user: this.login.username, password: this.login.password, domain: host,
			onstate: (s, d) => this.uaState(s, d),
			onincoming: (c) => this.incoming(c)
		});
		this.ua.start();
	},

	uaState(s, detail) {
		this.elDot.className = `u-wp-dot ${s == 'registered' ? 'ok' : s == 'failed' || s == 'stopped' ? 'bad' : 'wait'}`;
		dom.content(this.elStatus, UA_STATE[s] || s);

		/* a socket that never opens is the untrusted certificate on the
		 * secure port, or a phone service that does not serve the websocket */
		if (s == 'disconnected' && detail == 'cannot connect')
			this.diagnose();
		else if (s == 'registered')
			this.hideBanner();

		if (s == 'failed')
			this.banner('warn', [ _('The web phone could not sign in (%s). Check that it is enabled and that the phone service has started it.').format(detail || _('unknown')) ]);
	},

	/* ask the router whether Asterisk serves the websocket at all; only
	 * then is the certificate the likely cause */
	diagnose() {
		if (this.diagnosing) return;
		this.diagnosing = true;
		Promise.resolve(voice.status()).then((st) => {
			const ws = st?.webphone?.websocket;

			if (ws === false)
				this.banner('warn', [
					_('The phone service is running without the web phone\'s secure websocket, so the browser has nothing to connect to.'), ' ',
					_('Install the voice add-on of this release under Settings › Phone, or restart the router.'), ' ',
					E('a', { 'href': L.url(data.PHONE_PAGE) }, [ _('Open Phone settings') ])
				]);
			else
				this.certHint();
		}).catch(() => this.certHint()).finally(() => { this.diagnosing = false; });
	},

	certHint() {
		this.banner('warn', [
			_('The browser will not connect until it trusts this router\'s certificate on the secure phone port.'), ' ',
			E('a', { 'href': this.portUrl(), 'target': '_blank', 'rel': 'noreferrer' }, [ _('Open the secure port once') ]),
			', ', _('accept the warning, then come back to this page.')
		]);
	},

	banner(kind, body) {
		this.elBanner.className = `u-sinfo ${kind}`;
		this.elBanner.hidden = false;
		dom.content(this.elBanner, [ data.icon(kind == 'warn' ? 'triangle-alert' : 'info'), E('span', {}, body) ]);
	},

	hideBanner() { this.elBanner.hidden = true; },

	/* ---- calls not going through: a check of this browser and the usual
	 * causes (each one met on a real setup) ---- */

	help() {
		this.elChecks = E('ul', { 'class': 'u-wp-checks', 'hidden': '' });

		const item = (title, ...text) => E('li', {}, [ E('strong', {}, [ title ]), ' ', ...text ]);

		return set.box(_('Calls not going through?'), 'info', [ E('div', { 'class': 'u-wp-help' }, [
			E('p', {}, [ _('Check this browser to test the connection to the phone service, the microphone and the network address calls use.') ]),
			E('div', { 'class': 'u-sacts' }, [
				E('button', { 'type': 'button', 'class': 'btn cbi-button-action', 'click': (ev) => this.check(ev.currentTarget) }, [ _('Check this browser') ])
			]),
			this.elChecks,
			this.elCauses = E('details', { 'class': 'u-hw-details' }, [ E('summary', {}, [ _('The usual causes') ]), E('ul', {}, [
				item(_('The browser hides its network address from calls.'),
					_('Some browsers and privacy extensions stop WebRTC from using your home network. Calls then cannot be answered, or connect with no sound, and end with "the browser gave no network address".'), ' ',
					_('Allow private addresses: in Helium and other ungoogled-Chromium browsers, set chrome://flags/#webrtc-ip-handling-policy to "Default public and private interfaces" and relaunch. In Brave, set Settings › Privacy and security › WebRTC IP handling policy to "Default". In uBlock Origin, untick "Prevent WebRTC from leaking local IP addresses".')),
				item(_('The microphone is blocked.'),
					_('Allow it for this page in the browser\'s site settings (the icon left of the address), and allow the browser itself in the computer\'s privacy settings (on a Mac: System Settings › Privacy & Security › Microphone).')),
				item(_('The browser does not trust the secure phone port.'),
					_('It shows "Reconnecting…" and never "Ready".'), ' ',
					E('a', { 'href': this.portUrl(), 'target': '_blank', 'rel': 'noreferrer' }, [ _('Open the secure port once') ]),
					', ', _('accept the warning, then reload this page.')),
				item(_('This computer is not on the home network.'),
					_('Call sound goes straight between this browser and the router, so the computer has to be on the router\'s LAN or WiFi. A VPN to another network breaks it.')),
				item(_('Incoming calls do not ring here, or callers hear nothing.'),
					_('Keep this page open: closed or sleeping tabs do not ring. The phone line has to show "Registered" under Settings › Phone.'), ' ',
					E('a', { 'href': L.url(data.PHONE_PAGE) }, [ _('Open Phone settings') ]))
			]) ])
		]) ], null, 'wp-help');
	},

	/* run the checks; each line says what was found in plain words */
	async check(btn) {
		const rows = [];
		const row = (ok, text) => rows.push(E('li', { 'class': ok === true ? 'ok' : ok === false ? 'warn' : '' }, [
			data.icon(ok === true ? 'circle-check' : ok === false ? 'triangle-alert' : 'info'), E('span', {}, [ text ]) ]));

		btn.disabled = true;
		this.elChecks.hidden = false;
		dom.content(this.elChecks, E('li', {}, [ _('Checking…') ]));

		row(this.ua?.state == 'registered', this.ua?.state == 'registered' ? _('Connected to the phone service.') :
			_('Not connected to the phone service yet: see "secure phone port" below.'));

		let mic = null;

		try { mic = (await navigator.permissions.query({ name: 'microphone' })).state; }
		catch (e) { console.warn('microphone permission:', e); }
		if (mic == 'granted')
			row(true, _('The microphone is allowed for this page.'));
		else if (mic == 'denied')
			row(false, _('The microphone is blocked for this page.'));
		else
			row(null, _('The browser asks for the microphone on the first call.'));

		let addr = null;

		try { addr = await sipua.probeAddress(2000); }
		catch (e) { console.warn('WebRTC probe:', e); }
		row(addr === true ? true : false, addr === true ? _('This browser gives calls a network address.') :
			_('This browser gives calls no network address: see the first item below.'));

		dom.content(this.elChecks, rows);
		if (rows.some((r) => r.className == 'warn')) this.elCauses.open = true;
		btn.disabled = false;
	},

	/* ---- dial pad ---- */

	press(d) {
		if (this.call && this.call.state == 'connected') {
			if (d) { this.call.dtmf(d); this.flashDigit(d); }
			return;
		}
		if (d == null)
			this.elInput.value = this.elInput.value.slice(0, -1);
		else
			this.elInput.value += d;
		this.elInput.focus();
	},

	flashDigit(d) {
		dom.content(this.elSub, _('Sent %s').format(d));
	},

	dial() {
		const target = this.elInput.value.trim();

		if (!target || this.call || !this.ua) return;
		if (this.ua.state != 'registered') {
			this.banner('warn', [ _('Not connected yet — wait for "Ready".') ]);
			return;
		}

		this.ua.call(target).then((c) => this.attach(c));
	},

	/* ---- incoming ---- */

	incoming(c) {
		if (this.call) { c.decline(); return; }	/* busy: one call at a time */
		this.attach(c);
	},

	answer() { this.call?.answer(); },
	hangup() { this.call?.hangup(); },
	toggleMute() {
		if (!this.call) return;
		this.call.mute(!this.call.muted);
		this.elMute.classList.toggle('on', this.call.muted);
	},

	/* ---- a live call ---- */

	attach(c) {
		this.call = c;
		c.on('stream', (ms) => { this.audio.srcObject = ms; this.audio.play?.().catch(() => {}); });
		c.on('state', (s, detail) => this.callState(s, detail));
		this.callState(c.state);
	},

	callState(s, detail) {
		const c = this.call;

		if (!c) return;

		clearInterval(this.timer);

		if (s == 'ended') {
			this.audio.srcObject = null;
			this.call = null;
			dom.content(this.elSub, [ detail ? String(detail) : '' ]);
			setTimeout(() => { if (!this.call) this.showIdle(); }, 1500);
			this.showEnded(c, detail);
			if (String(detail || '').includes(sipua.NO_ADDRESS))
				this.banner('warn', [ _('This browser hides its network address from calls, so the call had no sound path.'), ' ',
					_('See "Calls not going through?" below.') ]);
			return;
		}

		const dir = c.dir == 'in' ? _('Incoming call') : _('Calling');
		/* the number first, as in the call log: some providers send a word
		 * like "Unavailable" as every caller's name. In an array, so
		 * dom.content() makes text of what the caller sent, not HTML */
		const name = c.peer?.name || '';
		const who = c.peer?.number || name || this.elInput.value || _('Unknown');

		dom.content(this.elPeer, [ who, name && name != who ? E('small', {}, [ name ]) : '' ]);
		this.elInput.style.display = 'none';

		if (s == 'ringing' && c.dir == 'in') {
			dom.content(this.elSub, dir);
			this.root.classList.add('ringing');
			this.showIncoming();
		}
		else if (s == 'connected') {
			this.root.classList.remove('ringing');
			this.startTimer();
			this.showInCall();
		}
		else {
			this.root.classList.remove('ringing');
			dom.content(this.elSub, s == 'ending' ? _('Ending…') : dir + '…');
			this.showOutgoing();
		}
	},

	startTimer() {
		const t0 = Date.now();
		const tick = () => dom.content(this.elSub, data.fmtCallDur((Date.now() - t0) / 1000));

		tick();
		this.timer = setInterval(tick, 1000);
	},

	/* ---- action-row layouts ---- */

	showIdle() {
		this.root.classList.remove('ringing');
		this.elInput.style.display = '';
		dom.content(this.elPeer, '');
		dom.content(this.elSub, '');
		dom.content(this.elActions, [ this.elBack, this.elCall ]);
	},
	showEnded(c) {
		dom.content(this.elActions, [ this.elBack, this.elCall ]);
	},
	showOutgoing() { dom.content(this.elActions, [ this.elMute, this.elHangup ]); },
	showIncoming() { dom.content(this.elActions, [ this.elHangup, this.elAnswer ]); },
	showInCall() { this.elMute.classList.remove('on'); dom.content(this.elActions, [ this.elMute, this.elHangup ]); },

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
