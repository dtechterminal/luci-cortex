'use strict';
'require baseclass';
'require cortex.dom as dom';

/*
 * E() for the Cortex pages: 'require cortex.e as E'. Strings are text, see
 * cortex/dom.js. LuCI makes one object of each module's class; this class
 * hands out the function instead.
 * Licensed to the public under the Apache License 2.0.
 */
const E = (tag, attrs, children) => dom.create(tag, attrs, children);

function Module() { return E; }

Module.prototype = Object.create(baseclass.prototype);

return Module;
