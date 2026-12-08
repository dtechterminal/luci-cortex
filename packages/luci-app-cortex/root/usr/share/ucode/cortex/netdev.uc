// cortex.netdev: what a Linux network device name may be (IFNAMSIZ: at
// most 15 bytes), for the rpcd plugins and helpers that put one in a path
// or on a command line: cortex-isp.uc, /usr/libexec/cortex-isp and
// cortex-wan.uc. A UCI interface name is a different thing (it may be
// longer); those keep their own check.
//
// Licensed to the public under the Apache License 2.0.
'use strict';

export const NETDEV = /^[A-Za-z0-9._-]{1,15}$/;

export function valid_netdev(s) {
	return type(s) == 'string' && match(s, NETDEV) != null;
}
