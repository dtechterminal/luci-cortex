// Host test of the Web Phone page's caller line: the number shows even when
// the provider sends a name with it. The real cortex/sipua.js reads the
// caller out of the From header; LuCI and the DOM are stubbed.
// node webphone.js path/to/sipua.js path/to/view/cortex/webphone.js
'use strict';
const fs = require('fs');
const E = (tag, attrs, kids) => ({ tag, kids });
const _ = (s) => s;
const sipua = new Function('baseclass', '_', fs.readFileSync(process.argv[2], 'utf8'))({ extend: (o) => o }, _);
const dom = { content(node, kids) { node.array = Array.isArray(kids); node.kids = [].concat(kids); } };
const page = new Function('view', 'dom', 'ui', 'data', 'set', 'voice', 'sipua', '_', 'E', fs.readFileSync(process.argv[3], 'utf8'))(
	{ extend: (o) => o }, dom, {}, {}, {}, {}, sipua, _, E);

const eq = (a, b, w) => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x != y) { console.log('FAIL', w, x, '!=', y); process.exitCode = 1; } };

/* the caller line for a ringing call: [ big text, small text ] */
const caller = (peer, typed) => {
	const p = Object.assign(Object.create(page), {
		call: { dir: 'in', peer }, elPeer: {}, elSub: {}, elInput: { value: typed || '', style: {} },
		root: { classList: { add() {}, remove() {} } }, showIncoming() {}
	});

	p.callState('ringing');
	/* LuCI's dom.content() reads a bare string as HTML; an array's strings become text */
	eq([ p.elPeer.array, p.elPeer.kids.every((k) => k.tag != 'small' || Array.isArray(k.kids)) ], [ true, true ], 'the caller is shown as text');
	return p.elPeer.kids.filter((k) => k !== '').map((k) => k.tag == 'small' ? k.kids[0] : k);
};

eq(caller(sipua.peerOf('"Unavailable" <sip:+15550101@192.0.2.1>;tag=a')), [ '+15550101', 'Unavailable' ], 'number first, then the name');
eq(caller(sipua.peerOf('<sip:+15550101@192.0.2.1>;tag=a')), [ '+15550101' ], 'number only');
eq(caller(sipua.peerOf('"200" <sip:200@192.0.2.1>;tag=a')), [ '200' ], 'a name equal to the number shows once');
eq(caller({ name: 'Home', number: '' }), [ 'Home' ], 'name only');
eq(caller(null, '101'), [ '101' ], 'no caller: the number typed');
eq(caller(null), [ 'Unknown' ], 'nothing known');

if (!process.exitCode) console.log('ok   web phone: the caller\'s number shows');
