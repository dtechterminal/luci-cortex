'use strict';
'require baseclass';

/*
 * A small SIP user agent over a WebSocket (RFC 3261, RFC 7118) for the web
 * phone: it registers with the router's Asterisk and places and answers
 * audio calls through the browser's WebRTC stack. Written for this one
 * server (Asterisk on the LAN, reliable transport, no proxies in between):
 *
 *   REGISTER with digest authentication (RFC 2617 / 8760 MD5), refreshed
 *   before it expires; reconnects with backoff when the socket drops.
 *   Outgoing INVITE (offer in the INVITE, full ICE gathering first, no
 *   trickle), 401/407 retried once with credentials, early media (183),
 *   ACK, CANCEL while ringing, BYE.
 *   Incoming INVITE: 180 Ringing, answer (200 OK retransmitted until the
 *   ACK, RFC 3261 13.3.1.4) or decline; CANCEL; BYE; re-INVITE with an
 *   offer (session refresh); OPTIONS (qualify), UPDATE, INFO, NOTIFY.
 *   DTMF as RFC 4733 events through RTCDTMFSender.
 *
 * One call at a time; a second INVITE gets 486 Busy Here.
 * Licensed to the public under the Apache License 2.0.
 */

const UA_NAME = 'G-2425G web phone';
const ALLOW = 'INVITE, ACK, CANCEL, BYE, OPTIONS, UPDATE, INFO, NOTIFY';
const T1 = 500, TIMEOUT = 32000;

/* ---- MD5 (RFC 1321) of a UTF-8 string, as hex ---- */

const MD5_K = new Uint32Array(64).map((_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000));
const MD5_R = [ 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
	5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
	4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
	6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21 ];

function md5(str) {
	const m = new TextEncoder().encode(str);
	const n = m.length;
	const blocks = ((n + 8) >>> 6) + 1;
	const w = new Uint32Array(blocks * 16);

	for (let i = 0; i < n; i++)
		w[i >> 2] |= m[i] << ((i % 4) * 8);
	w[n >> 2] |= 0x80 << ((n % 4) * 8);
	w[blocks * 16 - 2] = (n * 8) >>> 0;
	w[blocks * 16 - 1] = Math.floor(n / 0x20000000);

	let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;

	for (let o = 0; o < w.length; o += 16) {
		let A = a0, B = b0, C = c0, D = d0;

		for (let i = 0; i < 64; i++) {
			let F, g;

			if (i < 16) { F = (B & C) | (~B & D); g = i; }
			else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
			else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
			else { F = C ^ (B | ~D); g = (7 * i) % 16; }

			F = ((F >>> 0) + A + MD5_K[i] + w[o + g]) >>> 0;
			A = D; D = C; C = B;
			B = (B + ((F << MD5_R[i]) | (F >>> (32 - MD5_R[i])))) >>> 0;
		}

		a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
	}

	return [ a0, b0, c0, d0 ].map((x) => [ 0, 8, 16, 24 ].map((s) => ((x >>> s) & 0xff).toString(16).padStart(2, '0')).join('')).join('');
}

/* ---- messages ---- */

const COMPACT = { i: 'call-id', m: 'contact', e: 'content-encoding', l: 'content-length', c: 'content-type',
	f: 'from', s: 'subject', k: 'supported', t: 'to', v: 'via' };
/* headers whose comma-separated values are separate entries */
const LISTS = [ 'via', 'route', 'record-route', 'contact' ];

function rnd(n) {
	const a = new Uint8Array(n);
	const abc = 'abcdefghijklmnopqrstuvwxyz0123456789';

	crypto.getRandomValues(a);
	return Array.from(a, (x) => abc[x % abc.length]).join('');
}

/* split "a, <b,c>, \"d,e\" f" at the commas outside <> and quotes */
function splitList(v) {
	const out = [];
	let cur = '', q = false, lt = 0;

	for (const ch of v) {
		if (ch == '"') q = !q;
		else if (!q && ch == '<') lt++;
		else if (!q && ch == '>') lt--;
		if (ch == ',' && !q && lt <= 0) { out.push(cur.trim()); cur = ''; continue; }
		cur += ch;
	}
	if (cur.trim() != '') out.push(cur.trim());
	return out;
}

function parse(text) {
	const sep = text.indexOf('\r\n\r\n');
	const head = sep < 0 ? text : text.slice(0, sep);
	const lines = head.replace(/\r\n[ \t]+/g, ' ').split('\r\n');
	const first = lines.shift() || '';
	const msg = { headers: {}, body: sep < 0 ? '' : text.slice(sep + 4) };
	let m;

	if ((m = /^SIP\/2\.0 ([0-9]{3}) ?(.*)$/.exec(first))) { msg.status = +m[1]; msg.reason = m[2]; }
	else if ((m = /^([A-Za-z]+) (\S+) SIP\/2\.0$/.exec(first))) { msg.method = m[1].toUpperCase(); msg.uri = m[2]; }
	else return null;

	for (const l of lines) {
		const i = l.indexOf(':');

		if (i <= 0) continue;

		let name = l.slice(0, i).trim().toLowerCase();

		name = COMPACT[name] || name;

		const val = l.slice(i + 1).trim();

		(msg.headers[name] = msg.headers[name] || []).push(...(LISTS.includes(name) ? splitList(val) : [ val ]));
	}

	const cl = msg.headers['content-length'];

	if (cl && +cl[0] >= 0) {
		const b = new TextEncoder().encode(msg.body);

		if (b.length > +cl[0]) msg.body = new TextDecoder().decode(b.slice(0, +cl[0]));
	}

	return msg;
}

function hdr(msg, name) {
	return (msg.headers[name] || [])[0];
}

function build(first, headers, body) {
	body = body || '';
	return `${first}\r\n${headers.filter(Boolean).join('\r\n')}\r\nContent-Length: ${new TextEncoder().encode(body).length}\r\n\r\n${body}`;
}

/* the tag parameter of a From/To value */
function tagOf(v) {
	if (!v) return null;

	const tail = v.includes('>') ? v.slice(v.lastIndexOf('>')) : v;
	const m = /;\s*tag=([^;\s,]+)/i.exec(tail);

	return m ? m[1] : null;
}

/* the URI of a name-addr ("Name" <sip:x@y>;p) or addr-spec (sip:x@y;p) */
function uriOf(v) {
	if (!v) return null;

	const lt = v.indexOf('<');

	if (lt >= 0) return v.slice(lt + 1, v.indexOf('>', lt));
	return v.split(';')[0].trim();
}

/* { name, number } of a From / P-Asserted-Identity value */
function peerOf(v) {
	if (!v) return { name: '', number: '' };

	const nm = /^\s*"((?:[^"\\]|\\.)*)"/.exec(v) || /^\s*([^<"]+?)\s*</.exec(v);
	const u = uriOf(v) || '';
	const num = /^(?:sips?|tel):([^@;>]+)/i.exec(u);

	return { name: nm ? nm[1].replace(/\\(.)/g, '$1') : '', number: num ? decodeURIComponent(num[1]) : u };
}

function cseqOf(msg) {
	const m = /^\s*([0-9]+)\s+([A-Za-z]+)/.exec(hdr(msg, 'cseq') || '');

	return m ? { seq: +m[1], method: m[2].toUpperCase() } : { seq: 0, method: '' };
}

function branchOf(via) {
	const m = /;\s*branch=([^;\s,]+)/i.exec(via || '');

	return m ? m[1] : null;
}

function challenge(v) {
	const p = {};
	const re = /([A-Za-z0-9-]+)\s*=\s*("((?:[^"\\]|\\.)*)"|[^,\s]+)/g;
	let m;

	v = (v || '').replace(/^\s*Digest\s+/i, '');
	while ((m = re.exec(v)))
		p[m[1].toLowerCase()] = m[3] != null ? m[3] : m[2];
	return p;
}

/* the Authorization / Proxy-Authorization header for a 401 / 407 */
function digest(resp, method, uri, user, password, cnonce) {
	const proxy = resp.status == 407;
	const p = challenge(hdr(resp, proxy ? 'proxy-authenticate' : 'www-authenticate'));
	const nc = '00000001';
	const alg = p.algorithm || 'MD5';

	cnonce = cnonce || rnd(16);

	let ha1 = md5(`${user}:${p.realm || ''}:${password}`);

	if (/^md5-sess$/i.test(alg)) ha1 = md5(`${ha1}:${p.nonce}:${cnonce}`);

	const ha2 = md5(`${method}:${uri}`);
	const qop = (p.qop || '').split(',').map((x) => x.trim().toLowerCase()).includes('auth') ? 'auth' : null;
	const r = qop ? md5(`${ha1}:${p.nonce}:${nc}:${cnonce}:${qop}:${ha2}`) : md5(`${ha1}:${p.nonce}:${ha2}`);
	let v = `Digest username="${user}", realm="${p.realm || ''}", nonce="${p.nonce || ''}", uri="${uri}", response="${r}", algorithm=${alg}`;

	if (qop) v += `, qop=${qop}, nc=${nc}, cnonce="${cnonce}"`;
	if (p.opaque != null) v += `, opaque="${p.opaque}"`;
	return `${proxy ? 'Proxy-Authorization' : 'Authorization'}: ${v}`;
}

const hasCandidate = (pc) => /\r?\na=candidate:/.test(pc.localDescription?.sdp || '');

/* how a call ends when the browser hides every address from WebRTC (a
 * WebRTC IP policy of "public interface only", a privacy extension):
 * webphone.js matches it to point at its help */
const NO_ADDRESS = 'the browser gave no network address for the call audio';

/*
 * Resolves once ICE gathering is complete, or after ms (the LAN answers
 * fast) when the description holds a candidate by then; without one it
 * waits for the first, up to max ms in all. Asterisk takes no trickled
 * candidates: an offer or answer sent without any gives a call that
 * connects with no audio ("ICE not completed").
 */
function gathered(pc, ms, max) {
	return new Promise((resolve) => {
		if (pc.iceGatheringState == 'complete') return resolve();

		const t0 = Date.now();
		const t = setTimeout(soft, ms), tmax = setTimeout(done, max);

		function soft() { if (hasCandidate(pc)) done(); }
		function done() {
			clearTimeout(t);
			clearTimeout(tmax);
			pc.removeEventListener('icegatheringstatechange', check);
			pc.removeEventListener('icecandidate', cand);
			resolve();
		}
		function check() { if (pc.iceGatheringState == 'complete') done(); }
		function cand() { if (Date.now() - t0 >= ms && hasCandidate(pc)) done(); }
		pc.addEventListener('icegatheringstatechange', check);
		pc.addEventListener('icecandidate', cand);
	});
}

/*
 * Whether this browser gives WebRTC a network address at all, without the
 * microphone: a data channel is enough to start gathering. The same test a
 * call makes before it sends its offer or answer.
 */
async function probeAddress(ms) {
	const pc = new RTCPeerConnection({ iceServers: [] });

	try {
		pc.createDataChannel('probe');
		await pc.setLocalDescription(await pc.createOffer());
		await gathered(pc, ms, ms * 2);
		return hasCandidate(pc);
	}
	finally {
		pc.close();
	}
}

/* ---- a call ---- */

class Call {
	constructor(ua, dir) {
		this.ua = ua;
		this.dir = dir;
		this.state = 'new';
		this.localTag = rnd(10);
		this.localSeq = Math.floor(Math.random() * 10000) + 1;
		this.routes = [];
		this.listeners = {};
		this.peer = { name: '', number: '' };
	}

	on(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); return this; }
	emit(ev, ...a) { (this.listeners[ev] || []).forEach((fn) => { try { fn(...a); } catch (e) { console.error(e); } }); }

	setState(s, detail) {
		if (this.state == 'ended') return;
		this.state = s;
		if (s == 'connected' && !this.started) this.started = Date.now();
		this.emit('state', s, detail);
	}

	async media() {
		this.stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
		if (this.state == 'ended') { this.stream.getTracks().forEach((t) => t.stop()); throw new Error('ended'); }
		this.pc = new RTCPeerConnection({ iceServers: [], bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require' });
		this.stream.getTracks().forEach((t) => this.pc.addTrack(t, this.stream));
		this.pc.ontrack = (ev) => this.emit('stream', ev.streams[0] || new MediaStream([ ev.track ]));
	}

	async localSdp(kind) {
		const d = kind == 'offer' ? await this.pc.createOffer() : await this.pc.createAnswer();

		await this.pc.setLocalDescription(d);
		await gathered(this.pc, 3000, 10000);
		if (!hasCandidate(this.pc))
			throw new Error(`${NO_ADDRESS} (its WebRTC IP setting or a privacy extension hides it)`);
		return this.pc.localDescription.sdp;
	}

	routeHeaders() { return this.routes.map((r) => `Route: ${r}`); }

	/* a request inside the dialog */
	inDialog(method, extra, body, cb) {
		return this.ua.request(method, this.remoteTarget, [ ...this.routeHeaders(), `From: ${this.localHdr}`, `To: ${this.remoteHdr}`,
			`Call-ID: ${this.callId}`, `CSeq: ${++this.localSeq} ${method}`, ...(extra || []) ], body, cb || (() => {}));
	}

	/* ---- outgoing ---- */

	sendInvite(auth) {
		this.inviteSeq = ++this.localSeq;
		this.inviteAuth = !!auth;

		const t = this.ua.request('INVITE', this.remoteUri, [ `From: ${this.localHdr}`, `To: <${this.remoteUri}>`, `Call-ID: ${this.callId}`,
			`CSeq: ${this.inviteSeq} INVITE`, `Contact: ${this.ua.contact()}`, `Allow: ${ALLOW}`, 'Content-Type: application/sdp', auth ],
			this.offer, (r) => this.inviteResponse(r));

		this.inviteBranch = t.branch;
		this.provisional = false;
	}

	inviteResponse(r) {
		if (r.status < 200) {
			if (r.status == 100) return;
			this.provisional = true;
			if (this.cancelling) return this.sendCancel();
			if (r.body && /application\/sdp/i.test(hdr(r, 'content-type') || '') && this.pc?.signalingState == 'have-local-offer')
				this.pc.setRemoteDescription({ type: 'answer', sdp: r.body }).then(() => { this.early = true; this.emit('early'); }).catch(() => {});
			this.setState('ringing', r.status == 183 ? 'early' : null);
			return;
		}

		if (r.status < 300) {
			this.remoteHdr = hdr(r, 'to');
			this.remoteTarget = uriOf(hdr(r, 'contact')) || this.remoteUri;
			this.routes = (r.headers['record-route'] || []).slice().reverse();
			this.ack2xx();
			if (this.state == 'ended' || this.cancelling) {
				/* the 200 crossed our CANCEL: end the call properly */
				this.inDialog('BYE');
				return this.end('cancelled');
			}
			if (r.body && this.pc?.signalingState == 'have-local-offer')
				this.pc.setRemoteDescription({ type: 'answer', sdp: r.body }).catch((e) => this.hangup(`bad answer: ${e.message}`));
			this.setState('connected');
			return;
		}

		/* a final failure: ACK it in the INVITE's transaction */
		this.ua.sendRaw('ACK', this.remoteUri, [ `From: ${this.localHdr}`, `To: ${hdr(r, 'to')}`, `Call-ID: ${this.callId}`,
			`CSeq: ${this.inviteSeq} ACK` ], '', this.inviteBranch);

		if ((r.status == 401 || r.status == 407) && !this.inviteAuth && !this.cancelling && this.state != 'ended')
			return this.sendInvite(digest(r, 'INVITE', this.remoteUri, this.ua.o.user, this.ua.o.password));

		this.end(r.status == 487 ? 'cancelled' : `${r.status} ${r.reason}`.trim(), r.status);
	}

	ack2xx() {
		this.ua.sendRaw('ACK', this.remoteTarget, [ ...this.routeHeaders(), `From: ${this.localHdr}`, `To: ${this.remoteHdr}`,
			`Call-ID: ${this.callId}`, `CSeq: ${this.inviteSeq} ACK` ], '');
	}

	sendCancel() {
		this.ua.request('CANCEL', this.remoteUri, [ `From: ${this.localHdr}`, `To: <${this.remoteUri}>`, `Call-ID: ${this.callId}`,
			`CSeq: ${this.inviteSeq} CANCEL` ], '', () => {}, this.inviteBranch);
		/* no 487 in time: give up on our side */
		this.cancelTimer = setTimeout(() => this.end('cancelled'), 5000);
	}

	/* ---- incoming ---- */

	async answer() {
		if (this.dir != 'in' || this.state != 'ringing') return;
		this.setState('answering');

		try {
			await this.media();
			await this.pc.setRemoteDescription({ type: 'offer', sdp: this.offer });

			const sdp = await this.localSdp('answer');

			if (this.state == 'ended') return;
			this.sendFinal(this.invite, sdp);
		}
		catch (e) {
			if (this.state == 'ended') return;
			this.ua.reply(this.invite, 488, 'Not Acceptable Here', this);
			this.end(`cannot answer: ${e.message}`);
		}
	}

	/* 200 OK with an answer, retransmitted until the ACK */
	sendFinal(req, sdp) {
		const text = this.ua.reply(req, 200, 'OK', this, [ 'Content-Type: application/sdp' ], sdp);
		let wait = T1;
		const t0 = Date.now();

		clearTimeout(this.okTimer);
		this.acked = false;

		const again = () => {
			if (this.acked || this.state == 'ended') return;
			if (Date.now() - t0 >= TIMEOUT) {
				this.inDialog('BYE');
				return this.end('no ACK');
			}
			this.ua.sendText(text);
			wait = Math.min(wait * 2, 4000);
			this.okTimer = setTimeout(again, wait);
		};

		this.okTimer = setTimeout(again, wait);
	}

	gotAck() {
		this.acked = true;
		clearTimeout(this.okTimer);
		if (this.state == 'answering') this.setState('connected');
	}

	async reinvite(req) {
		this.remoteSeq = cseqOf(req).seq;
		if (!req.body || !this.pc) return this.ua.reply(req, 488, 'Not Acceptable Here', this);

		try {
			await this.pc.setRemoteDescription({ type: 'offer', sdp: req.body });
			this.sendFinal(req, await this.localSdp('answer'));
		}
		catch (e) {
			this.ua.reply(req, 488, 'Not Acceptable Here', this);
		}
	}

	decline() {
		if (this.dir == 'in' && this.state == 'ringing') {
			this.ua.reply(this.invite, 486, 'Busy Here', this);
			this.end('declined');
		}
	}

	/* ---- both ---- */

	hangup(reason) {
		if (this.state == 'ended') return;
		if (this.dir == 'in' && this.state == 'ringing') return this.decline();
		if (this.dir == 'out' && this.state != 'connected') {
			if (this.cancelling) return;
			this.cancelling = true;
			this.setState('ending');
			if (this.provisional) this.sendCancel();
			else this.cancelTimer = setTimeout(() => this.end('cancelled'), 5000);
			return;
		}
		if (this.dir == 'in' && this.state == 'answering') {
			/* our 200 is out: wait for its ACK no longer, end with a BYE */
			clearTimeout(this.okTimer);
		}
		this.inDialog('BYE');
		this.end(reason || 'hung up');
	}

	dtmf(digits) {
		const s = this.pc?.getSenders().find((x) => x.track && x.track.kind == 'audio');

		if (s?.dtmf && /^[0-9A-D*#,]+$/i.test(digits)) s.dtmf.insertDTMF(digits, 120, 70);
	}

	mute(on) {
		this.stream?.getAudioTracks().forEach((t) => { t.enabled = !on; });
		this.muted = !!on;
	}

	end(reason, status) {
		if (this.state == 'ended') return;
		clearTimeout(this.okTimer);
		clearTimeout(this.cancelTimer);
		this.stream?.getTracks().forEach((t) => t.stop());
		try { this.pc?.close(); } catch (e) {}
		this.ua.calls.delete(this.callId);
		this.state = 'ended';
		this.emit('state', 'ended', reason, status);
	}
}

/* ---- the user agent ---- */

class UA {
	/*
	 * o: { url (wss://...), user, password, domain, onstate(state, detail),
	 *      onincoming(call), log(dir, text) }
	 * states: connecting, registered, failed, disconnected, stopped
	 */
	constructor(o) {
		this.o = o;
		this.calls = new Map();
		this.tx = new Map();
		this.host = `${rnd(12)}.invalid`;
		this.cuser = rnd(10);
		this.regCallId = rnd(24);
		this.regTag = rnd(10);
		this.regSeq = 0;
		this.retry = 0;
		this.state = 'stopped';
	}

	setState(s, detail) {
		this.state = s;
		this.detail = detail;
		this.o.onstate?.(s, detail);
	}

	contact() { return `<sip:${this.cuser}@${this.host};transport=ws>`; }
	aor() { return `sip:${this.o.user}@${this.o.domain}`; }

	start() {
		this.stopped = false;
		this.connect();
	}

	stop() {
		this.stopped = true;
		clearTimeout(this.regTimer);
		clearTimeout(this.reconnectTimer);
		for (const c of [ ...this.calls.values() ]) c.hangup();
		try { if (this.registered) this.register(0); } catch (e) {}
		const ws = this.ws;

		this.ws = null;
		setTimeout(() => { try { ws?.close(); } catch (e) {} }, 300);
		this.setState('stopped');
	}

	connect() {
		this.setState('connecting');

		let ws;

		try { ws = new WebSocket(this.o.url, 'sip'); }
		catch (e) { return this.lost(null, e.message); }

		this.ws = ws;
		ws.onopen = () => { this.retry = 0; this.register(); };
		ws.onmessage = (ev) => { if (typeof ev.data == 'string') this.receive(ev.data); };
		ws.onclose = (ev) => this.lost(ws, ev.code == 1006 ? 'cannot connect' : `closed (${ev.code})`);
	}

	lost(ws, why) {
		if (ws && this.ws !== ws) return;
		this.ws = null;
		this.registered = false;
		clearTimeout(this.regTimer);
		for (const [ , t ] of this.tx) clearTimeout(t.timer);
		this.tx.clear();
		for (const c of [ ...this.calls.values() ]) c.end('connection lost');
		if (this.stopped) return;
		this.setState('disconnected', why);
		this.reconnectTimer = setTimeout(() => this.connect(), Math.min(30000, 2000 * 2 ** this.retry++));
	}

	sendText(text) {
		this.o.log?.('out', text);
		if (this.ws?.readyState === 1) this.ws.send(text);
	}

	/* a request outside a transaction (ACK); branch: the INVITE's for a
	 * non-2xx ACK */
	sendRaw(method, uri, headers, body, branch) {
		const text = build(`${method} ${uri} SIP/2.0`, [ `Via: SIP/2.0/WSS ${this.host};branch=${branch || 'z9hG4bK' + rnd(16)}`,
			'Max-Forwards: 70', ...headers, `User-Agent: ${UA_NAME}` ], body);

		this.sendText(text);
		return text;
	}

	/* a client transaction: cb(response) for every response; one final
	 * response or a local 408 after 32 s */
	request(method, uri, headers, body, cb, branch) {
		branch = branch || 'z9hG4bK' + rnd(16);

		const key = `${branch} ${method}`;
		const t = { cb, timer: setTimeout(() => {
			this.tx.delete(key);
			cb({ status: 408, reason: 'Request Timeout', headers: {}, body: '', local: true });
		}, TIMEOUT) };

		this.tx.set(key, t);
		this.sendRaw(method, uri, headers, body, branch);
		return { branch };
	}

	/* a response to req; call: its dialog (To tag, Contact); returns the text */
	reply(req, status, reason, call, extra, body) {
		let to = hdr(req, 'to') || '';

		if (status > 100 && !tagOf(to)) to += `;tag=${call ? call.localTag : rnd(10)}`;

		const inv = req.method == 'INVITE' && status > 100 && status < 300;
		const text = build(`SIP/2.0 ${status} ${reason}`, [
			...(req.headers.via || []).map((v) => `Via: ${v}`),
			...(inv ? (req.headers['record-route'] || []).map((r) => `Record-Route: ${r}`) : []),
			`From: ${hdr(req, 'from')}`, `To: ${to}`, `Call-ID: ${hdr(req, 'call-id')}`, `CSeq: ${hdr(req, 'cseq')}`,
			inv ? `Contact: ${this.contact()}` : null, `Allow: ${ALLOW}`, `User-Agent: ${UA_NAME}`, ...(extra || []) ], body);

		this.sendText(text);
		return text;
	}

	register(expires) {
		if (expires == null) expires = 600;
		clearTimeout(this.regTimer);

		const send = (auth) => {
			this.request('REGISTER', `sip:${this.o.domain}`, [ `From: <${this.aor()}>;tag=${this.regTag}`, `To: <${this.aor()}>`,
				`Call-ID: ${this.regCallId}`, `CSeq: ${++this.regSeq} REGISTER`, `Contact: ${this.contact()};expires=${expires}`,
				`Expires: ${expires}`, `Allow: ${ALLOW}`, auth ], '', (r) => {
				if (r.status < 200 || this.stopped && expires) return;
				if ((r.status == 401 || r.status == 407) && !auth)
					return send(digest(r, 'REGISTER', `sip:${this.o.domain}`, this.o.user, this.o.password));
				if (expires == 0) { this.registered = false; return; }
				if (r.status < 300) {
					let exp = expires;

					for (const c of r.headers.contact || []) {
						const m = /;\s*expires=([0-9]+)/i.exec(c);

						if (m && uriOf(c)?.includes(this.cuser)) exp = +m[1];
					}
					if (+(hdr(r, 'expires') || 0) > 0 && !(r.headers.contact || []).length) exp = +hdr(r, 'expires');
					this.registered = true;
					this.setState('registered');
					this.regTimer = setTimeout(() => this.register(), Math.max(30, exp * 0.8) * 1000);
					return;
				}
				this.registered = false;
				this.setState('failed', `${r.status} ${r.reason}`.trim());
				this.regTimer = setTimeout(() => this.register(), 60000);
			});
		};

		send(null);
	}

	/* an outgoing call to a number or a SIP URI */
	async call(target) {
		const c = new Call(this, 'out');

		target = String(target).trim();
		c.callId = rnd(24);
		c.remoteUri = /^sips?:/i.test(target) ? target : (target.includes('@') ? `sip:${target}` : `sip:${target}@${this.o.domain}`);
		c.remoteTarget = c.remoteUri;
		c.localHdr = `<${this.aor()}>;tag=${c.localTag}`;
		c.peer = peerOf(`<${c.remoteUri}>`);
		this.calls.set(c.callId, c);
		c.setState('calling');

		try {
			await c.media();
			c.offer = await c.localSdp('offer');
		}
		catch (e) {
			c.end(e.message.startsWith(NO_ADDRESS) ? e.message : `microphone: ${e.message}`);
			return c;
		}

		if (c.state == 'ended') return c;
		if (c.cancelling) { c.end('cancelled'); return c; }
		c.sendInvite(null);
		return c;
	}

	receive(text) {
		this.o.log?.('in', text);

		/* keep-alive CRLFs (RFC 5626) */
		if (/^\s*$/.test(text)) return;

		const m = parse(text);

		if (!m) return;
		if (m.status) return this.onResponse(m);
		this.onRequest(m);
	}

	onResponse(r) {
		const key = `${branchOf(hdr(r, 'via'))} ${cseqOf(r).method}`;
		const t = this.tx.get(key);

		if (!t) {
			/* a retransmitted 2xx to our INVITE: ACK it again */
			const c = this.calls.get(hdr(r, 'call-id'));

			if (c && cseqOf(r).method == 'INVITE' && r.status >= 200 && r.status < 300 && c.remoteHdr) c.ack2xx();
			return;
		}
		if (r.status >= 200) {
			clearTimeout(t.timer);
			this.tx.delete(key);
		}
		t.cb(r);
	}

	onRequest(m) {
		const c = this.calls.get(hdr(m, 'call-id'));

		switch (m.method) {
		case 'INVITE':
			if (c) {
				/* a retransmitted initial INVITE, or a re-INVITE in the dialog */
				if (!tagOf(hdr(m, 'to'))) { if (c.state == 'ringing') this.reply(m, 180, 'Ringing', c); return; }
				return c.reinvite(m);
			}
			if ([ ...this.calls.values() ].some((x) => x.state != 'ended'))
				return this.reply(m, 486, 'Busy Here');
			if (!/application\/sdp/i.test(hdr(m, 'content-type') || '') || !m.body)
				return this.reply(m, 488, 'Not Acceptable Here');
			{
				const n = new Call(this, 'in');

				n.callId = hdr(m, 'call-id');
				n.invite = m;
				n.offer = m.body;
				n.remoteHdr = hdr(m, 'from');
				n.localHdr = `${hdr(m, 'to')};tag=${n.localTag}`;
				n.remoteTarget = uriOf(hdr(m, 'contact')) || uriOf(hdr(m, 'from'));
				n.routes = (m.headers['record-route'] || []).slice();
				n.remoteSeq = cseqOf(m).seq;
				n.peer = peerOf(hdr(m, 'p-asserted-identity') || hdr(m, 'from'));
				this.calls.set(n.callId, n);
				this.reply(m, 180, 'Ringing', n);
				n.setState('ringing');
				this.o.onincoming?.(n);
			}
			return;

		case 'ACK':
			if (c) c.gotAck();
			return;

		case 'CANCEL':
			this.reply(m, c ? 200 : 481, c ? 'OK' : 'Call/Transaction Does Not Exist');
			if (c && c.dir == 'in' && (c.state == 'ringing' || c.state == 'answering')) {
				this.reply(c.invite, 487, 'Request Terminated', c);
				c.end('the caller hung up');
			}
			return;

		case 'BYE':
			this.reply(m, c ? 200 : 481, c ? 'OK' : 'Call/Transaction Does Not Exist', c);
			if (c) c.end('the other side hung up');
			return;

		case 'OPTIONS':
			return this.reply(m, 200, 'OK', null, [ 'Accept: application/sdp' ]);

		case 'UPDATE':
			/* no offers in UPDATE: we only ever send one in the INVITE */
			return this.reply(m, m.body ? 488 : 200, m.body ? 'Not Acceptable Here' : 'OK', c);

		case 'INFO':
		case 'NOTIFY':
		case 'MESSAGE':
			return this.reply(m, 200, 'OK', c);

		default:
			return this.reply(m, 405, 'Method Not Allowed');
		}
	}
}

return baseclass.extend({
	UA: UA,
	NO_ADDRESS: NO_ADDRESS,
	probeAddress: probeAddress,
	md5: md5,
	digest: digest,
	parse: parse,
	peerOf: peerOf,
	uriOf: uriOf,
	tagOf: tagOf
});
