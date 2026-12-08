// Host test stub of ucode's uci module: g2425g-fxs enabled, mode voice.
export function cursor() {
	return {
		load: () => true,
		get: (c, s, o) => ({ enabled: '1', mode: 'voice' })[o]
	};
}
