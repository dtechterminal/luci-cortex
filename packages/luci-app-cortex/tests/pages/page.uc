// The page as LuCI sends it: the theme's real header and footer around
// luci-base's view.ut, with the values its dispatcher gives them.
'use strict';

import * as fs from 'fs';
import * as ubus from 'ubus';

const root = getenv('DOCUMENT_ROOT'), theme = getenv('THEME_TEMPLATES'), view = ARGV[0], path = split(ARGV[1], '/');
const esc = (s) => replace(replace(replace(s ?? '', '&', '&amp;'), '<', '&lt;'), '"', '&quot;');
/* LuCI gives every page a new one (DTTOS-wrt-main configs/feed-patches/luci) */
const headers = {}, NONCE = '00112233445566778899aabbccddeeff';
const env = {
	media: '/luci-static/cortex', resource: '/luci-static/resources', theme: 'cortex', blank_page: false,
	pkgs_update_time: 1, config: {}, css: null, version: { distname: 'OpenWrt', distversion: 'SNAPSHOT', luciname: 'LuCI' },
	http: { getenv: (k) => ({ DOCUMENT_ROOT: root, REMOTE_ADDR: '192.0.2.10', SCRIPT_NAME: '/cgi-bin/luci', HTTP_HOST: getenv('HTTP_HOST') })[k], prepare_content: () => '', header: (k, v) => { headers[k] = v; } },
	script_nonce: NONCE,
	ctx: { path, request_path: path, authsession: '0123456789abcdef0123456789abcdef' },
	dispatched: { title: ARGV[2], action: { type: 'view', path: view } },
	dispatcher: { lang: 'en', build_url: (...p) => '/cgi-bin/luci/' + join('/', p), lookup: () => null },
	ubus, striptags: (s) => replace(s ?? '', /<[^>]*>/g, ''), entityencode: esc, _: (s) => s, lua_active: false, rollback_token: null
};

for (let k, v in env) global[k] = v;
/* luci.core is a C library; mods/luci/core.uc can be imported, not required */
const load = require;
require = (m) => m == 'luci.core' ? {} : load(m);

const head = render(loadfile(theme + '/header.ut', { raw_mode: false }));
/* the first line: what the theme adds to the answer's headers */
print(`${headers}\n`, head);
const L = { media: env.media, resource: env.resource, scriptname: '/cgi-bin/luci', documentroot: root, requestpath: path, dispatchpath: path,
	pollinterval: 5, ubuspath: '/ubus/', sessionid: env.ctx.authsession, token: 'bench', nodespec: { satisfied: true, readonly: false } };
print(`<script src="/luci-static/resources/luci.js?v=1"></script><script nonce="${NONCE}">L = new LuCI(${L});</script>
<div id="view"><div class="spinning">Loading view…</div><script nonce="${NONCE}">L.require('ui').then(function(ui) { ui.instantiateView('${view}'); });</script></div>\n`);
print(render(loadfile(theme + '/footer.ut', { raw_mode: false })));
