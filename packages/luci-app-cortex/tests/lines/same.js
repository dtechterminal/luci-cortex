// The router (cortex.lineusage lines()) and the dashboard choose the same counter for each line.
'use strict';
const assert = require('assert').strict, fs = require('fs');
const [ , , res, got ] = process.argv;
const routers = JSON.parse(fs.readFileSync(`${__dirname}/routers.json`, 'utf8')), lines = JSON.parse(fs.readFileSync(got, 'utf8'));
const data = fs.readFileSync(`${res}/cortex/data.js`, 'utf8'), dash = fs.readFileSync(`${res}/view/cortex/dashboard.js`, 'utf8'), wansJs = fs.readFileSync(`${res}/cortex/wans.js`, 'utf8');
/* the functions themselves, cut out of the files */
const cut = (src, from, to) => { const i = src.indexOf(from), j = src.indexOf(to, i); assert(i >= 0 && j > i, from); return src.slice(i, j); };
const L = { toArray: (v) => v == null ? [] : Array.isArray(v) ? v : String(v).split(/\s+/), env: {} };
const rules = new Function('L', 'd', `
	const ip2n = () => 0, netOf = () => null, isPrivate = () => false;
	${cut(data, "const RELAY_PROTO", '/* A router behind this one without a name')}
	${cut(data, 'const isPon = ', '\n')}
	${cut(data, 'const isMainTable', '\n')}
	${cut(data, '		let uplink = null;\n', '		/* the IPv4 subnets of the WAN interfaces')}
	return { uplink, wans, bridge: brw ? { up: true, ...brw } : null, passthrough: ptw ? { up: true, ...ptw } : null, lan: d.ifaces.find((i) => i.interface == 'lan') ?? null };`);
const page = new Function('data', '_', `
	${cut(wansJs, 'const KIND = ', 'return baseclass.extend(')}
	const wans = { connections, isUplink };
	${cut(dash, 'function uplinkDev(', 'return view.extend({')}
	return { uplinkDev, ${cut(dash, '	connections() {', '	/* what the router knows of the line')} ${cut(dash, '	wanDev(w) {', '	/* its logo')} };`)({ wayName: String, netLabel: String, isPon: new Function(`${cut(data, 'const isPon = ', '\n')} return isPon;`)() }, String);

for (const [ name, r ] of Object.entries(routers)) {
	const netcfg = Object.fromEntries(Object.entries(r.net).map(([ n, s ]) => [ n, { '.name': n, '.type': 'interface', ...s } ]));
	const snap = { ...rules(L, { netcfg, ifaces: structuredClone(r.ifaces), wifaces: [] }), ports: (r.ports ?? []).map((device) => ({ device, up: true })) };
	const d = Object.assign({}, page, { snap, dev: page.uplinkDev(snap) });
	const shown = {};

	for (const w of d.connections())
		if (d.wanDev(w))
			shown[w.interface] = w.passed ? w.device : d.wanDev(w);
	assert.deepEqual(lines[name], shown, name);
}
console.log(`ok   the dashboard shows the same counters (${Object.keys(routers).length} routers)`);
