// Stub of cortex-clientid's vendor table: one made-up entry.
export const DIR = '/';
export function lookup(dir, mac) { return lc(substr(mac, 0, 8)) == '02:00:5e' ? { vendor: 'Ubiquiti' } : null; };
