// rpcd ucode plugin: object "cortex.wifi", read-only.
//   status -> cortex.wifipower status(): per radio what it may use, what it
//             uses and what was chosen, in dBm
'use strict';

import { status } from 'cortex.wifipower';

// nothing here has to outlive a call: rpcd may free this plugin while idle
global.rpcd_idle_unload = true;

return { 'cortex.wifi': { status: { call: () => status() } } };
