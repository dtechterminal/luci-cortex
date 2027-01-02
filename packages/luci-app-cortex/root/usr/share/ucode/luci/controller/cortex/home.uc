// The router's first page is the Cortex dashboard (admin/dashboard is the first
// of the menu). LuCI's own overview was the first page before Cortex: browsers
// complete the router's address to it, and the sign-in returns to what was
// asked for. So it opens from a link of this web interface only, and leads to
// the dashboard from anywhere else. On the server, for every theme; the menu
// entry is zz-cortex-home.json, read after LuCI's own.
'use strict';

const OVERVIEW = 'admin/status/overview', DASHBOARD = 'admin/dashboard';

// did a link lead here? After the sign-in, and on a reload, the overview itself
// is the page before: then it counts whether this session came by a link once
function linked() {
	const base = http.getenv('SCRIPT_NAME') ?? '';
	const from = match(http.getenv('HTTP_REFERER') ?? '', /^https?:\/\/[^\/]+([^?#]*)/)?.[1] ?? '';
	const session = { ubus_rpc_session: ctx.authsession };

	if (from != base && index(from, base + '/') != 0)
		return false;

	if (rtrim(from, '/') == `${base}/${OVERVIEW}`)
		return !!ubus.call('session', 'get', { ...session, keys: [ 'cortex_overview' ] })?.values?.cortex_overview;

	ubus.call('session', 'set', { ...session, values: { cortex_overview: true } });

	return true;
}

return {
	overview: function() {
		// not there, or not for this user: LuCI's page is the first one
		const dashboard = dispatcher.menu_json(ctx.authacl ?? {})?.children?.admin?.children?.dashboard;

		if (dashboard?.satisfied && !linked())
			return http.redirect(dispatcher.build_url(DASHBOARD));

		include('admin_status/index');
	}
};
