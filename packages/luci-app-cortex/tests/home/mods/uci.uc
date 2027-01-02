// /etc/config/luci with the theme of this run
const LUCI = { main: { mediaurlbase: getenv('HOME_THEME'), resourcebase: '/luci-static/resources', ubuspath: '/ubus/', lang: 'en' }, apply: {}, sauth: { sessiontime: '3600' }, themes: {} };
export function cursor() { return { load: () => true, foreach: () => true, get: (c, s, o) => c == 'luci' ? LUCI[s]?.[o] : null, get_all: (c, s) => c == 'luci' ? LUCI[s] : null }; };
