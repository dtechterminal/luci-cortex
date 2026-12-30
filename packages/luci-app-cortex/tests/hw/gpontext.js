// Host test of cortex/hw.js gponText(): the fibre error counters.
// node gpontext.js path/to/data.js path/to/hw.js
'use strict';
String.prototype.format = function (...a) { let i = 0; return this.replace(/%[sd]/g, () => String(a[i++])); };
const fs = require('fs');
const L = { toArray: (v) => v == null ? [] : [].concat(v), env: {}, resource: (x) => x };
const load = (path, names, args) => new Function(...names, fs.readFileSync(path, 'utf8'))(...args);
const base = { extend: (o) => o };
const rpc = { declare: () => () => Promise.resolve(null) };
const tr = (s) => s;
const data = load(process.argv[2], [ 'L', 'baseclass', 'rpc', 'poll', 'uci', '_', 'E', 'document' ],
	[ L, base, rpc, {}, { get: () => null }, tr, () => ({}), {} ]);
const hw = load(process.argv[3], [ 'L', 'baseclass', 'rpc', 'data', '_', 'E' ], [ L, base, rpc, data, tr, () => ({}) ]);
let bad = 0;
const eq = (a, b, w) => { if (JSON.stringify(a) != JSON.stringify(b)) { console.log('FAIL', w, JSON.stringify(a), '!=', JSON.stringify(b)); bad++; } };
const text = (errors) => hw.gponText({ onu: { state: 'O5', laser: true, errors } }).errors;

eq(hw.gponText(null).errors, null, 'no status');
eq(text(undefined), null, 'firmware without the counters');
eq(text({ fec_down: true, fec_up: false, fec_codewords: 100, fec_corrected: 12, fec_uncorrectable: 0, lof: 2, bip: 0 }),
	{ fec: 'On from the provider · Off to the provider', codewords: '12 corrected · 0 not correctable', bip: '0', lof: '2' }, 'counters');
eq(text({ fec_down: false, fec_up: null, fec_corrected: 0, fec_uncorrectable: 0, lof: 0, bip: null }),
	{ fec: 'Off from the provider · — to the provider', codewords: '—', bip: '—', lof: '0' }, 'FEC off, BIP not read');
console.log(bad ? `gponText: ${bad} failed` : 'gponText: ok');
process.exitCode = bad ? 1 : 0;
