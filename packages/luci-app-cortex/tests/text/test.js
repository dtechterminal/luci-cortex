// node test.js RESOURCES_DIR (see run.sh)
'use strict';
const fs = require('fs'), path = require('path'), assert = require('assert');
const RES = process.argv[2];
let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.log(`FAIL ${name}: ${e.message}`); process.exitCode = 1; } };

/* just enough of a document, and LuCI's rule for strings: one string is read
   as HTML (kept in .html here), the strings of a list are text */
class Node {
	constructor(tag) { this.tag = tag; this.kids = []; this.attrs = {}; this.on = {}; }
	appendChild(k) { this.kids.push(k); return k; }
}
const luci = {
	elem: (x) => x instanceof Node,
	append(node, k) {
		if (Array.isArray(k)) { k.forEach((x) => { if (x != null) node.kids.push(x instanceof Node ? x : String(x)); }); }
		else if (typeof k == 'function') return this.append(node, k(node));
		else if (k instanceof Node) node.kids.push(k);
		else if (k != null) node.html = String(k);
	},
	content(node, k) { node.kids = []; delete node.html; return this.append(node, k); },
	create(tag, attrs, k) {
		const node = Array.isArray(tag) ? new Node('#list') : tag instanceof Node ? tag : new Node(tag);

		if (Array.isArray(tag)) tag.forEach((x) => node.kids.push(this.create(x)));
		for (const a in attrs) if (attrs[a] != null) (typeof attrs[a] == 'function' ? node.on : node.attrs)[a] = attrs[a];
		this.append(node, k);
		return node;
	}
};

/* LuCI's loader: the module's class must come from baseclass, and the module
   is what `new` gives */
class Base {}
Base.extend = (o) => { const C = class extends Base {}; Object.assign(C.prototype, o); return C; };
const load = (file, deps) => {
	const src = fs.readFileSync(path.join(RES, 'cortex', file), 'utf8');
	const names = [ ...src.matchAll(/^'require (\S+?)(?: as (\w+))?';$/gm) ].map((m) => m[2] || m[1]);
	const C = new Function(...names, src)(...names.map((x) => deps[x]));

	assert(C.prototype instanceof Base, `${file}: LuCI would refuse the module`);
	return new C();
};

const shown = [];
const ui = { hideModal() { return this; }, changes: {}, showModal(title, kids, ...cls) { shown.push([ luci.create('h4', {}, title), luci.create('div', {}, kids), cls ]); return 'dlg'; } };
ui.addNotification = ui.addTimeLimitedNotification = ui.showModal;
const dom = load('dom.js', { baseclass: Base, dom: luci });
const E = load('e.js', { baseclass: Base, dom });
const modal = load('modal.js', { baseclass: Base, ui, dom });
const NAME = '<b>name</b> & co';
const isText = (node, want) => { assert.strictEqual(node.html, undefined, 'read as HTML'); assert.deepStrictEqual(node.kids, want ?? [ NAME ]); };

t('E: a string is text, with and without attributes', () => {
	isText(E('p', {}, NAME)); isText(E('p', NAME)); isText(E('p', {}, [ NAME ])); isText(E('p', { 'class': 'x' }, () => NAME));
	isText(E('p', {}, 5), [ '5' ]); isText(E('p', {}, false), [ 'false' ]);
});
t('short: whole characters that fit, on one line', () => {
	assert.strictEqual(dom.short('Desk PC', 60), 'Desk PC');
	assert.strictEqual(dom.short('a\nb\u0000c', 60), 'a b c');
	for (const c of [ 'a', 'é', 'क', '😀' ]) {
		const s = dom.short(c.repeat(100), 60);
		assert(Buffer.byteLength(s) <= 60 && Buffer.byteLength(s) > 56 && !/\ufffd/.test(Buffer.from(s).toString()), c);
	}
	assert.strictEqual(dom.short(null, 60), '');
});
t('E: nodes, lists and nothing stay as they are', () => {
	const b = E('b');
	assert.deepStrictEqual(E('p', {}, b).kids, [ b ]); assert.deepStrictEqual(E('p', {}, [ b, null, NAME ]).kids, [ b, NAME ]);
	assert.deepStrictEqual(E('p', {}, null).kids, []); assert.deepStrictEqual(E([ b, 'i' ]).kids.map((x) => x.tag), [ 'b', 'i' ]);
});
t('E: the tag is a name', () => { for (const x of [ NAME, '<p>', '', 'a b' ]) assert.throws(() => E(x), TypeError); });
t('E: a handler is a function, text never is', () => {
	const f = () => {}, e = E('a', { 'click': f, 'onclick': 'x', 'OnLoad': 'x', 'srcdoc': 'x', 'title': NAME, 'hidden': '', 'rows': 3, 'x': null });
	assert.strictEqual(e.on.click, f); assert.deepStrictEqual(e.attrs, { title: NAME, hidden: '', rows: 3 });
});
t('dom: content and append show strings as text', () => {
	const p = new Node('p');
	dom.content(p, NAME); isText(p); dom.append(p, NAME); isText(p, [ NAME, NAME ]); dom.content(p, () => NAME); isText(p); dom.content(p, null); isText(p, []);
});
t('windows and notices: title and text are text', () => {
	for (const f of [ 'showModal', 'addNotification', 'addTimeLimitedNotification' ]) {
		assert.strictEqual(modal[f](NAME, NAME, 'wide'), 'dlg');
		const [ title, body, cls ] = shown.pop();
		isText(title); isText(body); assert.deepStrictEqual(cls, [ 'wide' ]);
	}
	modal.showModal(null, [ NAME ]); isText(shown.pop()[0], []);
	assert.strictEqual(modal.changes, ui.changes, 'the rest is LuCI\'s');
	assert.strictEqual(typeof modal.hideModal, 'function');
});
t('links: known schemes and addresses of this router', () => {
	for (const u of [ '', '#a', '/cgi-bin/luci', '?a=b:c', 'x/y:z', '//192.0.2.1/', 'http://192.0.2.1/', 'HTTPS://example.net', 'blob:x', 'mailto:a@example.net', 'tel:100' ])
		assert.strictEqual(E('a', { href: u }).attrs.href, u, u);
	for (const u of [ 'other:x', ' other:x', 'ot\ther:x', 'OTHER:x', 'data:text/plain,x', 'data:image/png,x' ])
		assert.strictEqual('href' in E('a', { href: u }).attrs, false, u);
	assert.strictEqual(E('img', { src: 'data:image/png;base64,AA' }).attrs.src, 'data:image/png;base64,AA');
	assert.strictEqual('src' in E('img', { src: 'data:text/html,x' }).attrs, false);
});

console.log(`text: ${n} passed`);
