// The world of these tests: a clock that only runs when told to, files in
// memory, and one bus both daemons sit on. Nothing leaves this process.
'use strict';

// kept in the global scope: each daemon's program loads this module anew
const W = global.WORLD ??= {
	ms: 1000000, timers: [], files: {}, objs: {}, sent: [], notes: [], subs: [], lists: [],
	here: {}, recorder: false, watched: [], dumps: 0, asked: [], answers: {}, denied: {}, rt: {}, wifi: {}, uci: {}, reads: 0, slow: 0,
	viewers: 0, bus: true, rpcd: true, nl: null, nl_cmds: null, nl_missing: false, signals: {}
};

export function world() {
	return W;
};

function add(ms, cb, every) {
	const t = {
		at: null, every, cb,
		set: function(v) { this.at = v < 0 ? null : W.ms + v; return true; },
		cancel: function() { this.at = null; return true; },
		remaining: function() { return this.at == null ? -1 : max(0, this.at - W.ms); }
	};

	t.set(ms);
	push(W.timers, t);

	return t;
}

export function timer(ms, cb) {
	return add(ms, cb, null);
};

export function interval(ms, cb) {
	return add(ms, cb, ms);
};

// lets ms pass, running what falls due in order
export function pass(ms) {
	const end = W.ms + ms;

	for (;;) {
		let n = null;

		for (let t in W.timers)
			if (t.at != null && t.at <= end && (n == null || t.at < n.at))
				n = t;

		if (!n)
			break;

		W.ms = max(W.ms, n.at);
		n.at = n.every ? n.at + n.every : null;
		n.cb();
	}

	W.ms = end;
};

// a ubus event, to every listener of that name
export function event(name, data) {
	push(W.sent, { name, data });

	for (let l in W.lists)
		if (l.name == name)
			l.cb(name, data);
};

// a notification of an object, to whoever subscribed to it
export function tell(obj, name, data) {
	for (let s in W.subs)
		if (obj in s.objs)
			s.cb({ type: name, data });
};

// somebody opens or closes a page
export function viewers(n) {
	W.viewers = n;
	W.objs['cortex.live']?.cb();
};

// a page opens or closes the stream of its own
export function stream(name, n) {
	W.here[name] = n;
	W.objs[name]?.cb();
};
