'use strict';
'require baseclass';
'require rpc';
'require cortex.data as data';

/*
 * What collectd wrote down (RRD files in RAM), for the charts (cortex/chart.js)
 * and the tables of Internet connections (cortex/wancells.js), which need no
 * chart. Licensed to the public under the Apache License 2.0.
 */

const callKept = rpc.declare({ object: 'cortex.flows', method: 'kept', params: [ 'kind', 'dev', 'range' ], expect: { '': {} } });

/* how far back a range goes, and its resolution (s) */
const ASK = { '1h': [ '-1h', 60 ], '1d': [ '-1d', 300 ], '1w': [ '-1w', 2100 ], '1m': [ '-30d', 2100 ] };

/* d: { times, cols } of rrd(). The times without a value get that of their hour:
   hours [ [ t (s), rx, tx, rx peak, tx peak ] ], from column k on */
function fill(d, hours, k) {
	if (!d || !hours?.length)
		return d;

	const at = new Map(hours.map((h) => [ h[0], h ]));

	d.times.forEach((t, i) => {
		const s = t / 1000 - 1, h = at.get(s - s % 3600);

		if (h && d.cols[0]?.[i] == null && d.cols[1]?.[i] == null)
			[ 0, 1 ].forEach((c) => { (d.cols[c] ??= [])[i] = h[k + c]; });
	});
	return d;
}

/* rrdtool fetch of a file -> { times: [ms], cols: [ [ value|null, ... ] per data source ] } or null */
function fetch(file, range, consolidation) {
	const [ start, res ] = ASK[range];

	return L.resolveDefault(data.exec('/usr/bin/rrdtool', [ 'fetch', file, consolidation, '-s', start, '-r', String(res) ]), null).then((r) => {
		if (!r || r.code != 0)
			return null;

		const out = { times: [], cols: [] };

		String(r.stdout || '').split('\n').forEach((l) => {
			const m = l.match(/^(\d+):((?:\s+\S+)+)/);

			if (!m)
				return;

			out.times.push(+m[1] * 1000);
			m[2].trim().split(/\s+/).forEach((x, k) => {
				const n = parseFloat(x);

				(out.cols[k] ??= []).push(isFinite(n) ? n : null);
			});
		});

		return out;
	});
}

/* the same; collectd began anew with the router: what was before is on the USB drive, when there is one */
function read(file, range, consolidation = 'AVERAGE') {
	const asked = fetch(file, range, consolidation), dev = file.match(/\/interface-([^/]+)\/if_octets\.rrd$/)?.[1];

	if (!dev || (range != '1w' && range != '1m'))
		return asked;

	return Promise.all([ asked, L.resolveDefault(callKept('ports', dev, range), null) ]).then(([ d, k ]) => fill(d, k?.hours, consolidation == 'MAX' ? 3 : 1));
}

return baseclass.extend({ ASK, fill, read });
