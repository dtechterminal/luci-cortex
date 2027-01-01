// What the theme's header asks the router: its name.
export function connect() { return { call: (o, m) => m == 'board' ? { hostname: 'Router' } : {}, disconnect: () => true }; };
export function call(o, m) { return connect().call(o, m); };
