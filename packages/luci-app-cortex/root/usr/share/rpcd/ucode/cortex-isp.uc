// rpcd ucode plugin: object "cortex.isp", the ISP of the Internet
// connection for the dashboard (name, and the AS number whose logo the
// browser loads from static.ui.com).
//
//   status                         -> { enabled, asn, name, country, time, error, pending }
//   wans { interfaces: [ name ] }  -> { enabled, wans: { <interface>: { asn, name, error, pending } } }
//                                     the other WANs (not the uplink): each of
//                                     the listed interfaces (the WAN rows)
//                                     that is up with a default route of its
//                                     own, looked up through its device (curl
//                                     --interface; IPv6 when it has no IPv4),
//                                     cached in /tmp/cortex/isp-<device>.json
//                                     (the cache layout and its rules:
//                                     /usr/share/ucode/cortex/isp.uc)
//                                     and under "@passed" the line that is passed
//                                     on to another router, asked by the first
//                                     bits of its IPv6 prefix (isp.uc PART_BITS;
//                                     Team Cymru, over DNS), again only when
//                                     those change
//   set_settings { enabled: bool } -> { enabled }
//
// "ISP lookup" (uci cortex.ui.isp_lookup, on unless "0"): when the cached
// answer in /tmp/cortex/isp.json is missing, older than a day or belongs to
// another uplink (default gateway and device), status starts
// /usr/libexec/cortex-isp in the background (one at a time, at most one
// attempt per 10 minutes for the same uplink; a new uplink is looked up at
// once) and returns what it has; the dashboard asks again later. That asks Cloudflare once, from the router, through
// the uplink's device (curl --interface): the answer must belong to that
// WAN even when the router's own traffic goes out another one (WAN Mode
// with Use off on it, issue #70); see cortex-isp. Off: nothing is fetched
// and the cache is removed.
//
// Licensed to the public under the Apache License 2.0.
'use strict';

import { readfile, stat, unlink, writefile, mkdir, lsdir } from 'fs';
import { cursor } from 'uci';
import { connect } from 'ubus';
import * as isp from 'cortex.isp';
import { valid_netdev } from 'cortex.netdev';
import { passthrough_client } from 'cortex.flows';

function enabled() {
	const c = cursor();
	const v = c.get('cortex', 'ui', 'isp_lookup');

	return v == null || !(v == '0' || v == 'false' || v == 'off');
}

/* the uplink: the main table's IPv4 default route, its device and gateway */
function uplink() {
	for (let l in split(readfile('/proc/net/route') ?? '', '\n')) {
		const f = split(trim(l), /\s+/);

		if (length(f) > 3 && f[1] == '00000000' && f[7] == '00000000')
			return { dev: f[0], gw: f[2] };
	}

	return null;
}

/* what the cached answer belongs to: that device and gateway, asked
   through the device ("/dev": an answer from before, asked along the
   router's own route, is not reused) */
function uplink_key() {
	const u = uplink();

	return u ? `${u.dev}/${u.gw}/dev` : null;
}

/*
 * The cached answer in the files p (isp.paths()) if it belongs to key, and
 * whether a lookup runs. A stale answer starts /usr/libexec/cortex-isp in
 * the background (args: what it gets after the key), unless one runs
 * already or the last attempt for the same key was less than RETRY ago.
 * The attempt file names the key it was for: after a reboot the first
 * lookup can run before the WAN is up (through another gateway); the WAN
 * coming up must not wait. keep: an answer holds for as long as the key, also
 * the one that nobody is known (isp.UNKNOWN).
 */
function lookup(p, key, args, keep) {
	let c = null;

	try { c = json(readfile(p.out) ?? 'null'); }
	catch (e) { c = null; }

	/* a helper that died leaves the marker; it gives up after isp.TIMEOUT anyway */
	const rs = stat(p.run), tried = stat(p.attempt);
	let pending = rs != null && time() - rs.mtime < isp.RUNNING;
	const stale = !c || c.key != key || (!keep && time() - (c.time ?? 0) > isp.MAX_AGE) || (c.asn == null && !(keep && c.error == isp.UNKNOWN) && time() - (c.time ?? 0) > isp.RETRY);

	if (key && stale && !pending && (!tried || time() - tried.mtime > isp.RETRY || readfile(p.attempt) != key)) {
		mkdir(isp.DIR);
		writefile(p.attempt, key);
		writefile(p.run, '');
		system(`/usr/libexec/cortex-isp '${replace(key, /[^A-Za-z0-9._\/:-]/g, '')}'${args ?? ''} >/dev/null 2>&1 &`);
		pending = true;
	}

	return { c: c && c.key == key ? c : null, pending };
}

const methods = {
	status: {
		call: function() {
			if (!enabled())
				return { enabled: false, asn: null, name: null, country: null, time: null, error: null, pending: false };

			const u = uplink();
			const { c, pending } = lookup(isp.paths(), uplink_key(),
				u && valid_netdev(u.dev) ? ` '${u.dev}' 4 uplink` : null);

			return { enabled: true, asn: c?.asn ?? null, name: c?.name ?? null, country: c?.country ?? null,
				time: c?.time ?? null, error: c?.error ?? null, pending };
		}
	},

	wans: {
		args: { interfaces: [] },
		call: function(req) {
			const want = filter(req.args?.interfaces ?? [], (n) => type(n) == 'string');

			if (!enabled())
				return { enabled: false, wans: {} };

			const u = connect();
			let d = u?.call('network.interface', 'dump')?.interface ?? [];

			u?.disconnect();

			const up_dev = uplink()?.dev;
			const out = {}, seen = {};

			/* one lookup per device (usb and usb6 share usbwan): IPv4 first */
			d = sort([ ...d ], (a, b) => (length(b['ipv4-address'] ?? []) > 0) - (length(a['ipv4-address'] ?? []) > 0));

			for (let i in d) {
				const dev = i.l3_device ?? i.device;
				const routes = i.route ?? [];
				const v4 = filter(routes, (r) => r.target == '0.0.0.0' && +r.mask == 0)[0] && i['ipv4-address']?.[0]?.address;
				const v6 = filter(routes, (r) => r.target == '::' && +r.mask == 0)[0] &&
					filter(i['ipv6-address'] ?? [], (a) => !match(a.address, /^fe[89ab][0-9a-f]:/i))[0]?.address;

				if (!(i.interface in want) || !i.up || !dev || dev == up_dev || seen[dev] || !valid_netdev(dev) || (!v4 && !v6))
					continue;
				seen[dev] = true;

				const { c, pending } = lookup(isp.paths(dev), `${dev}/${v4 || v6}`, ` '${dev}' ${v4 ? 4 : 6}`);

				out[i.interface] = { asn: c?.asn ?? null, name: c?.name ?? null, error: c?.error ?? null, pending };
			}

			const part = isp.provider_part(passthrough_client()?.prefix);

			if (part) {
				const { c, pending } = lookup(isp.paths(isp.PASSED), `passed/${part}`, ` '${isp.PASSED}' ${part}`, true);

				out[isp.PASSED] = { asn: c?.asn ?? null, name: c?.name ?? null, error: c?.error ?? null, pending };
			}

			return { enabled: true, wans: out };
		}
	},

	set_settings: {
		args: { enabled: true },
		call: function(req) {
			const on = !!req.args?.enabled;
			const c = cursor();

			if (!c.get('cortex', 'ui'))
				c.set('cortex', 'ui', 'ui');
			c.set('cortex', 'ui', 'isp_lookup', on ? '1' : '0');
			c.commit('cortex');

			if (!on)
				for (let f in lsdir(isp.DIR) ?? [])
					if (match(f, isp.CLEAN))
						unlink(`${isp.DIR}/${f}`);

			return { enabled: on };
		}
	}
};

// nothing here has to outlive a call: rpcd may free this plugin while idle
global.rpcd_idle_unload = true;

return { 'cortex.isp': methods };
