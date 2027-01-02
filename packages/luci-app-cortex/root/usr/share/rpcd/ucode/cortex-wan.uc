// rpcd ucode plugin: object "cortex.wan" for the Internet page: Dynamic DNS
// certificates, Detect MTU and IPv6 through the router in front.
//
//   mtu_probe { iface }  -> { ok, mtu, device, device_mtu, target } | { ok: false, error }
//       the largest packet that leaves through the connection unfragmented:
//       a binary search with "don't fragment" pings (iputils ping -M do) to
//       the first of MTU_TARGETS that answers, from the connection's own device
//   certs                -> { certs: [ { section, domain, server, exists,
//                             expires, issuer, web, crt, key } ], dir }
//       the ACME certificates (/etc/config/acme; the files in dir, ACME_DIR)
//   certs { log: true }  -> { certs, dir, log: [ lines ] }
//       with the last lines acme.sh logged, too (reads the whole system log)
//   certs { paths: true } -> { dir, crt, key }
//       only where the files of any domain are: crt and key with %s for
//       the domain (no openssl, no log; for the WAN editor's page load)
//   cert_export { domain } -> { ok, cert, key } | { ok: false, error }
//       an issued certificate (full chain) and its private key, to save
//       on the PC; only for a domain of a cert section in /etc/config/acme
//   acme_eab { email, kid, hmac } -> { ok, error }
//       registers the ACME account for Google Trust Services, which needs
//       an External Account Binding (Google Cloud: Public CA › EAB key)
//   acme_renew           -> { ok }   issue/renew now (/etc/init.d/acme renew)
//   upstream6 { action: status|install|remove, host, user, password }
//       -> { ok, kind, installed, allowed: [..], fingerprint, iaid, zone } | { ok: false, error }
//       lets Internet IPv6 through the router in front (an OpenWrt modem)
//       to this router only, over SSH (/usr/libexec/cortex-upstream6); the
//       password is used for this call and never stored
//   usage                -> { now, lines: { <interface>: { since, counted,
//                             days, hours } } }
//       the bytes of each Internet line (cortex.lineusage answer())
'use strict';

import { readfile, writefile, popen, open, access, lsdir, chmod } from 'fs';
import { cursor } from 'uci';
import { valid_netdev } from 'cortex.netdev';
import { usage } from 'cortex.lineusage';

const IFACE = /^[A-Za-z0-9_.-]{1,32}$/;
/* longest host name. Checked apart from its characters: as a repeat count in
 * the pattern it takes the router 180 ms and 18 MB to compile */
const HOST_MAX = 253;

/* Detect MTU: who it pings, in this order */
const MTU_TARGETS = [ '1.1.1.1', '8.8.8.8', '9.9.9.9' ];

/* where acme-common keeps issued certificates (and where cert_import puts
 * one): <dir>/<domain>.fullchain.crt and <dir>/<domain>.key. Sent in certs
 * (dir, and crt/key of each, or as a %s pattern with paths); hotplug.d/acme/50-cortex-web has the same
 * directory (tests/wan checks it). */
const ACME_DIR = '/etc/ssl/acme';
const cert_paths = (d) => ({ crt: `${ACME_DIR}/${d}.fullchain.crt`, key: `${ACME_DIR}/${d}.key` });

function sh(cmd) {
	const p = popen(`${cmd} 2>&1`, 'r');
	if (!p) return { code: -1, out: '' };
	const out = p.read('all') ?? '';
	return { code: p.close(), out };
}

const q = (s) => `'${replace(s, "'", "'\\''")}'`;

function dfping() {
	for (let p in [ '/usr/bin/ping', '/bin/ping', '/usr/sbin/ping' ]) {
		if (!access(p, 'x')) continue;
		const r = sh(`${p} -M do -c 1 -W 1 -s 100 127.0.0.1`);
		if (!match(r.out, /invalid option|unrecognized option|usage/i)) return p;
	}
	return null;
}


const methods = {
	mtu_probe: {
		args: { iface: '' },
		call: function(req) {
			const ifc = req.args?.iface ?? '';
			if (!match(ifc, IFACE)) return { ok: false, error: 'Unknown connection.' };

			let st = null;
			try { st = json(sh(`ifstatus ${q(ifc)}`).out); } catch (e) {}
			const dev = st?.l3_device ?? st?.device;
			if (!st?.up || !valid_netdev(dev))
				return { ok: false, error: 'The connection is not up.' };

			const ping = dfping();
			if (!ping) return { ok: false, error: 'This firmware has no ping with "don\'t fragment" (iputils-ping).' };

			const devmtu = +(trim(readfile(`/sys/class/net/${dev}/mtu`) ?? '1500')) || 1500;
			const ok = (target, mtu) => sh(`${ping} -M do -c 1 -W 1 -s ${mtu - 28} -I ${q(dev)} ${target}`).code == 0;

			let target = null;
			for (let t in MTU_TARGETS)
				if (ok(t, 576) || ok(t, 576)) { target = t; break; }
			if (!target) return { ok: false, error: `No answer from ${join(', ', slice(MTU_TARGETS, 0, -1))} or ${MTU_TARGETS[-1]} through this connection.` };

			let lo = 576, hi = devmtu;
			if (ok(target, hi))
				lo = hi;
			else
				while (hi - lo > 1) {
					const mid = int((lo + hi) / 2);
					/* a lost reply is not "too big": try twice */
					if (ok(target, mid) || ok(target, mid)) lo = mid; else hi = mid;
				}

			return { ok: true, mtu: lo, device: dev, device_mtu: devmtu, target };
		}
	},

	usage: {
		call: () => usage()
	},

	certs: {
		args: { paths: false, log: false },
		call: function(req) {
			if (req.args?.paths)
				return { dir: ACME_DIR, ...cert_paths('%s') };
			const c = cursor();
			c.load('acme');
			const out = [];
			c.foreach('acme', 'cert', (s) => {
				const d = type(s.domains) == 'array' ? s.domains[0] : s.domains;
				if (!d) return;
				const p = cert_paths(d), f = p.crt;
				let expires = null, issuer = null;
				if (access(f)) {
					const r = sh(`openssl x509 -noout -enddate -issuer -in ${q(f)}`);
					const e = match(r.out, /notAfter=(.*)/), o = match(r.out, /O ?= ?([^,
]+)/);
					expires = e ? e[1] : null;
					issuer = o ? o[1] : null;
				}
				push(out, { section: s['.name'], domain: d, server: s.acme_server ?? 'letsencrypt', enabled: s.enabled != '0',
					exists: !!access(f), expires, issuer, web: s.cortex_web == '1', manual: s.cortex_manual == '1', crt: p.crt, key: p.key });
			});
			if (!req.args?.log)
				return { certs: out, dir: ACME_DIR };
			const log = filter(split(sh('logread -e acme 2>/dev/null | tail -n 6').out, '\n'), length);
			return { certs: out, dir: ACME_DIR, log: map(log, (l) => replace(l, /CF_Token="[^"]*"/g, 'CF_Token="…"')) };
		}
	},

	/*
	 * A certificate obtained elsewhere (e.g. Let's Encrypt with certbot on
	 * a PC) for a Dynamic DNS name of this router: stored like an issued one
	 * (/etc/ssl/acme/<name>.fullchain.crt and .key) with an acme cert
	 * section that is off (cx_m_*, cortex_manual), so acme.sh never replaces
	 * it and the padlock, Download and "use it for the web page" work alike.
	 */
	cert_import: {
		args: { domain: '', cert: '', key: '', web: false },
		call: function(req) {
			const a = req.args ?? {};
			const d = a.domain ?? '', crt = a.cert ?? '', key = a.key ?? '';
			const c = cursor();
			let known = false;

			c.load('ddns');
			c.foreach('ddns', 'service', (s) => {
				if (s.lookup_host == d || s.domain == d) known = true;
			});
			if (!known || length(d) > HOST_MAX || !match(d, /^[A-Za-z0-9*_.-]+$/) || index(d, '..') >= 0)
				return { ok: false, error: 'This name is not a Dynamic DNS name of this router.' };
			if (length(crt) > 65536 || length(key) > 16384 || !match(crt, /-----BEGIN CERTIFICATE-----/) || !match(key, /-----BEGIN [A-Z ]*PRIVATE KEY-----/))
				return { ok: false, error: 'Choose the certificate (fullchain, PEM) and its private key (PEM).' };

			/* checks with openssl: the name, the dates and the key pair */
			const tc = '/var/run/cortex-certimp.crt', tk = '/var/run/cortex-certimp.key';
			writefile(tk, ''); chmod(tk, 0o600);
			writefile(tc, crt); writefile(tk, key);
			const fail = (e) => { system(`rm -f ${tc} ${tk}`); return { ok: false, error: e }; };
			if (access('/usr/bin/openssl')) {
				const host = replace(d, /^\*\./, 'x.');
				if (!match(sh(`openssl x509 -noout -checkhost ${q(host)} -in ${tc}`).out, /does match/))
					return fail(`The certificate is not for ${d}.`);
				if (sh(`openssl x509 -noout -checkend 0 -in ${tc} >/dev/null && echo ok`).out != 'ok\n')
					return fail('The certificate has expired.');
				const p1 = sh(`openssl x509 -noout -pubkey -in ${tc}`).out;
				const p2 = sh(`openssl pkey -pubout -in ${tk}`).out;
				if (!length(p1) || p1 != p2)
					return fail('The private key does not belong to this certificate.');
			}

			const p = cert_paths(d);
			system(`mkdir -p ${q(ACME_DIR)}`);
			system(`mv ${tc} ${q(p.crt)} && chmod 644 ${q(p.crt)} && mv ${tk} ${q(p.key)} && chmod 600 ${q(p.key)}`);

			const sid = 'cx_m_' + substr(replace(d, /[^A-Za-z0-9]/g, '_'), 0, 40);
			c.load('acme');
			/* an automatic (acme.sh) section for the same name gives way */
			c.foreach('acme', 'cert', (s) => {
				const x = type(s.domains) == 'array' ? s.domains[0] : s.domains;
				if (x == d && s['.name'] != sid) c.delete('acme', s['.name']);
			});
			c.set('acme', sid, 'cert');
			c.set('acme', sid, 'enabled', '0');
			c.set('acme', sid, 'domains', [ d ]);
			c.set('acme', sid, 'cortex_manual', '1');
			c.set('acme', sid, 'cortex_web', a.web ? '1' : '0');
			c.commit('acme');

			if (a.web) system('ACTION=issued /bin/sh /etc/hotplug.d/acme/50-cortex-web >/dev/null 2>&1');

			return { ok: true };
		}
	},

	cert_export: {
		args: { domain: '' },
		call: function(req) {
			const d = req.args?.domain ?? '';
			const c = cursor();
			let known = false;

			c.load('acme');
			c.foreach('acme', 'cert', (s) => {
				const x = type(s.domains) == 'array' ? s.domains[0] : s.domains;
				if (x == d) known = true;
			});
			/* a configured name only (no path from the caller) */
			if (!known || length(d) > HOST_MAX || !match(d, /^[A-Za-z0-9*_.-]+$/) || index(d, '..') >= 0)
				return { ok: false, error: 'No certificate is set up for this name.' };

			const p = cert_paths(d);
			const cert = readfile(p.crt);
			const key = readfile(p.key);

			if (!cert || !key)
				return { ok: false, error: 'The certificate has not been issued yet.' };

			return { ok: true, cert, key };
		}
	},

	acme_eab: {
		args: { email: '', kid: '', hmac: '' },
		call: function(req) {
			const a = req.args ?? {};
			if (!match(a.email ?? '', /^[^@\s'"]+@[^@\s'"]+\.[A-Za-z]{2,}$/)) return { ok: false, error: 'Enter a valid e-mail address.' };
			if (!match(a.kid ?? '', /^[A-Za-z0-9_-]{8,}$/) || !match(a.hmac ?? '', /^[A-Za-z0-9_=-]{16,}$/))
				return { ok: false, error: 'Enter the EAB key ID and HMAC key from Google Cloud.' };
			if (!access('/usr/lib/acme/client/acme.sh', 'x')) return { ok: false, error: 'acme.sh is not installed.' };
			const r = sh(`/usr/lib/acme/client/acme.sh --home /etc/acme --register-account --server google -m ${q(a.email)} --eab-kid ${q(a.kid)} --eab-hmac-key ${q(a.hmac)}`);
			return r.code == 0 ? { ok: true } : { ok: false, error: trim(substr(r.out, -300)) || 'Registration failed.' };
		}
	},

	acme_renew: {
		call: function() {
			system('(/etc/init.d/acme renew) >/dev/null 2>&1 &');
			return { ok: true };
		}
	},

	upstream6: {
		args: { action: '', host: '', user: '', password: '' },
		call: function(req) {
			const a = req.args ?? {};
			const act = a.action ?? 'status';
			const host = trim(a.host ?? ''), user = trim(a.user ?? '') || 'root';

			if (!(act in [ 'status', 'install', 'remove' ]))
				return { ok: false, error: 'Unknown action.' };
			if (length(host) > HOST_MAX || !match(host, /^[A-Za-z0-9.:-]+$/) || !match(user, /^[a-z_][a-z0-9_-]{0,31}$/))
				return { ok: false, error: 'Enter the address and user name of the router in front.' };

			/* the password: a 0600 file the helper reads and deletes at once */
			const pw = '/var/run/cortex-upstream6.pw';
			writefile(pw, '');
			chmod(pw, 0o600);
			writefile(pw, a.password ?? '');

			const p = popen(`/usr/libexec/cortex-upstream6 ${act} '${host}' '${user}' 2>/dev/null`);
			const out = p?.read('all') ?? '';
			p?.close();
			system(`rm -f ${pw}`);

			const r = {};
			for (let l in split(out, '\n')) {
				const m = match(l, /^([a-z]+)=(.*)$/);
				if (m) r[m[1]] = m[2];
			}
			if (r.error) return { ok: false, error: r.error, fingerprint: r.fingerprint };
			if (!r.kind) return { ok: false, error: 'No answer from the router.', fingerprint: r.fingerprint };

			return {
				ok: true, kind: r.kind, model: r.model || null, fingerprint: r.fingerprint || null,
				installed: r.installed == '1', iaid: r.iaid || null, zone: r.zone || null,
				allowed: filter(split(trim(r.allowed ?? ''), ' '), (x) => length(x) > 0)
			};
		}
	}
};

// nothing here has to outlive a call: rpcd may free this plugin while idle
global.rpcd_idle_unload = true;

return { 'cortex.wan': methods };
