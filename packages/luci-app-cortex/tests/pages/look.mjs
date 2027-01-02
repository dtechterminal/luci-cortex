// node look.mjs <router> <path> [out.png] [phone] : one page, its picture and its errors (by hand)
// BUSY=1 a full home, FIRST=1 (rh821) the first half hour behind another router (dashdata.mjs), RESTARTED=1 (rh821) the same after two planned restarts, DARK=1, SIZE=2200x1307, EVAL=<script>, WAIT=<ms>
import { launch, sleep } from './cdp.mjs';
import { serve } from './serve.mjs';
import { busy, firstDay, restarted, logo } from './dashdata.mjs';
const [ , , id, path, out, phone ] = process.argv, { BUSY, FIRST, RESTARTED, DARK, SIZE, EVAL, WAIT, CHROMIUM } = process.env;
const [ width, height ] = (SIZE || '1310x900').split('x').map(Number);
const b = await launch(CHROMIUM || 'chromium'), s = await serve(id, BUSY ? busy : FIRST ? firstDay : RESTARTED ? restarted : null);
const p = await b.page(phone ? { width: 390, height: 844, phone: true, dark: !!DARK, logo } : { width, height, dark: !!DARK, logo });
if (BUSY || FIRST || RESTARTED) setInterval(() => s.say('rates', s.router.answers['cortex.live.sample']()), 250).unref();
await p.goto(s.at(path)); await sleep(+WAIT || 2500);
if (EVAL) { console.log(await p.eval(EVAL)); await sleep(800); }
if (out) await p.shot(out);
console.log('errors', p.errors, 'missing', [ ...s.missing ], 'lost', s.lost, 'outside', p.outside);
await b.close(); s.close();
