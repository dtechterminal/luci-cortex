// a stand-in for ucode's uci module: the settings are a JSON file,
// { config: { section: { ".type": ..., option: value } } }
import { readfile } from 'fs';

export function cursor(file) {
	const all = json(readfile(file));

	return {
		get_all: (c, s) => all[c]?.[s],
		get_first: function(c, t, o) {
			for (let n, s in all[c] ?? {})
				if (s['.type'] == t)
					return s[o];
		},
		foreach: function(c, t, fn) {
			for (let n, s in all[c] ?? {})
				if (s['.type'] == t)
					fn({ '.name': n, ...s });
		}
	};
};
