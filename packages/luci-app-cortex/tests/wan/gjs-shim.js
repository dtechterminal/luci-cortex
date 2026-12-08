/*
 * Runs run.js under gjs when node is not installed: the few node APIs it
 * uses (fs.readFileSync, path.join, __dirname, process.exit) on GLib.
 *
 *   gjs gjs-shim.js run.js
 */
const GLib = imports.gi.GLib;
const file = ARGV[0];
const read = (p) => new TextDecoder().decode(GLib.file_get_contents(p)[1]);
const mods = {
	fs: { readFileSync: (p) => read(p) },
	path: { join: (...a) => GLib.build_filenamev(a) }
};
const proc = { argv: [ 'gjs', file ].concat(ARGV.slice(1)), exit: (c) => imports.system.exit(c) };

new Function('require', '__dirname', 'process', read(file).replace(/^#!.*\n/, ''))((m) => mods[m], GLib.path_get_dirname(file), proc);
