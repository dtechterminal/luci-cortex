/*
 * Runs tests of pages, three at a time: each has its own router (serve.mjs)
 * and its own tab. The browser is argv[2], argv[3] a part of a test's name.
 */
import { launch } from './cdp.mjs';
import { serve } from './serve.mjs';

export async function suite(title) {
	let checks = 0, failed = 0;
	const browser = await launch(process.argv[2]), tests = [];

	async function one({ name, id, path, what, o }) {
		const t0 = Date.now(), say = [], is = (ok, text, got) => { checks++; if (ok !== true && !(ok && typeof ok != 'string')) { failed++; say.push(`    FAILED ${text}${typeof ok == 'string' ? `: ${ok}` : got === undefined ? '' : `: ${JSON.stringify(got)}`}`); } };
		const s = await serve(id, o.change), p = await browser.page({ width: 1900, height: 900, ...o.page });
		try {
			o.before?.(s);
			await p.goto(s.at(path));
			await what(p, is, s);
			is(!p.errors.length, 'no error or warning in the console', p.errors);
			/* the providers' pictures come from their own place; here nothing outside answers */
			const out = p.outside.filter((u) => !u.startsWith('https://static.ui.com/asn/'));
			is(!out.length, 'nothing asked outside this computer', out);
		}
		catch (e) { checks++; failed++; say.push(`    FAILED ${e.stack}`, `    console: ${JSON.stringify(p.errors)}`); }
		await p.close().catch(() => {});
		s.close();
		console.log([ `  ${say.length ? 'FAILED' : 'ok'} ${name} (${((Date.now() - t0) / 1000).toFixed(1)} s)`, ...say ].join('\n'));
	}

	return {
		/* o.before(server), o.change(router), o.page (width, height, phone, dark); a page's errors and questions outside fail it */
		test: (name, id, path, what, o = {}) => tests.push({ name, id, path, what, o }),
		/* n: tabs at a time; more for tests that only wait */
		async run(n = 3) {
			const list = tests.filter((t) => !process.argv[3] || t.name.includes(process.argv[3]));

			await Promise.all(Array.from({ length: n }, async () => { for (let t; (t = list.shift()); ) await one(t); }));
			await browser.close();
			console.log(`${title}: ${checks - failed} passed, ${failed} failed`);
			process.exit(failed ? 1 : 0);
		}
	};
}
