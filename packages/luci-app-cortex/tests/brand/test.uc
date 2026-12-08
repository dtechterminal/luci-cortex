// Host test for the custom-logo SVG filter of the rpcd plugin cortex.brand
// (root/usr/share/rpcd/ucode/cortex-brand.uc). Run with tests/brand/run.sh.
//
// A refused file never reaches the write; an accepted one goes on to store
// the file, which fails on the host (no /www), so "accepted" means any
// answer that is not a "Refused: ..." error.
'use strict';

const plugin = loadfile(ARGV[0])()['cortex.brand'];
let failed = 0, passed = 0;

function set_svg(svg) {
	return plugin.logo_set.call({ args: { type: 'svg', data: b64enc(svg) } });
}

function refused(svg) {
	return index(set_svg(svg)?.error ?? '', 'Refused:') == 0;
}

function check(cond, what) {
	if (cond) {
		passed++;
	}
	else {
		failed++;
		warn(sprintf('FAIL %s\n', what));
	}
}

const OPEN = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 10 10">';

const good = {
	'plain': OPEN + '<rect width="10" height="10" fill="#123"/></svg>',
	'xml declaration': '<?xml version="1.0" encoding="UTF-8"?>\n' + OPEN + '<circle r="4"/></svg>',
	'local xlink:href': OPEN + '<defs><path id="p" d="M0 0h5"/></defs><use xlink:href="#p"/></svg>',
	'local url()': OPEN + '<defs><linearGradient id="g"/></defs><rect fill="url(#g)" width="5" height="5"/></svg>',
	'comment': OPEN + '<!-- made with an editor --><rect width="1" height="1"/></svg>',
	'style with local url': OPEN + '<style>rect { fill: url(#g); }</style><rect width="1" height="1"/></svg>',
	'named entity': OPEN + '<text>A &amp; B</text></svg>',
	'non-ASCII text': OPEN + '<text>Caf\u00e9: open</text></svg>',
	'prefixed attribute only': OPEN + '<g xml:space="preserve"><rect/></g></svg>'
};

const bad = {
	'not an svg': '<html><body>hi</body></html>',
	'script': OPEN + '<script>alert(1)</script></svg>',
	'prefixed script': '<svg xmlns="http://www.w3.org/2000/svg"><s:script xmlns:s="http://www.w3.org/2000/svg">alert(1)</s:script></svg>',
	'prefixed closing tag': OPEN + '<g></s:g></svg>',
	'prefixed svg root': '<svg:svg xmlns:svg="http://www.w3.org/2000/svg"><svg viewBox="0 0 1 1"/></svg:svg>',
	'non-ASCII prefix': '<svg xmlns="http://www.w3.org/2000/svg"><\u00e9:script xmlns:\u00e9="http://www.w3.org/2000/svg">alert(1)</\u00e9:script></svg>',
	'mixed non-ASCII prefix': '<svg xmlns="http://www.w3.org/2000/svg"><a\u00e9:script xmlns:a\u00e9="http://www.w3.org/2000/svg">alert(1)</a\u00e9:script></svg>',
	'non-ASCII prefixed closing tag': OPEN + '<g></\u00e9:g></svg>',
	'CSS escaped import': OPEN + '<style>@\\69mport "https://example.com/x.css";</style></svg>',
	'CSS escaped url()': OPEN + '<style>rect { fill: u\\72l(https://example.com/x); }</style></svg>',
	'CSS escape in style attribute': OPEN + '<rect style="fill: u\\72l(https://example.com/x)"/></svg>',
	'decimal char ref': OPEN + '<a href="#x"><rect/></a><a xlink:href="&#106;avascript:alert(1)"/></svg>',
	'hex char ref': OPEN + '<a xlink:href="&#x6a;avascript:alert(1)"/></svg>',
	'event handler': OPEN + '<rect onload="alert(1)"/></svg>',
	'foreignObject': OPEN + '<foreignObject><div/></foreignObject></svg>',
	'external href': OPEN + '<image href="https://example.com/x.png"/></svg>',
	'external url()': OPEN + '<rect fill="url(https://example.com/x)"/></svg>',
	'import split by a comment': OPEN + '<style>@im<!-- -->port "https://example.com/x.css";</style></svg>',
	'url split by a comment': OPEN + '<style>rect { fill: u<!-- -->rl(https://example.com/x); }</style></svg>',
	'import split by CDATA': OPEN + '<style><![CDATA[@im]]><![CDATA[port "https://example.com/x.css";]]></style></svg>',
	'script in CDATA marker split': OPEN + '<sc<![CDATA[]]>ript>alert(1)</script></svg>',
	'stylesheet PI': '<?xml-stylesheet href="https://example.com/x.css"?>' + OPEN + '</svg>',
	'other PI': '<?php echo 1; ?>' + OPEN + '</svg>',
	'entity': '<!DOCTYPE svg [<!ENTITY x "y">]>' + OPEN + '</svg>'
};

for (let name, svg in good)
	check(!refused(svg), 'accepted: ' + name + ' -> ' + (set_svg(svg)?.error ?? 'ok'));

for (let name, svg in bad)
	check(refused(svg), 'refused: ' + name);

let many = OPEN;

for (let i = 0; i < 600; i++)
	many += '<!---->';

check(refused(many + '</svg>'), 'refused: too many comments');

check(plugin.logo_set.call({ args: { type: 'png', data: b64enc('not a png') } })?.error == 'Not a PNG image.', 'png magic checked');

/*
 * The logo rules have one home (cortex-brand.uc MAX, TYPES, DIR); the web
 * UI (cortex/brand.js) and the theme header keep documented copies that
 * must agree. The product-photo model pattern is in brand.js and sysauth.ut.
 */
if (length(ARGV) > 1) {
	const read = (f) => require('fs').readfile(f) ?? '';
	const js = read(ARGV[1]), hdr = read(ARGV[2]), auth = read(ARGV[3]);
	const lst = (s) => map(match(s ?? '', /'[a-z]+'/g) ?? [], (m) => trim(m[0], "'"));
	const info = plugin.logo.call({});

	check(info.max == 65536 && join(',', info.types) == 'svg,png', `logo method sends max and types: ${sprintf('%J', info)}`);
	check(plugin.logo_set.call({ args: { type: 'gif', data: b64enc('x') } })?.error == 'Use an SVG or PNG image.', 'other types refused');
	check(index(plugin.logo_set.call({ args: { type: 'png', data: b64enc(sprintf('%65537s', '')) } })?.error ?? '', 'larger than 64 KB') > 0, 'size limit message');

	const jmax = match(js, /const LOGO_MAX = ([0-9]+) \* ([0-9]+);/);
	check(jmax && +jmax[1] * +jmax[2] == info.max, 'brand.js LOGO_MAX is the router\'s');
	check(sprintf('%J', lst(match(js, /const LOGO_TYPES = (\[[^\]]*\])/)?.[1])) == sprintf('%J', info.types), 'brand.js LOGO_TYPES is the router\'s');
	check(sprintf('%J', lst(match(hdr, /cxlogo_types = (\[[^\]]*\])/)?.[1])) == sprintf('%J', info.types), 'header.ut logo types are the router\'s');

	const dir = match(read(ARGV[0]), /const DIR = '[^']*\/([^\/']+)';/)?.[1];
	check(dir && match(js, /const CUSTOM_DIR = '([^']+)';/)?.[1] == dir, `brand.js CUSTOM_DIR is ${dir}`);
	check(dir && match(hdr, /const cxcustom = '([^']+)'/)?.[1] == dir, `header.ut cxcustom is ${dir}`);

	const pjs = match(js, /const PHOTO_MODEL = \/([^\/]+)\//)?.[1];
	const put = match(auth, /match\(board\.model \?\? '', \/([^\/]+)\//)?.[1];
	check(pjs && pjs == put, `photo model pattern: brand.js ${pjs}, sysauth.ut ${put}`);
}

printf('%d passed, %d failed\n', passed, failed);
exit(failed ? 1 : 0);
