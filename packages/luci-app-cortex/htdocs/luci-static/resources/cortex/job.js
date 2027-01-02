'use strict';
'require baseclass';
'require cortex.dom as dom';
'require cortex.modal as ui';
'require cortex.net as net';
'require cortex.e as E';

/*
 * Work on the router that takes seconds (the router's side: cortex.job): a service
 * begins it, its status says how it goes on, and a window waits for the end and says
 * how it was. Licensed to the public under the Apache License 2.0.
 */
const FAILED = _('This did not work. Try again.');

const button = (text, click, cls) => E('button', { 'type': 'button', 'class': `btn ${cls || ''}`, 'click': click }, [].concat(text));

/* s: { status() -> { job }, words: { a word of the router: a sentence }, failed, topic } */
async function run(s, asked) {
	const wrong = (e) => new Error(s.words[e] || s.failed || FAILED);
	let r = await asked.catch((e) => { console.warn('job:', e); throw new Error(_('The router did not answer. Try again.')); });

	if (!r?.ok) throw wrong(r?.error);
	/* null: not begun yet */
	for (let none = 0; none < 20;) {
		await net.next(s.topic, 1000, 3000);
		r = (await s.status())?.job;
		if (r?.state == 'done') return;
		if (r?.state == 'failed') throw wrong(r.error);
		if (!r) none++;
	}
	throw wrong();
}

return baseclass.extend({
	button, run,

	/* A window with a form. o: { title, intro: [ text ], form, label, cls, go(values) -> the
	   call, done(values) -> what to say after it, then(): after the end, good or bad } */
	ask(s, o) {
		const f = o.form, msg = E('span', { 'class': 'u-ebar-msg', 'role': 'status' });
		const cancel = button(_('Cancel'), ui.hideModal);
		const ok = button(o.label, () => {
			if (!f.validate()) return;
			ok.disabled = cancel.disabled = true;
			msg.className = 'u-ebar-msg';
			dom.content(msg, [ _('The router is working. This can take a minute.') ]);
			f.node.inert = true;
			run(s, o.go(f.values())).then(() => {
				/* somebody may have gone to another page meanwhile */
				if (msg.isConnected) ui.hideModal();
				if (o.done) ui.addNotification(null, E('p', {}, [ o.done(f.values()) ]), 'info');
			}, (e) => {
				ok.disabled = cancel.disabled = f.node.inert = false;
				msg.className = 'u-ebar-msg u-bad';
				dom.content(msg, [ e.message ]);
			}).then(o.then);
		}, o.cls || 'cbi-button-action important');

		f.refresh();
		ui.showModal(o.title, [ ...o.intro.map((t) => E('p', {}, [ t ])), f.node, E('div', { 'class': 'u-sacts' }, [ msg, cancel, ok ]) ]);
	}
});
