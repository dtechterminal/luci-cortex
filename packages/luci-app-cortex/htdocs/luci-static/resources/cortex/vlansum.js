'use strict';
'require baseclass';
'require cortex.data as data';
'require cortex.vlan as vlan';

/*
 * The networks of a port in words ("Native: Default · Tagged: All"), for the
 * pages that only show them; the forms are in cortex/vlanui.js. Licensed to
 * the public under the Apache License 2.0.
 */

/* io over a `uci get` result ({ section: { '.type', '.index', ... } }) */
function snapIO(values) {
	return {
		sections: (c, t) => c != 'network' ? [] : Object.values(values || {})
			.filter((s) => !t || s['.type'] == t).sort((a, b) => (a['.index'] ?? 0) - (b['.index'] ?? 0))
	};
}

const label = (n) => data.netLabel(n);

function netLabel(m, vid) {
	const n = m.netOf(vid);

	return n ? (n.def ? _('Default') : label(n.name)) : `VLAN ${vid}`;
}

/* Model from a data.js snapshot (no extra request). */
function fromSnap(snap) {
	try { return snap?.netcfg ? vlan.model(snapIO(snap.netcfg)) : null; }
	catch (e) { return null; }
}

/* { native, tagged, text, short } for a port, or null */
function summary(m, port) {
	const s = m ? vlan.summary(m, port, (n) => netLabel(m, m.vidOfNet(n))) : null;

	if (!s)
		return null;

	const native = s.native ?? _('None');
	const tagged = s.tagged == 'all' ? _('All') : s.tagged == 'none' ? _('None') : s.tagged.length ? s.tagged.join(', ') : _('None');

	return { native, tagged, text: _('Native: %s · Tagged: %s').format(native, tagged), short: `${native} · ${tagged}` };
}

return baseclass.extend({ label, netLabel, fromSnap, summary });
