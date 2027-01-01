// rpcd ucode plugin: object "cortex.nas".
//
//   status -> { enabled, access, username, password, readonly, running,
//               hostname, address, disks: [{ device, label, uuid, type, mount, ro,
//               size, used, avail, share }] }
//   set { enabled?, access?, password?, readonly? } -> { ok } | { ok: false, error }
//   eject { device } -> { ok } | { ok: false, error }
//
// The password is returned to the (admin-only) UI so it can be shown next
// to the connection address. set writes uci "cortex-nas" at once (no Save &
// Apply: it never touches the network) and syncs the shares.
// Licensed under the GNU General Public License v2.0 only.
'use strict';

import { popen, readfile } from 'fs';
import { cursor } from 'uci';
import { connect } from 'ubus';
import * as nas from 'cortex.nas';

function q(s) {
	return "'" + replace('' + s, "'", "'\\''") + "'";
}

function run(cmd) {
	const p = popen(cmd + ' 2>/dev/null', 'r');
	const out = p?.read('all') ?? '';

	return { code: p?.close() ?? -1, out };
}

function lan_ip() {
	const u = connect();
	const s = u?.call('network.interface.lan', 'status');

	u?.disconnect();
	return s?.['ipv4-address']?.[0]?.address ?? null;
}

function status() {
	const st = json(run('/usr/sbin/cortex-nas status').out || 'null') ?? { settings: nas.parse_config(null), running: false, disks: [] };

	return {
		...st.settings,
		running: st.running,
		hostname: trim(readfile('/proc/sys/kernel/hostname') ?? ''),
		address: lan_ip(),
		disks: st.disks,
		/* the choices, for the web UI */
		access_modes: nas.ACCESS,
		pw_min: nas.PW_MIN,
		pw_max: nas.PW_MAX
	};
}

function set(req) {
	const a = req.args ?? {};
	const c = cursor();

	if (a.access != null && !(a.access in nas.ACCESS))
		return { ok: false, error: `access must be ${join(' or ', nas.ACCESS)}` };
	if (a.password != null && !nas.valid_password(a.password))
		return { ok: false, error: `the password must be ${nas.PW_MIN} to ${nas.PW_MAX} characters, without control characters` };

	c.load('cortex-nas');
	if (c.get('cortex-nas', 'main') == null)
		c.set('cortex-nas', 'main', 'settings');
	if (a.enabled != null)
		c.set('cortex-nas', 'main', 'enabled', a.enabled ? '1' : '0');
	if (a.access != null)
		c.set('cortex-nas', 'main', 'access', a.access);
	if (a.password != null)
		c.set('cortex-nas', 'main', 'password', a.password);
	if (a.readonly != null)
		c.set('cortex-nas', 'main', 'readonly', a.readonly ? '1' : '0');
	c.save('cortex-nas');
	c.commit('cortex-nas');
	run('/usr/sbin/cortex-nas sync');
	return { ok: true };
}

function eject(req) {
	const d = req.args?.device;

	if (type(d) != 'string' || !match(d, /^\/dev\/sd[a-z]+[0-9]*$/))
		return { ok: false, error: 'not a USB disk partition' };
	return json(run('/usr/sbin/cortex-nas eject ' + q(d)).out || 'null') ?? { ok: false, error: 'eject failed' };
}

// nothing here has to outlive a call: rpcd may free this plugin while idle
global.rpcd_idle_unload = true;

return {
	'cortex.nas': {
		status: { call: status },
		set: { args: { enabled: true, access: '', password: '', readonly: true }, call: set },
		eject: { args: { device: '' }, call: eject }
	}
};
