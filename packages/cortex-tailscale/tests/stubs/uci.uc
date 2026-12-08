// a stand-in for ucode's uci module: an in-memory cortex-tailscale config
const store = { 'cortex-tailscale': { main: {} } };

export function cursor() {
	return {
		load: () => true,
		get: (c, s, o) => store[c]?.[s]?.[o],
		set: (c, s, o, v) => { store[c][s][o] = v; return true; },
		delete: (c, s, o) => { delete store[c][s][o]; return true; },
		commit: () => true
	};
}
