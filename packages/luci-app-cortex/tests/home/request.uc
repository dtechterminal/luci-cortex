// One request, as uhttpd hands it to LuCI: the variables in ARGV[0], the body in ARGV[1].
'use strict';
import { stdout } from 'fs';
import dispatch from 'luci.dispatcher';
import request from 'luci.http';

/* luci.core is a C library; mods/luci/core.uc can be imported, not required */
const load = require;
require = (m) => m == 'luci.core' ? {} : load(m);

let body = ARGV[1];
const http = request(json(ARGV[0]), () => { const b = body; body = null; return length(b) ? b : null; }, (...c) => { for (let x in c) stdout.write(x); });
dispatch(http);
http.close();
