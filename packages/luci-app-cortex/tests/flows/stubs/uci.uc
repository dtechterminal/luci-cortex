// Stub uci module for flows tests. State is in global.UCI_STORE
// so it's shared between the test and loadfile'd plugins.

function store() {
	global.UCI_STORE ??= {};
	return global.UCI_STORE;
}

export function cursor() {
	return {
		load: function(config) { store()[config] ??= {}; return true; },
		get: function(config, section, option) {
			if (option)
				return store()[config]?.[section]?.[option] ?? null;
			return store()[config]?.[section] ? section : null;
		},
		get_all: function(config, section) { return store()[config]?.[section] ?? null; },
		set: function(...args) {
			let config = args[0];
			store()[config] ??= {};
			if (length(args) == 3) {
				let section = args[1], stype = args[2];
				store()[config][section] ??= {};
				store()[config][section]['.type'] = stype;
				store()[config][section]['.name'] = section;
			} else {
				let section = args[1], option = args[2], value = args[3];
				store()[config][section] ??= {};
				store()[config][section][option] = value;
			}
		},
		delete: function(config, section, option) {
			if (option)
				delete store()[config]?.[section]?.[option];
			else
				delete store()[config]?.[section];
		},
		commit: function() { return true; },
		foreach: function(config, stype, cb) {
			let cfg = store()[config];
			if (!cfg) return;
			for (let name in cfg) {
				let s = cfg[name];
				if (type(s) != 'object') continue;
				if (stype && s['.type'] != stype) continue;
				cb(s);
			}
		}
	};
}

export function seed(config, section, option, value) {
	store()[config] ??= {};
	store()[config][section] ??= {};
	store()[config][section][option] = value;
}

export function seed_section(config, section, stype, data) {
	store()[config] ??= {};
	store()[config][section] = { '.type': stype, '.name': section, ...data };
}

export function reset() {
	global.UCI_STORE = {};
}
