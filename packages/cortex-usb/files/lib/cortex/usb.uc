// cortex.usb: what the router's USB port is used for. All of it is here: which uses
// there are, what a plugged-in device can do, which use it has, and how that is made
// so. The service (/usr/sbin/cortex-usb), the rpcd object (cortex.usb) and the tests
// import it.
//
// The rule: one device has one use. So a port with one device in it has one use, and
// only with a hub and several devices do uses run side by side. The kind of the device
// decides; where a device offers two, a person may choose the other one, and the router
// remembers that for the device. What a device offers besides its use is switched off in
// the kernel (the "authorized" of its interfaces), after files on it were closed. A
// drive that is in use keeps it: then nothing changes.
//
// One device is what one can take in the hand: a phone with several functions, and a
// modem that has a hub inside for its card reader. Names of devices are other people's
// text. Licensed to the public under the Apache License 2.0.

'use strict';

import { access, lsdir, readfile, readlink, realpath, writefile } from 'fs';
import { cursor } from 'uci';
import { printable, quote } from 'cortex.common';
import * as job from 'cortex.job';
import * as nas from 'cortex.nas';
import * as crypt from 'cortex.crypt';

const ROOT = getenv('USB_ROOT') ?? '';	// tests

export const PROGRAM = '/usr/sbin/cortex-usb';
export const RUN = ROOT + '/var/run/cortex-usb';
export const CONFIG = 'cortex-usb';
const NAS = getenv('USB_NAS') ?? '/usr/sbin/cortex-nas';
const BUS = ROOT + '/sys/bus/usb', DEVICES = BUS + '/devices', BLOCK = ROOT + '/sys/class/block', NET = ROOT + '/sys/class/net';

// The uses, the one that a device gets by itself first: nobody switches tethering on, or
// plugs in a modem, for the files on it. And the kernel's drivers that make each work:
// an image without them does not have the use
export const USES = {
	internet: [ 'rndis_host', 'cdc_ether', 'cdc_ncm', 'huawei_cdc_ncm', 'ipheth', 'cdc_eem', 'cdc_subset' ],
	storage: [ 'usb-storage', 'uas' ]
};
// the name of the network device that gives the internet: network.usb is for this one
export const WAN = 'usbwan';

// how many devices a choice is remembered for
const MAX_KEPT = 16;

const DEVICE = /^[0-9]+-[0-9.]+$/, APPLE = '05ac';
// interface class/subclass/protocol, as Linux' drivers match them
const IS_NET = /^(02\/(06|0c|0d)\/..|02\/02\/ff|e0\/01\/03|ef\/04\/01|ff\/fd\/01)$/;
const IS_MODEM = /^02\/0e\//, IS_PHONE = /^(06\/01\/01|ff\/42\/01)$/;

const attr = (dev, name) => trim(readfile(`${DEVICES}/${dev}/${name}`) ?? '');
const base = (p) => replace(p ?? '', /^.*\//, '');
const run = (...args) => system(`${join(' ', map(args, quote))} >/dev/null 2>&1`);

// the uses that this router's image has
export const uses = () => filter(keys(USES), (u) => length(filter(USES[u], (d) => access(`${BUS}/drivers/${d}`))) > 0);

// --- what is plugged in -----------------------------------------------------------

// the device that it is plugged into, null: the router itself
function parent(dev) {
	const p = match(dev, /^(.*)\.[0-9]+$/);

	return p ? p[1] : null;
}

// a part that is built in belongs to the device around it
function body(dev) {
	for (let p; attr(dev, 'removable') == 'fixed' && (p = parent(dev)); )
		dev = p;
	return dev;
}

function interfaces(dev, all) {
	return map(filter(all, (x) => index(x, `${dev}:`) == 0), (x) => {
		const kind = lc(join('/', map([ 'Class', 'SubClass', 'Protocol' ], (a) => attr(x, `bInterface${a}`))));
		const driver = base(readlink(`${DEVICES}/${x}/driver`)), on = attr(x, 'authorized') != '0';
		const storage = substr(kind, 0, 2) == '08';

		/* a maker's own class has no driver to tell by while it is off, but only
		   the two uses are ever switched off */
		return { name: x, kind, on, text: attr(x, 'interface'),
			use: storage ? 'storage' : driver in USES.internet || match(kind, IS_NET) || !on ? 'internet' : null };
	});
}

// what it is, in one word that the page has a name for
function kind_of(vendor, parts, offers) {
	const has = (re) => length(filter(parts, (i) => match(i.kind, re))) > 0;

	if (has(IS_PHONE) || vendor == APPLE && has(/^ff\/fd\/01$/) || length(filter(parts, (i) => i.text == 'MTP')))
		return 'phone';
	if (has(IS_MODEM))
		return 'modem';
	/* a phone that says no more looks like some modems */
	if ('internet' in offers)
		return 'net';
	if (has(/^08\//))
		return 'drive';
	return has(/^07\//) ? 'printer' : has(/^03\//) ? 'input' : has(/^(01|0e)\//) ? 'media' : 'other';
}

function label(dev) {
	const by = printable(attr(dev, 'manufacturer')), what = printable(attr(dev, 'product'));

	return substr(!by || index(lc(what), lc(by)) == 0 ? what : trim(`${by} ${what}`), 0, 48);
}

const kept = (c) => {
	const r = [];

	c.load(CONFIG);
	c.foreach(CONFIG, 'device', (s) => { push(r, s); });
	return r;
};
const settings = () => cursor(getenv('USB_UCI') ?? null);

/* [ { id, name, kind, offers, use, chosen, parts, nets, disks, online, link, left } ]
   id: until it is unplugged. left: what it still does besides its use */
export function look() {
	const all = sort(lsdir(DEVICES) ?? []), bodies = {}, have = uses(), list = kept(settings());

	for (let d in all)
		if (match(d, DEVICE) && attr(d, 'bDeviceClass') != '09')
			push(bodies[body(d)] ??= [], d);

	/* the names in this list whose path leads through one of the devices */
	const under = (list, devs) => map(filter(list, (x) => length(filter(devs, (d) => index(x.path ?? '', `/${d}/`) >= 0)) > 0), (x) => x.name);
	const blocks = map(filter(lsdir(BLOCK) ?? [], (b) => match(b, /^sd[a-z]+[0-9]*$/)), (b) => ({ name: b, path: realpath(`${BLOCK}/${b}`) }));
	const links = map(filter(lsdir(NET) ?? [], (n) => access(`${NET}/${n}/device`)), (n) => ({ name: n, path: realpath(`${NET}/${n}/device`) + '/' }));

	return map(sort(keys(bodies)), (b) => {
		const devs = bodies[b], parts = [];

		for (let d in devs)
			push(parts, ...interfaces(d, all));

		/* the one that does something gives the name */
		const main = filter(devs, (d) => length(filter(parts, (i) => i.use && index(i.name, `${d}:`) == 0)))[0] ?? devs[0];
		const offers = filter(have, (u) => length(filter(parts, (i) => i.use == u)) > 0), vendor = lc(attr(main, 'idVendor'));
		/* a phone has another product number with tethering on, so its serial number counts */
		const serial = `${vendor}:${substr(printable(attr(main, 'serial')) || lc(attr(main, 'idProduct')), 0, 64)}`;
		const chosen = filter(list, (s) => s.serial == serial && s.use in offers)[0]?.use, use = chosen ?? offers[0] ?? null;
		const nets = under(links, devs);

		return { id: `${b}/${attr(main, 'devnum')}`, name: label(main) || label(b), kind: kind_of(vendor, parts, offers), apple: vendor == APPLE, offers, use, chosen: !!chosen, serial,
			parts, nets, disks: under(blocks, devs),
			online: WAN in nets, link: length(filter(nets, (n) => trim(readfile(`${NET}/${n}/carrier`) ?? '') == '1')) > 0,
			left: filter(offers, (u) => u != use && length(filter(parts, (i) => i.use == u && i.on)) > 0) };
	});
};

// --- making it so -----------------------------------------------------------------

// all files on it closed and written, or the word for why not. Nothing is forced, and
// nothing on a drive is changed: an encrypted one is locked
function close_disks(unit) {
	const mine = (m) => base(m.device) in unit.disks;
	const mounts = () => filter(nas.parse_mounts(readfile(ROOT + '/proc/mounts')), mine);

	if (length(filter(mounts(), nas.is_system)))
		return 'system';
	for (let d in crypt.look().drives)
		if (d.open && d.device in unit.disks) {
			const bad = crypt.work({ what: 'lock', uuid: d.uuid }, () => null);

			if (bad)
				return bad;
		}
	for (let m in mounts())
		if (run(NAS, 'eject', m.device))
			return 'busy';
	return null;
}

const allow = (part, on) => writefile(`${DEVICES}/${part.name}/authorized`, on ? '1' : '0');

function settle(unit, use) {
	const off = filter(unit.parts, (i) => i.use && i.use != use && i.on), on = filter(unit.parts, (i) => i.use == use && !i.on);

	if (length(filter(off, (i) => i.use == 'storage'))) {
		const bad = close_disks(unit);

		if (bad)
			return bad;
	}
	for (let i in off)
		allow(i, false);
	for (let i in on)
		allow(i, true);
	/* all of them first: a network driver takes two at once */
	for (let i in on)
		writefile(`${BUS}/drivers_probe`, i.name);
	return null;
}

// the first device for the internet gets the name that network.usb goes by
function name_wan(units) {
	if (access(`${NET}/${WAN}`))
		return;

	const n = filter(units, (u) => u.use == 'internet' && length(u.nets))[0]?.nets?.[0];

	if (n && !run('ip', 'link', 'set', n, 'down') && !run('ip', 'link', 'set', n, 'name', WAN)) {
		run('logger', '-t', 'cortex-usb', `the USB internet device ${n} is now ${WAN}`);
		run('ip', 'link', 'set', WAN, 'up');
	}
}

export const jobs = job.create(RUN, PROGRAM);

// after something came or went, and at the start
export function apply() {
	return jobs.alone(() => {
		for (let u in look())
			if (length(u.left) || length(filter(u.parts, (i) => i.use && i.use == u.use && !i.on)))
				settle(u, u.use);
		name_wan(look());
	});
};

function remember(unit, use) {
	const c = settings(), old = kept(c), mine = filter(old, (s) => s.serial == unit.serial)[0];

	/* the longest known one makes room */
	if (!mine && length(old) >= MAX_KEPT)
		c.delete(CONFIG, old[0]['.name']);

	const s = mine?.['.name'] ?? c.add(CONFIG, 'device');

	c.set(CONFIG, s, 'serial', unit.serial);
	c.set(CONFIG, s, 'use', use);
	c.commit(CONFIG);
}

/* a: { id, use }. null, or the word for what went wrong: then the use is the old one */
export function work(a, changed) {
	return jobs.alone(() => {
		const j = { what: 'use', id: a.id, use: a.use, state: 'running' };

		jobs.tell(j);
		changed();

		const u = filter(look(), (x) => x.id == a.id)[0];
		const bad = !u ? 'gone' : !(a.use in u.offers) ? 'failed' : settle(u, a.use);

		if (!bad) {
			remember(u, a.use);
			name_wan(look());
		}
		jobs.tell({ ...j, state: bad ? 'failed' : 'done', error: bad });
		changed();
		return bad;
	});
};

export function status() {
	const pick = (u) => ({ id: u.id, name: u.name, kind: u.kind, apple: u.apple, offers: u.offers, use: u.use, chosen: u.chosen,
		online: u.online, link: u.link, left: u.left, disks: map(u.disks, (d) => `/dev/${d}`) });

	return { port: length(filter(lsdir(DEVICES) ?? [], (d) => match(d, /^usb[0-9]+$/))) > 0, uses: uses(), wan: 'usb', job: jobs.last(), devices: map(look(), pick) };
};
