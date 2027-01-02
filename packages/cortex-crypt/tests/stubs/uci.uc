// a stand-in for ucode's uci module that keeps the settings in a JSON file,
// { config: { section: { ".type": ..., option: value } } }
import { readfile, writefile } from 'fs';

export function cursor(file) {
	const all = json(readfile(file) ?? '{}');

	return {
		load: () => true,
		foreach: (c, t, fn) => { for (let n, s in all[c] ?? {}) if (s['.type'] == t) fn({ '.name': n, ...s }); },
		add: (c, t) => { all[c] ??= {}; const n = `cfg${length(all[c])}_${time()}${length(sprintf('%J', all))}`; all[c][n] = { '.type': t }; return n; },
		set: (c, s, o, v) => { all[c] ??= {}; if (v == null) all[c][s] = { '.type': o, ...(all[c][s] ?? {}) }; else all[c][s][o] = v; },
		delete: (c, s) => { delete all[c]?.[s]; },
		commit: () => writefile(file, sprintf('%J', all))
	};
};
