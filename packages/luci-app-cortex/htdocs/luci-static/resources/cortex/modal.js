'use strict';
'require baseclass';
'require ui';
'require cortex.dom as dom';

/*
 * LuCI's ui for the Cortex pages: 'require cortex.modal as ui'. The titles and
 * texts of its windows and notices are text, see cortex/dom.js; the rest is
 * LuCI's. Licensed to the public under the Apache License 2.0.
 */
const safe = Object.assign(Object.create(ui), {
	showModal: (title, children, ...cls) => ui.showModal(dom.text(title), dom.text(children), ...cls),
	addNotification: (title, children, ...cls) => ui.addNotification(dom.text(title), dom.text(children), ...cls),
	addTimeLimitedNotification: (title, children, ...rest) => ui.addTimeLimitedNotification(dom.text(title), dom.text(children), ...rest)
});

function Module() { return safe; }

Module.prototype = Object.create(baseclass.prototype);

return Module;
