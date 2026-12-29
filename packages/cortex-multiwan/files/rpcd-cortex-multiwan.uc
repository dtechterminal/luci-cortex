// rpcd ucode plugin: object "cortex.multiwan".
//
//   status -> { running, mode, targets, interval, down, up, steering, active,
//               updated, wans: [{ name, priority, weight, enabled, up, device,
//               healthy, rtt, share }], candidates: [ names ],
//               limits: { intervals, max_targets, default_targets,
//               weight_default, weight_min, weight_max } }
//   set { mode?, targets?, interval?, wans?: [{ name, priority?, weight?, enabled? }] }
//          -> { ok } | { ok: false, error }
//
// status merges the daemon's file (rewritten every round) with the config,
// so WANs the daemon has not seen yet are listed too. candidates are the
// wan-zone interfaces (DHCP, static, PPPoE) that are not members yet and
// route through the main table. limits are the form's choices and bounds,
// from cortex.multiwan (the same values set checks against).
// set writes uci "cortex-multiwan" and reloads the service at once (no
// Save & Apply): it only moves internet traffic between WANs and never
// touches the LAN. wans, when given, is the complete member list in
// priority order.
// Licensed under the GNU General Public License v2.0 only.
'use strict';

import { readfile } from 'fs';
import { cursor } from 'uci';
import * as mw from 'cortex.multiwan';

const CONF = 'cortex-multiwan';

function err(msg) {
	return { ok: false, error: msg };
}

function candidates(c, members) {
	/* 'wan' is fw4's name for the Internet zone (OpenWrt's default config),
	 * the same literal the web UI keeps as set.WAN_ZONE */
	const zone = filter(c.get_all('firewall') ? values(c.get_all('firewall')) : [], (s) => s['.type'] == 'zone' && s.name == 'wan')[0];
	let nets = zone?.network ?? [];

	if (type(nets) != 'array')
		nets = split(nets, /\s+/);

	return filter(nets, (n) => !(n in members) && mw.candidate(c.get('network', n, 'proto'), c.get('network', n, 'ip4table')));
}

function status() {
	const c = cursor();

	c.load(CONF);
	c.load('network');
	c.load('firewall');

	const cfg = mw.parse_config(c.get_all(CONF));
	const st = json(readfile(mw.STATUS_FILE) ?? 'null') ?? {};
	const live = {};

	for (let w in st.wans ?? [])
		live[w.name] = w;

	const running = !!(st.updated && time() - st.updated < cfg.interval * 3 + 10);

	return {
		running,
		mode: cfg.mode, targets: cfg.targets, interval: cfg.interval, down: cfg.down, up: cfg.up,
		steering: running ? !!st.steering : false,
		active: running ? st.active : null,
		updated: st.updated ?? null,
		wans: map(cfg.wans, (w) => ({
			name: w.name, priority: w.priority, weight: w.weight, enabled: w.enabled,
			exists: c.get('network', w.name) != null,
			up: live[w.name]?.up ?? false, device: live[w.name]?.device ?? null,
			healthy: live[w.name]?.healthy ?? null, rtt: live[w.name]?.rtt ?? null,
			share: running ? (live[w.name]?.share ?? 0) : 0
		})),
		candidates: candidates(c, map(cfg.wans, (w) => w.name)),
		limits: mw.limits()
	};
}

function set(req) {
	const a = req.args ?? {};
	const c = cursor();

	c.load(CONF);
	c.load('network');

	if (a.mode != null && !(a.mode in mw.MODES))
		return err(`mode must be one of ${join(', ', mw.MODES)}`);
	if (a.interval != null && !(+a.interval in mw.INTERVALS))
		return err(`interval must be one of ${join(', ', mw.INTERVALS)}`);
	if (a.targets != null) {
		if (type(a.targets) != 'array' || !length(a.targets) || length(a.targets) > mw.MAX_TARGETS)
			return err(`targets: 1 to ${mw.MAX_TARGETS} IPv4 addresses`);
		for (let t in a.targets)
			if (!mw.valid_target(t))
				return err(`target ${t}: not an IPv4 address`);
	}
	if (a.wans != null) {
		if (type(a.wans) != 'array' || length(a.wans) > mw.MAX_WANS)
			return err(`wans: at most ${mw.MAX_WANS}`);

		const seen = {};

		for (let w in a.wans) {
			if (type(w?.name) != 'string' || !match(w.name, /^[A-Za-z0-9_]+$/))
				return err('wans: bad interface name');
			if (seen[w.name]++)
				return err(`wans: ${w.name} twice`);
			if (c.get('network', w.name) == null)
				return err(`wans: no interface ${w.name}`);
			if (w.weight != null && (type(+w.weight) != 'int' || +w.weight < mw.WEIGHT_MIN || +w.weight > mw.WEIGHT_MAX))
				return err(`wans: ${w.name}: weight ${mw.WEIGHT_MIN}-${mw.WEIGHT_MAX}`);
		}
	}

	let main = null;

	c.foreach(CONF, 'settings', (s) => { main ??= s['.name']; });
	if (!main)
		main = c.add(CONF, 'settings');
	if (a.mode != null)
		c.set(CONF, main, 'mode', a.mode);
	if (a.interval != null)
		c.set(CONF, main, 'interval', '' + a.interval);
	if (a.targets != null)
		c.set(CONF, main, 'target', a.targets);

	if (a.wans != null) {
		/* rewrite the member list in the given order; a member keeps its
		 * section (and so its mark and table) when it stays */
		const old = {};

		c.foreach(CONF, 'wan', (s) => { old[s['.name']] = s; });
		for (let n in keys(old))
			if (!length(filter(a.wans, (w) => w.name == n)))
				c.delete(CONF, n);

		let prio = 1;

		for (let w in a.wans) {
			if (!old[w.name])
				c.set(CONF, w.name, 'wan');
			c.set(CONF, w.name, 'priority', '' + prio++);
			if (w.weight != null)
				c.set(CONF, w.name, 'weight', '' + w.weight);
			if (w.enabled != null)
				c.set(CONF, w.name, 'enabled', w.enabled ? '1' : '0');
		}
	}

	c.save(CONF);
	c.commit(CONF);
	system('/etc/init.d/cortex-multiwan restart >/dev/null 2>&1');
	return { ok: true };
}

// nothing here has to outlive a call: rpcd may free this plugin while idle
global.rpcd_idle_unload = true;

return {
	'cortex.multiwan': {
		status: { call: status },
		set: { args: { mode: '', targets: [], interval: 0, wans: [] }, call: set }
	}
};
