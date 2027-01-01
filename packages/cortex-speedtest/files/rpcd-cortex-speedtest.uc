// rpcd ucode plugin: object "cortex.speedtest".
//
//   start        { server? }  (an id, or "multi"; without it: as in the settings)
//                             -> { ok, job } | { ok: false, error: "running", job }
//   status                    -> { job, state: running|done|failed|cancelled|idle,
//                                  phase: start|select|latency|download|upload,
//                                  progress 0..1, mbps (live), down, up, latency,
//                                  jitter, server (the nearest: latency),
//                                  servers: [ { id, name, sponsor, rtt, down, up,
//                                  stalled } ] (all that were used), iface, gateway, live: {down, up}, ... }
//   cancel                    -> { ok }
//   history      { limit? }   -> { results: [ newest first ] }
//   get_schedule              -> { enabled, interval, hours, time, weekday, cron,
//                                  choices: { intervals, hours, defaults } }
//                                  engine: { server: null (several) | { id, name, sponsor },
//                                            servers: how many "several" are }
//   get_servers               -> { servers: [ nearby, for set_server ], loading }
//   set_server   { server }   -> { ok, staged } | { ok: false, error } (an id from
//                                  get_servers, or "multi")
//   set_schedule { enabled, interval: daily|weekly|hours, hours?, time?, weekday? }
//                             -> { ok, staged } | { ok: false, error, fields }
//
// status only reads the file the test process rewrites every 250 ms, so it
// is cheap to poll. set_schedule stages uci "cortex-speedtest" in the
// caller's session (LuCI's Save & Apply applies it); the init script then
// rewrites the crontab line.
// Licensed under the GNU General Public License v2.0 only.
'use strict';

import { readfile, writefile, popen, stat, mkdir } from 'fs';
import { connect } from 'ubus';
import { cursor } from 'uci';
import * as st from 'cortex.speedtest';

const ubus = connect();
const CONF = 'cortex-speedtest';
const RUN = st.RUN_DIR;
const HISTORY = st.HISTORY;

function alive(pid) {
	const cmd = pid > 0 ? readfile(`/proc/${pid}/cmdline`) : null;

	return cmd != null && index(cmd, 'cortex-speedtest') >= 0;
}

function status() {
	let s;

	try { s = json(readfile(`${RUN}/status.json`) ?? ''); } catch (e) { s = null; }

	if (type(s) != 'object')
		return { state: 'idle' };

	if (s.state == 'running') {
		const pid = +(readfile(`${RUN}/pid`) ?? 0);

		/* started less than 15 s ago without a pid yet: still coming up */
		if (!alive(pid) && !(pid == 0 && time() - (s.updated ?? 0) < 15)) {
			s.state = 'failed';
			s.error = 'the test process stopped unexpectedly';
		}
	}

	return s;
}

function schedule(c) {
	const s = c.get_all(CONF, 'schedule') ?? {};
	const v = st.check_schedule(s);

	return v.error ? st.check_schedule({}) : v;
}

/* stage values in uci cortex-speedtest.<section>, in the caller's session */
function stage(req, section, values) {
	const sid = req.args?.ubus_rpc_session;
	const c = cursor();
	const exists = c.get(CONF, section) != null;
	const calls = exists ? [] : [ [ 'add', { config: CONF, type: section, name: section } ] ];

	push(calls, [ 'set', { config: CONF, section: section, values: values } ]);

	let i = 0;

	function step(rc) {
		if (rc != null && rc != 0)
			return req.reply({ ok: false, error: `uci ${calls[i - 1][0]} failed (${rc})` });

		if (i >= length(calls))
			return req.reply({ ok: true, staged: true, session: sid != null });

		const c2 = calls[i++];

		return ubus.defer('uci', c2[0], sid ? { ...c2[1], ubus_rpc_session: sid } : c2[1], (rc2) => step(rc2));
	}

	return step(null);
}

/* the nearby servers of the last list that was fetched, in RAM */
function servers() {
	const f = `${RUN}/${st.SERVERS}`;
	let l;

	try { l = json(readfile(f) ?? ''); } catch (e) { l = null; }

	return { list: type(l) == 'array' ? l : [], age: time() - (stat(f)?.mtime ?? 0) };
}

const SERVERS_AGE = 86400;	/* s: an older list is fetched again */

const methods = {
	start: {
		args: { server: '' },
		call: function(req) {
			const sv = req.args?.server;

			if (sv != null && sv != '' && sv != st.SERVER_MULTI && !match('' + sv, /^[0-9]+$/))
				return { ok: false, error: 'server must be multi or a speedtest.net server id' };

			const p = popen(`/usr/sbin/cortex-speedtest start --trigger manual${sv ? ` --server ${sv}` : ''}`);
			const out = p ? p.read('all') : '';

			p?.close();

			let r;

			try { r = json(out); } catch (e) { r = null; }

			return type(r) == 'object' ? r : { ok: false, error: 'could not start the test' };
		}
	},

	status: {
		call: function() {
			return status();
		}
	},

	cancel: {
		call: function() {
			const s = status();

			if (s.state != 'running')
				return { ok: false, error: 'no test is running' };

			writefile(`${RUN}/cancel`, '');

			return { ok: true, job: s.job };
		}
	},

	history: {
		args: { limit: 0 },
		call: function(req) {
			const lim = +(req.args?.limit ?? 0);

			if (!(lim >= 0 && lim <= st.HISTORY_MAX))
				return { ok: false, error: `limit must be 0 to ${st.HISTORY_MAX}` };

			return { results: reverse(st.history_read(HISTORY, lim || st.HISTORY_MAX)) };
		}
	},

	get_schedule: {
		call: function() {
			const c = cursor();
			const s = schedule(c);
			const one = st.chosen_server(c.get_all(CONF, 'engine'));
			const e = st.cron_entry({ ...s, enabled: true }, st.router_seed());

			return { ...s, minute: e?.minute, hour: e?.hour, cron: s.enabled ? e?.line : null,
				engine: { server: one ? { id: one.id, name: one.name, sponsor: one.sponsor } : null, servers: st.MULTI.servers },
				choices: { intervals: st.INTERVALS, hours: st.HOURS, defaults: st.SCHEDULE_DEFAULTS } };
		}
	},

	get_servers: {
		call: function() {
			const s = servers(), mark = `${RUN}/${st.SERVERS}.asked`;
			let loading = false;

			/* fetched in the background (up to 10 s): rpcd does not wait for it */
			if (!length(s.list) || s.age > SERVERS_AGE) {
				const asked = time() - (stat(mark)?.mtime ?? 0);

				loading = asked < 15;

				/* after a failure, asked again a minute later at the soonest */
				if (asked > 60) {
					mkdir(RUN);
					writefile(mark, '');
					system('/usr/sbin/cortex-speedtest servers </dev/null >/dev/null 2>&1 &');
					loading = true;
				}
			}

			return { servers: map(s.list, (x) => ({ id: x.id, name: x.name, sponsor: x.sponsor, distance: x.distance })), loading: loading && !length(s.list) };
		}
	},

	set_server: {
		args: { server: '' },
		call: function(req) {
			const id = req.args?.server || st.SERVER_MULTI;

			if (id == st.SERVER_MULTI)
				return stage(req, 'engine', { server: id, server_host: '', server_name: '', server_sponsor: '' });

			const s = filter(servers().list, (x) => x.id == id)[0];

			if (!s)
				return { ok: false, error: 'this server is not in the list of nearby servers' };

			return stage(req, 'engine', { server: s.id, server_host: s.host, server_name: s.name ?? '', server_sponsor: s.sponsor ?? '' });
		}
	},

	set_schedule: {
		args: { enabled: false, interval: '', hours: 0, time: '', weekday: 0 },
		call: function(req) {
			const a = req.args ?? {};
			const v = st.check_schedule({
				enabled: a.enabled === true || a.enabled == 1 || a.enabled == '1',
				interval: a.interval, hours: a.hours, time: a.time, weekday: a.weekday
			});

			if (v.error)
				return { ok: false, error: v.message, fields: { [v.error]: v.message } };

			const values = {
				enabled: v.enabled ? '1' : '0', interval: v.interval, hours: '' + v.hours,
				time: v.time, weekday: '' + v.weekday
			};

			return stage(req, 'schedule', values);
		}
	}
};

// nothing here has to outlive a call: rpcd may free this plugin while idle
global.rpcd_idle_unload = true;

return { 'cortex.speedtest': methods };
