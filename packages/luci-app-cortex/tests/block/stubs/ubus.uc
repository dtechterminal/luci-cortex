'use strict';
const up = (name, dev) => ({ interface: name, up: true, l3_device: dev });
export function connect() { return { call: () => ({ interface: [ up('lan', 'lan0'), up('iot', 'iot0'), up('wan', 'wan0') ] }) }; };
