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
//   set_settings { enabled: bool } -> { enabled }
//
// "ISP lookup" (uci cortex.ui.isp_lookup, on unless "0"): when the cached
// answer in /tmp/cortex/isp.json is missing, older than a day or belongs to
// another uplink (default gateway and device), status starts
// /usr/libexec/cortex-isp in the background (one at a time, at most one
// attempt per 10 minutes for the same uplink; a new uplink is looked up at
// once) and returns what it has; the dashboard asks again later. That asks Cloudflare once, from the router; see cortex-isp. Off:
// nothing is fetched and the cache is removed.
//
// Licensed to the public under the Apache License 2.0.
'use strict';

import { readfile, stat, unlink, writefile, mkdir, lsdir } from 'fs';
import { cursor } from 'uci';
import { connect } from 'ubus';

const DIR = '/tmp/cortex', CACHE = `${DIR}/isp.json`, RUN = `${DIR}/isp.running`, TRY = `${DIR}/isp.attempt`;
const MAX_AGE = 86400, RETRY = 600;

function enabled() {
	const c = cursor();
	const v = c.get('cortex', 'ui', 'isp_lookup');

	return v == null || !(v == '0' || v == 'false' || v == 'off');
}

/* what the cached answer belongs to: the IPv4 default route's gateway and device */
function uplink_key() {
	for (let l in split(readfile('/proc/net/route') ?? '', '\n')) {
		const f = split(trim(l), /\s+/);

		if (length(f) > 3 && f[1] == '00000000' && f[7] == '00000000')
			return `${f[0]}/${f[2]}`;
	}

	return null;
}

function cached() {
	try { return json(readfile(CACHE) ?? 'null'); }
	catch (e) { return null; }
}

function running() {
	const s = stat(RUN);

	/* a helper that died leaves the marker; it gives up after 10 s anyway */
	return s != null && time() - s.mtime < 60;
}

const methods = {
	status: {
		call: function() {
			if (!enabled())
				return { enabled: false, asn: null, name: null, country: null, time: null, error: null, pending: false };

			const key = uplink_key(), c = cached();
			let pending = running();
			const stale = !c || c.key != key || time() - (c.time ?? 0) > MAX_AGE || (c.asn == null && time() - (c.time ?? 0) > RETRY);
			const tried = stat(TRY);

			/* the attempt file names the uplink it was for: the 10 minutes
			 * only hold back a retry for the same uplink. After a reboot
			 * the first lookup can run before the WAN is up (through
			 * another gateway); the WAN coming up must not wait. */
			if (key && stale && !pending && (!tried || time() - tried.mtime > RETRY || readfile(TRY) != key)) {
				mkdir(DIR);
				writefile(TRY, key);
				writefile(RUN, '');
				system(`/usr/libexec/cortex-isp '${replace(key, /[^A-Za-z0-9._\/-]/g, '')}' >/dev/null 2>&1 &`);
				pending = true;
			}

			const ok = c && c.key == key;

			return { enabled: true, asn: ok ? c.asn : null, name: ok ? c.name : null, country: ok ? c.country : null,
				time: ok ? c.time : null, error: ok ? c.error : null, pending };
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

			const uplink = split(uplink_key() ?? '', '/')[0];
			const out = {}, seen = {};

			/* one lookup per device (usb and usb6 share usbwan): IPv4 first */
			d = sort([ ...d ], (a, b) => (length(b['ipv4-address'] ?? []) > 0) - (length(a['ipv4-address'] ?? []) > 0));

			for (let i in d) {
				const dev = i.l3_device ?? i.device;
				const routes = i.route ?? [];
				const v4 = filter(routes, (r) => r.target == '0.0.0.0' && +r.mask == 0)[0] && i['ipv4-address']?.[0]?.address;
				const v6 = filter(routes, (r) => r.target == '::' && +r.mask == 0)[0] &&
					filter(i['ipv6-address'] ?? [], (a) => !match(a.address, /^fe[89ab][0-9a-f]:/i))[0]?.address;

				if (!(i.interface in want) || !i.up || !dev || dev == uplink || seen[dev] || !match(dev, /^[A-Za-z0-9._-]{1,15}$/) || (!v4 && !v6))
					continue;
				seen[dev] = true;

				const key = `${dev}/${v4 || v6}`, file = `${DIR}/isp-${dev}.json`, run = `${DIR}/isp-${dev}.running`, att = `${DIR}/isp-${dev}.attempt`;
				let c = null;

				try { c = json(readfile(file) ?? 'null'); }
				catch (e) { c = null; }

				const rs = stat(run), tried = stat(att);
				let pending = rs != null && time() - rs.mtime < 60;
				const stale = !c || c.key != key || time() - (c.time ?? 0) > MAX_AGE || (c.asn == null && time() - (c.time ?? 0) > RETRY);

				if (stale && !pending && (!tried || time() - tried.mtime > RETRY || readfile(att) != key)) {
					mkdir(DIR);
					writefile(att, key);
					writefile(run, '');
					system(`/usr/libexec/cortex-isp '${replace(key, /[^A-Za-z0-9._\/:-]/g, '')}' '${dev}' ${v4 ? 4 : 6} >/dev/null 2>&1 &`);
					pending = true;
				}

				const ok = c && c.key == key;

				out[i.interface] = { asn: ok ? c.asn : null, name: ok ? c.name : null, error: ok ? c.error : null, pending };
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

			if (!on) {
				unlink(CACHE);
				unlink(TRY);
				for (let f in lsdir(DIR) ?? [])
					if (match(f, /^isp-.*\.(json|attempt)$/))
						unlink(`${DIR}/${f}`);
			}

			return { enabled: on };
		}
	}
};

return { 'cortex.isp': methods };
