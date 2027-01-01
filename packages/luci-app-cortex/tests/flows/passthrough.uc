// The plugin reads what the firmware's g2425g-passthrough writes: here the
// firmware's own module (g2425g.passthrough) makes the state and names the
// files, and the plugin must understand them.
'use strict';

import * as fs from 'realfs';
import * as uci_stub from 'uci';
import * as pt from 'g2425g.passthrough';

const root = getenv('FLOWS_TEST_ROOT'), X = '198.51.100.77', MAC = '02:00:5e:00:4e:12';
const WAN = { up: true, l3_device: 'pppoept-wan', data: { pt_x: X, pt_session: '10' } };
const WAN6 = { up: true, 'ipv6-prefix': [ { address: '2001:db8:7b:1e::', mask: 64, preferred: 3600, valid: 7200 } ] };
const state = pt.next_state(null, { device: 'pon0.100', downstream: 'lan1.4051' }, WAN, WAN6, 10).state;
const lease = `40000 ${MAC} ${X} gateway *\n`;

if (pt.parse_lease(lease)?.mac != MAC) die('g2425g.passthrough reads leases in another way now\n');
let dir = root;
for (let d in split(substr(pt.STATE_DIR, 1), '/')) fs.mkdir(dir += '/' + d);
fs.writefile(`${root}${pt.STATE_DIR}/state.json`, sprintf('%J\n', state));
fs.writefile(root + pt.lease_file(state), lease);

uci_stub.reset();
global.FLOWS_IFACES = [
	{ interface: pt.WAN, up: true, l3_device: 'pppoept-wan' }, { interface: pt.LAN, up: true, l3_device: 'lan1.4051' } ];
global.FLOWS_MOCK_RESPONSES = { live: { total: 2, flows: [
	{ src: X, dst: '203.0.113.9', dir: 'outgoing' }, { src: '2001:db8:7b:1e::99', dst: '2001:db8:f00::1', dir: 'outgoing' } ] } };
for (let e in loadfile(ARGV[0], { raw_mode: true })()['cortex.flows'].live.call({ args: {} }).flows)
	if (e.src_mac != MAC || e.src_net != pt.LAN || e.dst_net != pt.WAN)
		die(`cortex.flows does not understand the passthrough's files: ${sprintf('%J', e)}\n`);
printf("cortex.flows: reads the firmware's passthrough files\n");
