// a stand-in for ubus: the networks are a JSON file
import { readfile } from 'fs';

export function connect() {
	return { call: () => json(readfile(getenv('IKEV2_NET'))) };
};
