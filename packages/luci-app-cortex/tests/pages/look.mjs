// node look.mjs <router> <path> [out.png] [phone] : one page, its picture and its errors (by hand)
import { launch, sleep } from './cdp.mjs';
import { serve } from './serve.mjs';
const [ , , id, path, out, phone ] = process.argv;
const b = await launch(process.env.CHROMIUM || 'chromium'), s = await serve(id);
const p = await b.page(phone ? { width: 390, height: 844, phone: true } : { width: 1310, height: 900 });
await p.goto(s.at(path)); await sleep(+process.env.WAIT || 2500);
if (process.env.EVAL) { console.log(await p.eval(process.env.EVAL)); await sleep(800); }
if (out) await p.shot(out);
console.log('errors', p.errors, 'missing', [ ...s.missing ], 'lost', s.lost, 'outside', p.outside);
await b.close(); s.close();
