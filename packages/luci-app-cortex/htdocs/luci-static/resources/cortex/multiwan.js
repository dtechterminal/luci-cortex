'use strict';
'require baseclass';
'require cortex.dom as dom';
'require rpc';
'require cortex.data as data';
'require cortex.e as E';

/*
 * Settings > Internet > WAN Mode (package cortex-multiwan), as in UniFi:
 * Failover (the first healthy WAN in priority order carries the traffic)
 * or Load Balance (new connections spread over the healthy WANs by
 * weight), with the health of each WAN from pings through it. Saved at
 * once with cortex.multiwan set: it only moves Internet traffic between
 * WANs and never touches the LAN. Licensed to the public under the Apache
 * License 2.0.
 */

const callStatus = rpc.declare({ object: 'cortex.multiwan', method: 'status', expect: { '': {} } });
const callSet = rpc.declare({ object: 'cortex.multiwan', method: 'set', params: [ 'mode', 'targets', 'interval', 'wans' ], expect: { '': {} } });

/*
 * The form's choices and bounds come from the router (cortex.multiwan
 * status limits, from /usr/share/ucode/cortex/multiwan.uc). A router whose
 * cortex-multiwan does not send them yet (packages are installed one at a
 * time) gets these, the choices and bounds that package has always had.
 * cortex-multiwan's host test checks they are still multiwan.uc's.
 */
const LIMITS_OLD = { intervals: [ 5, 10, 20, 30, 60 ], max_targets: 4, weight_default: 50, weight_min: 0, weight_max: 100 };

return baseclass.extend({
	status: () => Promise.resolve(callStatus()).catch(() => null),

	/* set: the cortex.set module; st: status(); reload(): called after a save; away:
	   names of WANs that are not shown now (the USB port has another use), and stay as they are */
	settings(set, st, reload, away = []) {
		const lim = Object.assign({}, LIMITS_OLD, st.limits);
		/* the current interval is always one of the choices */
		const intervals = [ ...new Set((lim.intervals || []).concat(st.interval ? [ st.interval ] : [])) ].sort((a, b) => a - b);
		const wans = st.wans.map((w) => Object.assign({}, w));
		const root = E('div', {});
		const msg = E('span', { 'class': 'u-ebar-msg' });
		let mode = st.mode;

		const health = (w) => {
			if (!w.exists) return set.chip(_('No such WAN'), 'off');
			if (!w.enabled) return set.chip(_('Not used'), 'off');
			if (!w.up) return set.status(false, _('Down'));
			if (w.healthy === false) return set.status(false, _('No Internet'));
			return set.status(true, w.rtt != null ? _('Healthy · %s ms').format(Math.round(w.rtt)) : _('Up'));
		};

		const draw = () => {
			const rows = wans.map((w, i) => {
				const up = E('button', { 'type': 'button', 'class': 'btn cbi-button', 'title': _('Higher priority'), 'disabled': i == 0 ? '' : null,
					'click': () => { wans.splice(i - 1, 0, wans.splice(i, 1)[0]); draw(); } }, [ data.icon('arrow-up') ]);
				const down = E('button', { 'type': 'button', 'class': 'btn cbi-button', 'title': _('Lower priority'), 'disabled': i == wans.length - 1 ? '' : null,
					'click': () => { wans.splice(i + 1, 0, wans.splice(i, 1)[0]); draw(); } }, [ data.icon('arrow-down') ]);
				const weight = E('input', { 'type': 'number', 'min': lim.weight_min, 'max': lim.weight_max, 'class': 'cbi-input-text', 'style': 'width:5em', 'value': w.weight,
					'aria-label': _('Weight'), 'input': (ev) => { w.weight = +ev.target.value; } });
				const on = E('input', { 'type': 'checkbox', 'class': 'u-toggle', 'role': 'switch', 'checked': w.enabled ? '' : null, 'aria-label': _('Use'),
					'change': (ev) => { w.enabled = ev.target.checked; } });
				const del = E('button', { 'type': 'button', 'class': 'btn cbi-button', 'title': _('Remove'),
					'click': () => { wans.splice(i, 1); draw(); } }, [ data.icon('trash-2') ]);

				return { w, i, up, down, weight, on, del };
			}).filter((r) => !away.includes(r.w.name));

			const table = set.table([
				[ _('Priority'), (r) => String(r.i + 1) ],
				[ _('WAN'), (r) => E('strong', {}, [ data.netLabel(r.w.name) ]) ],
				[ _('Status'), (r) => health(r.w) ],
				[ _('Traffic'), (r) => st.steering && r.w.share ? `${r.w.share}%` : (st.active == r.w.name && st.running ? _('All') : '-') ],
				mode == 'balance' ? [ _('Weight'), (r) => r.weight ] : null,
				[ _('Use'), (r) => r.on ],
				[ '', (r) => E('span', { 'style': 'display:inline-flex;gap:4px;white-space:nowrap' }, [ r.up, r.down, r.del ]), 'u-tr' ]
			].filter(Boolean), rows, null, _('No WAN is a member yet.'));

			const extra = st.candidates.filter((n) => !away.includes(n) && !wans.some((w) => w.name == n));
			const add = extra.length ? E('select', { 'class': 'cbi-input-select', 'aria-label': _('Add a WAN'), 'change': (ev) => {
				if (!ev.target.value) return;
				wans.push({ name: ev.target.value, weight: lim.weight_default, enabled: true, exists: true, up: false, healthy: null });
				draw();
			} }, [ E('option', { 'value': '' }, [ _('Add a WAN…') ]) ].concat(extra.map((n) => E('option', { 'value': n }, [ data.netLabel(n) ])))) : '';

			dom.content(rows_box, [ table, add ]);
		};

		const modeSel = E('div', { 'class': 'u-fradios', 'role': 'radiogroup', 'aria-label': _('WAN Mode') },
			[ [ 'failover', _('Failover Only'), _('One WAN at a time, by priority.') ], [ 'balance', _('Load Balance'), _('New connections are shared by weight; a connection stays on its WAN.') ], [ 'off', _('Off'), _('The primary WAN only.') ] ].map(([ v, t, tip ]) =>
				E('label', { 'class': 'u-fcheck', 'data-tip': tip }, [ E('input', { 'type': 'radio', 'name': 'u-mwan-mode', 'value': v, 'checked': v == mode ? '' : null, 'change': () => { mode = v; draw(); } }), E('span', {}, [ t ]) ])));
		const targets = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'value': st.targets.join(', '), 'aria-label': _('Health Check Targets') });
		const interval = E('select', { 'class': 'cbi-input-select', 'aria-label': _('Check Every') },
			intervals.map((s) => E('option', { 'value': s, 'selected': s == st.interval ? '' : null }, [ _('%d seconds').format(s) ])));
		const rows_box = E('div', {});
		const row = (label, ctl, help, cls) => set.row(label, [ ctl, help ? E('div', { 'class': 'u-fhelp' }, [ help ]) : '' ], null, cls);

		let state;
		/* a WAN with Use off carries nothing for the LAN (IPv4 or IPv6), even
		 * when it is the only one up; the service steers while one is up */
		const unused = st.wans.some((w) => !w.enabled) ? ' ' + _('WANs with Use off carry no traffic from your devices.') : '';

		if (!st.running)
			state = [ 'triangle-alert', _('The WAN monitor is not running.') ];
		else if (st.mode == 'off')
			state = [ 'info', _('Off. Traffic uses the WAN with the lowest metric; no failover.') ];
		else if (!st.steering)
			state = [ 'info', _('Waiting for a second WAN. With only one WAN up, all traffic goes through it. Plug a phone (USB tethering) or a 4G/5G dongle into the USB port to add the USB WAN.') ];
		else if (!st.active)
			state = [ 'triangle-alert', _('No WAN in use is up, so your devices have no Internet. WANs with Use off carry no traffic from your devices; switch Use on for one of them to go online through it.') ];
		else
			state = [ 'circle-check', (st.mode == 'failover' ? _('Traffic goes through %s; the next healthy WAN takes over if it fails.').format(data.netLabel(st.active))
				: _('New connections are spread over the healthy WANs by weight.')) + unused ];

		const save = E('button', { 'type': 'button', 'class': 'btn cbi-button-action', 'click': (ev) => {
			const t = data.splitList(targets.value);

			if (!t.length || t.length > lim.max_targets || t.some((x) => !data.IP4.test(x))) {
				dom.content(msg, _('Enter 1 to %d IPv4 addresses to ping.').format(lim.max_targets));
				msg.className = 'u-ebar-msg u-bad';
				return;
			}
			ev.currentTarget.disabled = true;
			callSet(mode, t, +interval.value, wans.map((w) => ({ name: w.name, weight: Math.max(lim.weight_min, Math.min(lim.weight_max, +w.weight || 0)), enabled: !!w.enabled })))
				.then((r) => {
					if (!r?.ok) throw new Error(r?.error || _('Saving failed'));
					return reload();
				}).catch((e) => {
					save.disabled = false;
					dom.content(msg, e.message);
					msg.className = 'u-ebar-msg u-bad';
				});
		} }, [ _('Save') ]);

		draw();

		dom.content(root, [
			E('div', { 'class': 'u-form' }, [
				set.row(_('WAN Mode'), [ modeSel, E('div', { 'class': `u-mw-now${state[0] == 'triangle-alert' ? ' warn' : ''}` }, [ data.icon(state[0]), E('span', {}, [ state[1] ]) ]) ],
					_('IPv4 only; IPv6 follows the WAN metrics, but never goes out through a WAN with Use off.'), 'widest'),
				set.row(_('WANs'), rows_box, null, 'widest'),
				row(_('Health Check Targets'), targets, _('Pinged through every WAN. A WAN that answers none of them %d times in a row is taken out until it answers again.').format(st.down)),
				row(_('Check Every'), interval),
				E('div', { 'class': 'u-frow' }, [ E('div', { 'class': 'u-flabel' }), E('div', { 'class': 'u-sacts' }, [ save, msg ]) ])
			])
		]);

		return root;
	}
});
