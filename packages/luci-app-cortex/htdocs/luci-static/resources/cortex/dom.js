'use strict';
'require baseclass';
'require dom';

/*
 * LuCI's dom functions for the Cortex pages, for plain text: a string is shown
 * as it is written. Every Cortex page uses this file as `dom`, cortex/e.js as
 * `E` and cortex/modal.js as `ui` (rule: names-as-text in tests/ssot). Licensed to the public under the Apache License 2.0.
 */

/* one string, number or boolean -> a list of one; nodes and lists stay */
const text = (k) => k == null || typeof k == 'object' ? k :
	typeof k == 'function' ? (node) => text(k(node)) : [ k ];

const LINKS = [ 'http', 'https', 'blob', 'mailto', 'tel', 'sip', 'sips' ];
const LINK_ATTRS = [ 'href', 'xlink:href', 'src', 'action', 'formaction', 'poster', 'data' ];

return baseclass.extend({
	text,

	content: (node, children) => dom.content(node, text(children)),
	append: (node, children) => dom.append(node, text(children)),

	/* do two elements hold the same */
	same: (a, b) => a.childNodes.length == b.childNodes.length &&
		Array.from(a.childNodes).every((n, i) => n.isEqualNode(b.childNodes[i])),

	/* the start of a name for a place with room for so many bytes, whole
	   characters only (a letter takes up to four) and on one line */
	short(text, bytes) {
		const size = new TextEncoder();
		let out = '';

		for (const c of String(text ?? '').replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')) {
			if (size.encode(out + c).length > bytes)
				break;
			out += c;
		}

		return out.trim();
	},

	/* an address a link or a picture may have: one of this router, or one
	   with a known scheme. Browsers skip spaces and control characters in
	   front of and inside the scheme, so this does too. */
	link(url, picture) {
		const s = String(url ?? '').replace(/[\u0000-\u0020\u007f-\u009f]+/g, '');
		const scheme = /^([^:/?#]*):/.exec(s)?.[1].toLowerCase();

		return scheme == null || LINKS.indexOf(scheme) >= 0 || (!!picture && /^data:image\//i.test(s));
	},

	/* E(tag, attrs, children) and its shorter forms, as in LuCI; the tag is a
	   name, a node or a list of these */
	create(tag, attrs, children) {
		if (!(attrs instanceof Object) || Array.isArray(attrs)) {
			children = attrs;
			attrs = null;
		}

		if (typeof tag == 'string' && !/^[A-Za-z][A-Za-z0-9-]*$/.test(tag))
			throw new TypeError('not the name of an element');

		const set = {};

		for (const k of Object.keys(attrs || {})) {
			const v = attrs[k], name = k.toLowerCase();

			/* a handler is a function; text is never one */
			if (typeof v != 'function' && (/^on/.test(name) || name == 'srcdoc'))
				continue;
			if (v != null && LINK_ATTRS.indexOf(name) >= 0 && typeof v != 'function' && !this.link(v, name == 'src'))
				continue;

			set[k] = v;
		}

		return dom.create(Array.isArray(tag) ? tag.map((t) => this.create(t)) : tag, set, text(children));
	}
});
