'use strict';
'require baseclass';
'require cortex.voice as voice';
'require cortex.country as country';

/*
 * The phone's tone region: the list, and the one field for it. While nobody
 * picked one it follows the router's country (cortex/country.js; on the
 * router: g2425g-voice voice.uc tone_region()). Apart from voice.js, which
 * pages without this field load too. Licensed to the public under the Apache
 * License 2.0.
 */

/* catalog.regions[].alias: a zone that is another zone's older variant, for a
 * router that does not send it */
const REGION_ALIAS = { 'us-old': 'us' };

/* a tone region's country, in the browser's language */
function regionText(r) {
	const n = country.name(r.iso);

	/* the fallback map only when the router sends no alias field (null: not an alias) */
	return ('alias' in r ? r.alias : REGION_ALIAS[r.id]) ? _('%s (old)').format(n) : n;
}

/* [ [ id, "Country (id)" ] ] by country name */
function regionList(st) {
	return voice.catalog(st).regions.map((r) => [ r.id, regionText(r) ]).sort((x, y) => x[1].localeCompare(y[1])).map(([ k, n ]) => [ k, `${n} (${k})` ]);
}

/* the tone region of a country code, when there is one; regions: [ { id, iso,
 * alias } ] (an alias, an older variant of another region, is never the pick:
 * on a router that does not mark them yet the region itself comes first) */
function regionOf(cc, regions) {
	const c = String(cc || '').toUpperCase();

	return (regions || []).find((r) => r.iso == c && !r.alias)?.id || null;
}

/* the tone region somebody set, '' while it follows the router's country. An
 * older router cannot say and does not follow: the region in force */
const regionSet = (st) => st?.voice?.region_set ?? (st?.voice?.region || '');

/* What the tone region starts with: { val, own, hint, g, cc }. val: the one
 * that is set, else '' (it follows the router's country), or that country's on
 * a router that does not follow, or hint, the suggestion g's while the router
 * has no country. cc: a country chosen on this page that is not saved yet */
function start(st, cc) {
	const cat = voice.catalog(st);

	cc = cc || country.saved();
	const g = cc ? null : country.guess();
	const own = regionOf(cc, cat.regions) || cat.tone_default;
	const hint = g ? regionOf(g.cc, cat.regions) : null;

	return { cc, g, own, hint, val: regionSet(st) || hint || (st?.voice?.region_set != null ? '' : own) };
}

/* the tone region on form f, key "region"; val: a choice of this page that is
 * not saved yet, cc: as above */
function field(f, st, label, o) {
	const follows = st?.voice?.region_set != null;
	const list = regionList(st);
	const { cc, g, own, hint, val: first } = start(st, o?.cc);
	const text = (id) => list.find(([ k ]) => k == id)?.[1] || id;
	const val = o?.val ?? first;

	if (val && !list.some(([ k ]) => k == val))
		list.unshift([ val, val ]);

	return f.select('region', label, val, (follows ? [ [ '', (cc ? _('Same as the router\'s country (%s)') : _('Default (%s)')).format(text(own)) ] ] : []).concat(list), {
		unsaved: !!hint && val == hint && val != regionSet(st),
		help: [ hint && val != regionSet(st) && val == hint ? country.guessText(g) : null, o?.help ].filter(Boolean).join(' ') });
}

return baseclass.extend({
	regionList: regionList,
	regionOf: regionOf,
	regionSet: regionSet,
	start: start,
	field: field
});
