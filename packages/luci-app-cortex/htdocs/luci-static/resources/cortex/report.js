'use strict';
'require baseclass';
'require dom';
'require fs';
'require rpc';
'require ui';
'require cortex.data as data';

/*
 * "Report an issue": the router makes a redacted report of its status and
 * logs (package cortex-report, rpcd object cortex.report), the browser
 * downloads it, and a new GitHub issue opens with a short summary filled
 * in; the user drags the downloaded file into the issue. GitHub cannot take
 * a file through the new-issue link, hence the two steps.
 * Licensed to the public under the Apache License 2.0.
 */

const callStatus = rpc.declare({ object: 'cortex.report', method: 'status', expect: { '': {} } });
const callGenerate = rpc.declare({ object: 'cortex.report', method: 'generate', params: [ 'sip_trace' ], expect: { '': {} } });

const PHASES = {
	start: _('Starting…'), system: _('System'), network: _('Network'), ssh: _('SSH'), wifi: _('WiFi'), offload: _('Hardware NAT'),
	fibre: _('Fibre'), phone: _('Phone'), 'sip-trace': _('Phone: 10-second SIP trace'), tr069: _('TR-069'),
	cortex: _('Services and packages'), settings: _('Settings'), logs: _('Logs'), redacting: _('Hiding private details')
};

const KINDS = { mac: _('MAC addresses'), v4: _('public IPv4'), cgnat: _('carrier IPv4'), v6: _('IPv6'), ll: _('link-local IPv6'),
	ula: _('local IPv6'), phone: _('phone numbers'), email: _('e-mail addresses'), id: _('user names and IDs'), secret: _('passwords and keys'),
	ssid: _('WiFi names'), name: _('device names'), 'gpon-serial': _('serial numbers'), key: _('keys'), 'ssh-key': _('SSH key fingerprints') };

function stamp(t) {
	const d = t ? new Date(t * 1000) : new Date();
	const p = (n) => String(n).padStart(2, '0');

	return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

function hidden(counts) {
	const l = Object.keys(counts || {}).sort().map((k) => `${KINDS[k] || k} (${counts[k]})`);

	return l.length ? l.join(', ') : _('nothing');
}

function issueUrl(st) {
	const body = [
		'**What happened?**',
		'<!-- What you did, what you expected, and what you saw instead. -->',
		'',
		'',
		'**Report from the router**',
		'<!-- Drag the downloaded file (g2425g-report-….txt) into this box. The router hid addresses, phone numbers,',
		'     user names, passwords and WiFi names in it, but please read it before you post: this issue is public. -->',
		'',
		'',
		'**Summary**',
		'```text',
		(st.summary || '').trim(),
		'```'
	].join('\n');

	return `https://github.com/${st.repo}/issues/new?title=${encodeURIComponent('[report] ')}&body=${encodeURIComponent(body)}`;
}

return baseclass.extend({
	/* is the report package installed (the object answers)? */
	available() {
		return L.resolveDefault(callStatus(), null).then((s) => !!s?.repo);
	},

	/* the button for a settings row */
	button(label) {
		return E('button', { 'type': 'button', 'class': 'u-link u-bk-act', 'click': (ev) => this.open(ev.currentTarget) },
			[ data.icon('triangle-alert'), E('span', {}, [ label || _('Report an issue') ]) ]);
	},

	open(opener) {
		const body = E('div', { 'class': 'u-report' });
		const close = () => { this.stop = true; ui.hideModal(); opener?.focus?.(); };

		this.stop = false;
		ui.showModal(_('Report an issue'), [ body ]);

		return L.resolveDefault(callStatus(), {}).then((st) => {
			if (st.busy) return this.wait(body, close);
			this.ask(body, close, st);
		});
	},

	ask(body, close, st) {
		const trace = E('input', { 'type': 'checkbox' });
		const make = E('button', { 'type': 'button', 'class': 'btn cbi-button-action important', 'click': () => {
			make.disabled = true;
			callGenerate(trace.checked).then((r) => {
				if (r?.ok === false) throw new Error(r.error || _('The router could not start the report.'));
				this.wait(body, close);
			}).catch((e) => this.fail(body, close, e.message));
		} }, [ _('Make the report') ]);

		dom.content(body, [
			E('p', {}, [ _('The router collects its status, settings and logs (fibre, internet, WiFi, SSH, phone, hardware NAT, TR-069, system and kernel logs) into one text file. That takes about a minute; the router keeps working.') ]),
			E('p', {}, [ _('Before the file leaves the router it hides addresses, MAC addresses, phone numbers, user names, passwords, WiFi names, serial numbers and device names. GitHub issues are public, so read the file before you attach it.') ]),
			E('label', { 'class': 'u-fcheck' }, [ trace, E('span', {}, [
				_('Include a 10-second phone (SIP) trace'), ' ', E('span', { 'class': 'u-muted' }, [ _('for phone problems: the phone line registers again once') ]) ]) ]),
			st.ready ? E('p', { 'class': 'u-muted' }, [ _('A report from %s is ready.').format(new Date(st.time * 1000).toLocaleString()), ' ',
				E('button', { 'type': 'button', 'class': 'u-link', 'click': () => this.done(body, close, st) }, [ _('Use it') ]) ]) : '',
			E('div', { 'class': 'button-row' }, [ E('button', { 'type': 'button', 'class': 'btn', 'click': close }, [ _('Cancel') ]), make ])
		]);
	},

	wait(body, close) {
		const phase = E('span', {}, [ PHASES.start ]);
		const t0 = Date.now();

		dom.content(body, [
			E('p', { 'class': 'spinning' }, [ _('Making the report: '), phase ]),
			E('div', { 'class': 'button-row' }, [ E('button', { 'type': 'button', 'class': 'btn', 'click': close }, [ _('Close') ]) ])
		]);

		const poll = () => {
			if (this.stop) return;
			L.resolveDefault(callStatus(), {}).then((st) => {
				if (this.stop) return;
				if (st.busy && Date.now() - t0 < 300000) {
					dom.content(phase, PHASES[st.phase] || st.phase || '…');
					return window.setTimeout(poll, 2000);
				}
				if (st.ready) return this.done(body, close, st);
				this.fail(body, close, st.detail || _('The report did not finish.'));
			});
		};

		window.setTimeout(poll, 1500);
	},

	download(st) {
		return fs.read_direct(st.file, 'blob').then((blob) => {
			const url = URL.createObjectURL(blob);
			const a = E('a', { 'href': url, 'download': `g2425g-report-${stamp(st.time)}.txt` });

			document.body.appendChild(a);
			a.click();
			a.remove();
			window.setTimeout(() => URL.revokeObjectURL(url), 1000);
		});
	},

	done(body, close, st) {
		const msg = E('p', { 'class': 'u-muted', 'role': 'status' });
		const dl = () => this.download(st).then(() => dom.content(msg, _('Downloaded. Attach that file to the issue.')))
			.catch((e) => dom.content(msg, _('Download failed: %s').format(e.message)));

		dom.content(body, [
			E('p', {}, [ _('The report is ready (%d KB). Hidden: %s.').format(Math.round((st.size || 0) / 1024), hidden(st.counts)) ]),
			E('ol', {}, [
				E('li', {}, [ _('Download the report and read it.') ]),
				E('li', {}, [ _('Open a GitHub issue (it opens with the summary below), describe the problem and drag the downloaded file into it.') ])
			]),
			E('pre', { 'class': 'u-report-sum' }, [ (st.summary || '').trim() ]),
			msg,
			E('div', { 'class': 'button-row' }, [
				E('button', { 'type': 'button', 'class': 'btn', 'click': close }, [ _('Close') ]),
				E('button', { 'type': 'button', 'class': 'btn', 'click': dl }, [ data.icon('download'), ' ', _('Download report') ]),
				E('a', { 'class': 'btn cbi-button-action important', 'href': issueUrl(st), 'target': '_blank', 'rel': 'noopener noreferrer' },
					[ data.icon('external-link'), ' ', _('Open GitHub issue') ])
			])
		]);
	},

	fail(body, close, text) {
		dom.content(body, [
			E('p', { 'class': 'alert-message warning' }, [ text ]),
			E('div', { 'class': 'button-row' }, [ E('button', { 'type': 'button', 'class': 'btn', 'click': close }, [ _('Close') ]) ])
		]);
	}
});
