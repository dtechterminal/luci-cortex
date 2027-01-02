export function hash(s, n) { let h = n ?? 0; for (let i = 0; i < length(s); i++) h = (h * 33 + ord(s, i)) % 0xffffffff; return h; };
export function load_catalog() {}; export function change_catalog() {}; export function get_translations() {};
export function translate() { return null; }; export function ntranslate() { return null; };
export function getuid() { return require('fs').stat(getenv('HOME_ROOT')).uid; };
export function getspnam() { return null; };
