'use strict';

export function cursor() {
	return { get: () => null, get_all: () => null, load: () => true, foreach: () => true };
};
