// The theme colours are written once, in luci-theme-cortex cascade.css
// :root. Two places must keep literal copies, and this checks them:
//   - cortex/app.css body.u-fallback: the tokens when another theme is
//     active (data.js adds the class);
//   - var(--u-x, #hex) fallbacks in cortex/app.css and update.css
//     (update.css also loads without app.css).
//   node tokens.js cascade.css app.css update.css
'use strict';
const fs = require('fs');

const [ cascade, app, ...more ] = process.argv.slice(2).map((f) => ({ f, s: fs.readFileSync(f, 'utf8') }));
let fails = 0;
const fail = (m) => { fails++; console.log('FAIL ' + m); };

/* the first "<selector> {" block at the start of a line, as { --name: value } */
function block(src, sel) {
	const at = src.indexOf('\n' + sel + ' {\n');

	if (at < 0) return null;

	const body = src.slice(at, src.indexOf('\n}', at + 1)).replace(/\/\*[^]*?\*\//g, '');
	const vars = {};

	for (const m of body.matchAll(/(--[a-z0-9-]+)[ \t]*:[ \t]*([^;]+);/g))
		vars[m[1]] = m[2].trim();

	return vars;
}

const hex = (n) => (+n).toString(16).padStart(2, '0');

/* one spelling per colour: #rrggbb for solid ones, rgba(r,g,b,a) otherwise */
function norm(v) {
	v = v.replace(/\s+/g, ' ').trim().toLowerCase();

	let m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(v);
	if (m) return '#' + m[1] + m[1] + m[2] + m[2] + m[3] + m[3];

	m = /^rgb\( *([0-9]+) *, *([0-9]+) *, *([0-9]+) *\)$/.exec(v);
	if (m) return '#' + hex(m[1]) + hex(m[2]) + hex(m[3]);

	return v.replace(/ *, */g, ',').replace(/\( */g, '(').replace(/ *\)/g, ')');
}

/* substitutes var(--x) and var(--x, fallback) from vars, innermost first */
function resolve(v, vars, depth) {
	if ((depth || 0) > 10) return v;

	const r = v.replace(/var\((--[a-z0-9-]+)(?: *, *([^()]*))?\)/g, (all, n, fb) =>
		n in vars ? resolve(vars[n], vars, (depth || 0) + 1) : (fb != null ? fb : all));

	return r == v ? v : resolve(r, vars, (depth || 0) + 1);
}

const root = block(cascade.s, ':root');

if (!root || !root['--u-blue']) {
	fail(`${cascade.f}: no :root block with the colour tokens`);
	process.exit(1);
}

const theme = (n) => n in root ? norm(resolve(root[n], root)) : null;

/* 1. body.u-fallback equals :root, except the values that differ on purpose */
const OWN = [ '--u-sh-low', '--u-sh-panel', '--u-head-h', '--u-strip-h' ];
const fb = block(app.s, 'body.u-fallback');

if (!fb) fail(`${app.f}: no body.u-fallback block`);
else for (const [ n, v ] of Object.entries(fb)) {
	if (OWN.includes(n)) continue;

	const want = theme(n), got = norm(resolve(v, fb));

	if (want == null) fail(`${app.f}: body.u-fallback ${n} is not a theme token`);
	else if (got != want) fail(`${app.f}: body.u-fallback ${n} is ${got}, the theme has ${want}`);
}

/* 2. literal fallbacks of theme colours equal the theme */
let seen = 0;

for (const { f, s } of [ app, ...more ]) {
	for (const m of s.matchAll(/var\((--u-[a-z0-9-]+) *, *(#[0-9a-fA-F]{3,6})\)/g)) {
		const want = theme(m[1]);

		/* page tokens (--u-lat, --u-log-notice) are set by their pages */
		if (want == null) continue;

		seen++;
		if (norm(m[2]) != want) fail(`${f}: var(${m[1]}, ${m[2]}): the theme has ${want}`);
	}

	for (const m of s.matchAll(/var\((--u-[a-z0-9-]+-rgb) *, *([0-9]+ *, *[0-9]+ *, *[0-9]+)\)/g)) {
		const want = root[m[1]] && norm(root[m[1]]);

		seen++;
		if (want != norm(m[2])) fail(`${f}: var(${m[1]}, ${m[2]}): the theme has ${root[m[1]]}`);
	}
}

if (!seen) fail('no var() colour fallbacks found: is the pattern still right?');

/* 3. self-test: the resolver reads the theme, and a drifted copy (the old
 * fallback --u-blue-2) would not compare equal */
if (theme('--u-blue') != norm('#006EFF') || norm(resolve('rgba(var(--u-blue-rgb), .1)', root)) != norm('rgba(0, 110, 255, .1)') ||
		norm('#0059d5') == theme('--u-blue-2'))
	fail('self-test: the token resolver is broken');

console.log(fails ? `${fails} theme token copies drifted` : `theme token copies: ok (${Object.keys(fb || {}).length} fallback tokens, ${seen} var() fallbacks)`);
process.exitCode = fails ? 1 : 0;
