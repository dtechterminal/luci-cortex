'use strict';
'require view';
'require dom';
'require ui';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.voice as voice';
'require cortex.sipua as sipua';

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
		this.elBanner = E('div', { 'class': 'u-wp-banner', 'hidden': '' });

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
		dom.content(this.root, box);

		this.showIdle();
	},

	/* ---- UA lifecycle ---- */

	connect() {
		const host = this.login.host || window.location.hostname;
		/* Asterisk's websocket path (login.ws_path; cortex.voice fills in
		 * an older router's) */
		const url = `wss://${host}:${this.login.port}${this.login.ws_path}`;

		/* the secure port's own page, to accept its certificate */
		this.portUrl = `https://${host}:${this.login.port}/`;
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
			E('a', { 'href': this.portUrl, 'target': '_blank', 'rel': 'noreferrer' }, [ _('Open the secure port once') ]),
			', ', _('accept the warning, then come back to this page.')
		]);
	},

	banner(kind, body) {
		this.elBanner.className = `u-wp-banner ${kind}`;
		this.elBanner.hidden = false;
		dom.content(this.elBanner, [ data.icon(kind == 'warn' ? 'triangle-alert' : 'info'), E('span', {}, body) ]);
	},

	hideBanner() { this.elBanner.hidden = true; },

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
			dom.content(this.elSub, detail ? String(detail) : '');
			setTimeout(() => { if (!this.call) this.showIdle(); }, 1500);
			this.showEnded(c, detail);
			return;
		}

		const dir = c.dir == 'in' ? _('Incoming call') : _('Calling');
		const who = c.peer?.name || c.peer?.number || this.elInput.value || _('Unknown');

		dom.content(this.elPeer, who);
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
