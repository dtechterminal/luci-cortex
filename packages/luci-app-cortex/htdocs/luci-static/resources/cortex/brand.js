'use strict';
'require baseclass';
'require cortex.dom as dom';
'require rpc';
'require cortex.e as E';

/*
 * Custom header logo for luci-theme-cortex (Settings > System >
 * Appearance): preview, upload (SVG or PNG up to 64 KB) and remove. The
 * router checks the file (cortex.brand, rpcd) and refuses SVGs that could
 * run anything. Without an upload the theme shows its shipped logo.
 * Licensed to the public under the Apache License 2.0.
 */

const callLogo = rpc.declare({ object: 'cortex.brand', method: 'logo' });
const callSet = rpc.declare({ object: 'cortex.brand', method: 'logo_set', params: [ 'type', 'data' ] });
const callRemove = rpc.declare({ object: 'cortex.brand', method: 'logo_remove' });

/* Fallbacks: the router's cortex.brand logo method sends max and types
   (cortex-brand.uc MAX, TYPES); tests/brand checks these match. */
const LOGO_MAX = 64 * 1024;
const LOGO_TYPES = [ 'svg', 'png' ];
/* the web directory of the custom files (cortex-brand.uc DIR, header.ut) */
const CUSTOM_DIR = 'cortex-custom';
const DIR = L.resource(`../${CUSTOM_DIR}`);
const SHIPPED = L.resource('../cortex/brand-logo.svg');
/* boards the login page's product photo shows (sysauth.ut keeps the same
   pattern; tests/brand checks they match) */
const PHOTO_MODEL = /G-2425G/;
const MIME = { svg: 'image/svg+xml', png: 'image/png' };

function b64(buf) {
	const u = new Uint8Array(buf);
	let s = '';

	for (let i = 0; i < u.length; i += 0x8000)
		s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));

	return btoa(s);
}

return baseclass.extend({
	LOGO_MAX: LOGO_MAX,
	LOGO_TYPES: LOGO_TYPES,
	CUSTOM_DIR: CUSTOM_DIR,
	PHOTO_MODEL: PHOTO_MODEL,

	/* the control for a set.Form text row */
	control() {
		const img = E('img', { 'class': 'u-logo-prev', 'alt': '' });
		const what = E('span', { 'class': 'u-muted' });
		const msg = E('span', { 'class': 'u-logo-msg' });
		let max = LOGO_MAX, types = LOGO_TYPES;
		const file = E('input', { 'type': 'file', 'accept': LOGO_TYPES.map((t) => `.${t}`).concat(LOGO_TYPES.map((t) => MIME[t])).join(','), 'hidden': '' });
		const rm = E('button', { 'type': 'button', 'class': 'btn' }, [ _('Remove') ]);
		const say = (t, bad) => { dom.content(msg, t || ''); msg.className = `u-logo-msg${bad ? ' u-bad' : t ? ' u-ok' : ''}`; };

		const show = (cur) => {
			const own = cur?.file;

			if (cur?.max > 0) max = cur.max;
			if (Array.isArray(cur?.types) && cur.types.length) types = cur.types;

			img.src = own ? `${DIR}/${cur.file}?v=${cur.mtime}` : SHIPPED;
			/* KB here is 1024 bytes on purpose, unlike data.fmtBytes(): the limit
			   is shown as max / 1024 ("64 KB", the router's MAX), so a file at the
			   limit reads 64.0 KB, not 65.5 KB */
			dom.content(what, own ? _('Your logo (%s, %.1f KB)').format(cur.type.toUpperCase(), cur.size / 1024) : _('Default logo'));
			rm.disabled = !own;
		};

		file.addEventListener('change', () => {
			const f = file.files[0];
			const type = types.filter((t) => new RegExp(`\\.${t}$`, 'i').test(f?.name || '') || f?.type == MIME[t])[0] || null;

			file.value = '';

			if (!f) return;
			if (!type) return say(_('Use an SVG or PNG image.'), true);
			if (f.size > max) return say(_('The file is larger than %d KB.').format(max / 1024), true);

			say(_('Uploading…'));
			f.arrayBuffer().then((buf) => callSet(type, b64(buf))).then((r) => {
				if (!r || r.error) throw new Error(r?.error || _('The router did not accept the file.'));

				show(r);
				say(_('Saved. Reload the page to see it in the header.'));
			}).catch((e) => say(e.message, true));
		});

		rm.addEventListener('click', () => callRemove().then(() => {
			show(null);
			say(_('Removed. Reload the page to see the default logo.'));
		}).catch((e) => say(e.message, true)));

		callLogo().then(show, () => show(null));

		return E('div', { 'class': 'u-logo-ctl' }, [
			E('div', { 'class': 'u-logo-box' }, [ img ]),
			E('div', { 'class': 'u-logo-side' }, [
				what,
				E('div', { 'class': 'u-sacts' }, [ E('button', { 'type': 'button', 'class': 'btn', 'click': () => file.click() }, [ _('Upload…') ]), rm, file ]),
				msg
			])
		]);
	}
});
