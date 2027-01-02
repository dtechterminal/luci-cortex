'use strict';
'require baseclass';
'require uci';
'require rpc';
'require cortex.set as set';
'require cortex.tzcountry as tzc';

/*
 * The router's country: one value, cortex.setup.country, and the one field
 * every page offers it with. Each radio has a copy (wireless.*.country); the
 * firmware puts it back after an update (uci-defaults/94-g2425g-country, which
 * reads the radios by the same rule as saved() here). Every other country or
 * region field of the router starts with it: value(). Licensed to the public
 * under the Apache License 2.0.
 */

const HOME = [ 'cortex', 'setup', 'country' ];
const callCountries = rpc.declare({ object: 'iwinfo', method: 'countrylist', params: [ 'device' ], expect: { results: [] } });
const callBoard = rpc.declare({ object: 'luci-rpc', method: 'getBoardJSON', expect: { '': {} } });

/* codes: what the radios' driver lists; image: the country the firmware
 * itself gives new radios (board.json) */
let codes = [], image = null;

/* 00 (the world domain) and anything else that is no country: null */
const valid = (v) => /^[A-Z]{2}$/.test(String(v || '').toUpperCase()) ? v.toUpperCase() : null;
const radios = () => uci.sections('wireless', 'wifi-device');

/* the radios at 160 MHz that a change to cc concerns */
const wide = (cc) => radios().filter((d) => /160$/.test(d.htmode || '') && valid(d.country) != cc);
/* channels 52 to 144 need radar detection, which only 160 MHz uses */
const radarChannel = (ch) => +ch >= 52 && +ch <= 144;

let names;
function name(cc) {
	try { names ??= new Intl.DisplayNames(undefined, { type: 'region' }); } catch (e) { names = null; }

	try { return names?.of(cc) || cc; } catch (e) { return cc; }
}

/* select choices [ code, 'Name (CC)' ]: the driver's, else every country */
function choices() {
	return codes.length ? codes.map((x) => [ x.iso3166, `${x.country} (${x.iso3166})` ]) :
		tzc.codes().map((cc) => [ cc, `${name(cc)} (${cc})` ]).sort((a, b) => a[1].localeCompare(b[1]));
}

function use(list, img) {
	codes = (list || []).filter((c) => valid(c?.iso3166));
	image = valid(img);
}

/* every radio's country, without doubles; the firmware's own is no choice */
const radioCodes = () => [ ...new Set(radios().map((d) => valid(d.country))) ];

/* The country somebody chose, or null. Radios that all agree on another one
 * than the home have the newer choice (LuCI's wireless page writes only them),
 * unless it is the firmware's own: that one cannot be told from a choice. */
function saved() {
	const r = radioCodes();

	return (r.length == 1 && r[0] && r[0] != image ? r[0] : null) || valid(uci.get(...HOME));
}

/* radios set to different countries, and no country of the router */
const mixed = () => !saved() && radioCodes().filter((cc) => cc && cc != image).length > 0;

return baseclass.extend({
	/* the uci files and lists the rest needs; for a page's load() */
	load() {
		return set.loadOpt([ 'cortex', 'wireless', 'system' ]).then(() => {
			const r = radios().map((d) => d['.name']);
			/* asked of each radio in turn: one may list nothing */
			const next = (i) => i >= r.length ? Promise.resolve([]) :
				set.quiet(callCountries(r[i]), []).then((l) => l?.length ? l : next(i + 1));

			return Promise.all([ next(0), set.quiet(callBoard(), null) ]);
		}).then(([ l, b ]) => use(l, b?.wlan?.defaults?.country));
	},
	use: use,
	saved: saved,
	choices: choices,
	/* a country code in the browser's language */
	name: name,
	label: (cc) => choices().find(([ k ]) => k == cc)?.[1] || (cc ? `${name(cc)} (${cc})` : ''),

	browserZone() {
		try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch (e) { return null; }
	},

	/* The suggestion while nobody chose: { cc, zone, browser } from this
	 * browser's time zone (a far better hint than its language: en-GB is common
	 * in India), else from the router's own once someone has set one */
	guess() {
		if (saved() || mixed())
			return null;

		const list = choices();
		const bz = this.browserZone();
		const rz = uci.sections('system', 'system')[0]?.zonename;

		for (const zone of [ bz, rz != 'UTC' ? rz : null ]) {
			const cc = zone ? tzc.of(zone) : null;

			if (cc && list.some(([ k ]) => k == cc))
				return { cc, zone, browser: zone == bz };
		}

		return null;
	},

	/* where the suggestion comes from, for the line below a field */
	guessText: (g) => (g.browser ?
		_('Suggested from this browser\'s time zone (%s). If the router is in another country, choose that one.') :
		_('Suggested from the router\'s time zone (%s). If the router is in another country, choose that one.')).format(g.zone.replace(/_/g, ' ')),

	/* what a country field starts with that has no value of its own */
	value() { return saved() || this.guess()?.cc || ''; },

	/* The router's country on form f, key "country". val: a choice of this
	 * page that is not saved yet; required: the form needs one; help: what it
	 * is for on this page. A suggestion counts as a change, so it can be saved. */
	field(f, label, o) {
		const g = this.guess();
		const val = o?.val || this.value();
		const list = choices();

		if (val && !list.some(([ k ]) => k == val))
			list.unshift([ val, this.label(val) ]);

		const sel = f.select('country', label, val, [ [ '', mixed() ? _('Different on each radio') : _('Select a country') ] ].concat(list), {
			unsaved: !!g && val == g.cc,
			help: [ g && val == g.cc ? this.guessText(g) : null, !saved() && image ? _('The radios use %s from the firmware until you save a country.').format(this.label(image)) : null,
				o?.help ].filter(Boolean).join(' '),
			validate: (v) => v || !(o?.required || saved()) ? null : _('Select the country the router is in.')
		});

		/* width: of the radio editor, where 160 MHz can be picked together with it */
		f.text('', set.info(_('With another country, 5 GHz goes back to 80 MHz: that country may not allow 160 MHz, and then 5 GHz WiFi would not start. You can choose 160 MHz again afterwards.')),
			{ show: (v) => !!v.country && (wide(v.country).length > 0 || (v.width == '160' && v.country != saved())) });

		return sel;
	},

	/* stage it: the one value, and the radios' copies */
	put(cc) {
		if (!cc)
			return;

		if (!uci.get(HOME[0], HOME[1]))
			uci.add(HOME[0], HOME[1], HOME[1]);

		set.put(...HOME, cc);

		/* before the new country is theirs */
		wide(cc).forEach((d) => {
			set.put('wireless', d['.name'], 'htmode', d.htmode.replace(/160$/, '80'));
			if (radarChannel(d.channel)) set.put('wireless', d['.name'], 'channel', 'auto');
		});
		radios().forEach((d) => set.put('wireless', d['.name'], 'country', cc));
	}
});
