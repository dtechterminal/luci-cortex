#!/usr/bin/env python3
"""Capture both existing Orca tabs; all output stays outside the checkout.

Run with --help. Router mutations are blocked by the loopback relay. Never press Save/Apply.
"""
import argparse
from contextlib import ExitStack
import hashlib
import json
import os
from pathlib import Path
import re
import time
import urllib.parse

from orca_browser import Page, command
from support import ROOT, SCRATCH, router_session, readonly_proxy, router_batch

PAGES = {
    'dashboard': ('admin/dashboard', 'dashboard'),
    'clients': ('admin/clients', 'clients/main'),
    'devices': ('admin/devices', 'devices'),
    'ports': ('admin/ports', 'ports'),
    'topology': ('admin/topology', 'topology'),
    'insights': ('admin/insights', 'insights/activity'),
    'logs': ('admin/status/logs/events', 'syslog/main'),
    'overview': ('admin/settings/overview', 'settings/settings_overview'),
    'internet': ('admin/settings/internet', 'settings/internet'),
    'networks': ('admin/settings/networks', 'settings/networks'),
    'wifi': ('admin/settings/wifi', 'settings/wifi'),
    'zones': ('admin/settings/policy/zones', 'settings/zones'),
    'security': ('admin/settings/security', 'settings/policy-table'),
    'phone': ('admin/settings/phone', None),
    'system': ('admin/settings/system', 'settings/management/general'),
    'setup': ('admin/setup', None),
    'chanai': ('admin/settings/wifi/chanai', 'airview/radios'),
    'channel-plan': ('admin/settings/wifi#plan', 'settings/wifi'),
    'hardware': ('admin/settings/hardware', None),
    'hardware-phone': ('admin/settings/hardware/phone', None),
    'login': ('', None),
}
MEASURE = Path(__file__).with_name('measure.js').read_text()

def click_text(pg, text, nth=0, role=None):
    if hasattr(pg, 'click_named'):
        return pg.click_named(text, nth=nth, role=role)
    snap = pg.snapshot()
    refs = [(k,v) for k,v in snap.get('refs',{}).items()
            if v.get('name') == text and (not role or v.get('role') == role)]
    if len(refs) <= nth:
        raise LookupError('Control absent: ' + text)
    pg.call('click', '--element', '@'+refs[nth][0])

def css_action(pg, selector, action='click', index=0):
    # Safe inspection actions only; no selector for save/apply/enable is used by the manifest.
    if hasattr(pg, 'selector_action'):
        return pg.selector_action(selector, action, index)
    if action=='click':
        target=pg.evaluate("(()=>{const e=[...document.querySelectorAll(%s)].filter(e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width&&r.height&&s.visibility!=='hidden'})[%d];return e?{tag:e.tagName,text:e.innerText||'',label:e.getAttribute('aria-label')||'',role:e.getAttribute('role')}:null})()" % (json.dumps(selector),index))
        if not target:raise LookupError('Selector absent: '+selector)
        snap=pg.snapshot(); refs=snap.get('refs',{})
        normalize=lambda text:re.sub(r'\s+','',text or '')
        role=target.get('role') or {'TR':'row','TH':'columnheader','BUTTON':'button'}.get(target['tag'])
        matches=[k for k,v in refs.items() if (not role or v.get('role')==role) and
                 normalize(v.get('name')) in {normalize(target['text']),normalize(target['label'])} and v.get('name')]
        if len(matches) == 1:
            pg.call('click','--element','@'+matches[0]);return
    expr = "(()=>{const es=[...document.querySelectorAll(%s)].filter(e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width&&r.height&&s.visibility!=='hidden'});const e=es[%d];if(!e)return false;" % (json.dumps(selector),index)
    if action == 'click': expr += "if(e.click)e.click();else e.dispatchEvent(new MouseEvent('click',{bubbles:true}));return true})()"
    elif action == 'focus': expr += 'e.focus();return true})()'
    elif action == 'scroll': expr += 'e.scrollTop=e.scrollHeight;return true})()'
    else:
        expr += "e.scrollIntoView({block:'nearest',inline:'nearest'});const r=e.getBoundingClientRect(),l=Math.max(r.left,0),t=Math.max(r.top,0),rr=Math.min(innerWidth,r.right),b=Math.min(innerHeight,r.bottom);return rr>l&&b>t?{x:(l+rr)/2,y:(t+b)/2}:null})()"
        box=pg.evaluate(expr)
        if not box: raise LookupError('Selector absent: '+selector)
        pg.call('mouse','move','--x',box['x'],'--y',box['y'])
        return
    if not pg.evaluate(expr): raise LookupError('Selector absent: '+selector)

def route_base(url):
    u=urllib.parse.urlsplit(url)
    if '/network/' in u.path:
        path=u.path.split('/network/')[0]+'/network/'+u.path.split('/network/')[1].split('/')[0]+'/'
    elif '/manage/' in u.path:
        path='/manage/'+u.path.split('/manage/')[1].split('/')[0]+'/'
    else: raise RuntimeError('UniFi tab is not on a Network application route')
    return u.scheme+'://'+u.netloc+path

def stable(pg, side):
    for _ in range(35):
        state=pg.evaluate("({text:document.body.innerText,ready:document.readyState})")
        text=state.get('text','') if state else ''
        if any(error in text for error in ('SessionError','Session expired','No related RPC reply')):
            raise RuntimeError('Capture transport/session error; not valid page evidence')
        if len(text)>80 and 'Loading view…' not in text and 'Loading view...' not in text and 'Page Not Found' not in text:
            time.sleep(.7)
            return
        time.sleep(.3)
    raise RuntimeError('Page did not become ready')

def capture(pg, out, page, state, side, size, mode, manifest, full=False, status='captured', note=''):
    name=f'{page}--{state}--{size}--{mode}'
    path=out/side/(name+'.png');path.parent.mkdir(parents=True,exist_ok=True)
    data=pg.evaluate('('+MEASURE+')()')
    if not isinstance(data,dict): raise RuntimeError('Measurement returned no object')
    if len(data.get('bodyText','').strip())<30:
        status='failed';note='Blank/transient document; this image is not valid state evidence'
    if any(error in data.get('bodyText','') for error in ('SessionError','Session expired','No related RPC reply')):
        status='failed';note='Capture transport/session error; not valid page/state evidence'
    if state=='chart-hover' and status=='captured':
        tip=pg.evaluate("(()=>{const es=[...document.querySelectorAll('[role=tooltip],.u-cx-tip')];return es.some(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&(e.innerText||'').trim().length>0})})()")
        if not tip:status='unavailable';note='Chart was hovered but no visible chart tooltip appeared; not tooltip-state evidence. '+note
    pg.screenshot(path,full)
    (out/side/(name+'.json')).write_text(json.dumps(data,indent=1))
    snap=pg.snapshot()
    (out/side/(name+'.ax.json')).write_text(json.dumps(snap,indent=1))
    from PIL import Image
    with Image.open(path) as im: pixels=list(im.size)
    item=dict(page=page,state=state,side=side,size=size,mode=mode,status=status,note=note,
              screenshot=str(path),measurement=str(out/side/(name+'.json')),pixels=pixels,
              viewport=data.get('viewport'),full=full,engine=getattr(pg,'engine','Orca Browser'))
    manifest[name+'--'+side]=item
    (out/'manifest.json').write_text(json.dumps(manifest,indent=1))
    print(side,page,state,size,mode,status,flush=True)

def deep_states(pg, side, page, size, shot, reset):
    """Finite interaction inventory. Absence is recorded, never silently counted as a capture."""
    is_c=side=='cortex'

    def visible(selector):
        return "[...document.querySelectorAll(%s)].some(e => e.getClientRects().length && getComputedStyle(e).visibility === 'visible')" % json.dumps(selector)

    def attempt(state, fn, full=False, require=None):
        try:
            fn()
            time.sleep(.35)
            if is_c and require:
                for _ in range(10):
                    if pg.evaluate(require):
                        break
                    time.sleep(.1)
                else:
                    raise LookupError(f'No evidence that the {state} state opened')
            shot(state,full=full)
        except Exception as e:
            shot(state,status='unavailable',note=str(e).split('\n')[0][:180],full=full)

    def open_filters():
        # G11: phones keep the filter column inline (10.6 web), like desktop
        if pg.evaluate("document.body.classList.contains('u-fold')"):
            css_action(pg, '.u-fold-btn')

    side_open = "document.body.classList.contains('u-side-open')"
    panel_open = visible('.u-pnl[aria-hidden=false]')
    # editors open in the right-hand drawer (G10), as 10.6 does
    editor = visible('.u-pnl .u-editor, .u-set .u-editor')
    editor_advanced = visible('.u-editor .u-fold[aria-expanded=true]')
    rows='.u-tbl tbody tr' if is_c else 'tbody tr'
    settings=page in ('overview','internet','networks','wifi','zones','security','phone','system')
    if page == 'setup' and is_c and hasattr(pg, 'page'):
        from setup_states import cortex_setup
        cortex_setup(pg.page, shot)
        return
    if page == 'chanai' and is_c:
        band = '.u-cap button[aria-label="2.4 GHz"]'
        attempt('band-hover', lambda: css_action(pg, band, 'hover'), require=visible(band+':hover'))
        attempt('band-focus', lambda: css_action(pg, band, 'focus'), require=visible(band+':focus'))
        for state, label in [('band-2g', '2.4 GHz'), ('band-5g', '5 GHz'), ('history-7d', '7 Days')]:
            selector = f'.u-cap button[aria-label="{label}"]'
            attempt(state, lambda selector=selector: css_action(pg, selector),
                    require=visible(selector+'[aria-pressed=true]'))
        fold = '.u-form .u-fold'
        field = '.u-frow-fold ~ .u-frow input[type=text]'
        attempt('settings-advanced', lambda: css_action(pg, fold), require=visible(fold+'[aria-expanded=true]'))
        attempt('settings-focus', lambda: css_action(pg, field, 'focus'), require=visible(field+':focus'))
        return
    if page == 'channel-plan' and not is_c and hasattr(pg, 'page'):
        number = pg.page.get_by_text('1', exact=True).filter(visible=True).first
        grid = number.locator('xpath=ancestor::div[.//button][1]')
        cell = grid.locator('button:enabled').first
        attempt('channel-hover', lambda: cell.hover(timeout=2500))
        def focus_cell():
            cell.focus(timeout=2500)
            if not cell.evaluate('e => e === document.activeElement'):
                raise LookupError('Channel cell did not receive focus')
        attempt('channel-focus', focus_cell)
        return
    if page == 'chanai' and not is_c and hasattr(pg, 'page'):
        band = pg.page.get_by_text('2.4 GHz', exact=True).filter(visible=True).first
        attempt('band-hover', lambda: band.hover(timeout=2500))
        def focus_band():
            control = band.locator('..').locator('input[type=checkbox]')
            control.focus(timeout=2500)
            if not control.evaluate('e => e === document.activeElement'):
                raise LookupError('Band filter did not receive focus')
        attempt('band-focus', focus_band)
        def select_band(desired):
            for band_name in ('2.4 GHz', '5 GHz', '6 GHz'):
                label = pg.page.get_by_text(band_name, exact=True).filter(visible=True).first
                checkbox = label.locator('..').locator('input[type=checkbox]')
                if checkbox.is_checked() != (band_name == desired):
                    label.click(timeout=2500)
                if checkbox.is_checked() != (band_name == desired):
                    raise LookupError('Radio band filter did not change')
        for state, label in [('band-2g','2.4 GHz'), ('band-5g','5 GHz')]:
            attempt(state, lambda label=label: select_band(label))
        def empty_band():
            select_band('6 GHz')
            pg.page.get_by_text(re.compile("couldn.t find a match", re.I)).first.wait_for(timeout=2500)
        attempt('empty-band', empty_band)
        return
    if page == 'channel-plan' and is_c:
        attempt('channel-hover', lambda: css_action(pg, '#u-plan .u-cp-tog', 'hover'), require=visible('.u-cp-tog:hover'))
        attempt('channel-focus', lambda: css_action(pg, '#u-plan .u-cp-tog', 'focus'), require=visible('.u-cp-tog:focus'))
        return
    if page in ('hardware', 'hardware-phone') and is_c:
        attempt('account-new', lambda: click_text(pg, 'Add Account', role='button'), require=editor)
        attempt('account-full', lambda: None, require=editor, full=True)
        attempt('account-focus', lambda: css_action(pg, '.u-editor input[type=text]', 'focus'),
                require="document.activeElement.matches('.u-editor input[type=text]')")
        attempt('account-advanced', lambda: css_action(pg,'.u-editor .u-fold'), require=editor_advanced)
        return
    if page=='login':
        login_input='input[type=text],input:not([type])'
        attempt('focus',lambda:css_action(pg,login_input,'focus'),
                require=f'document.activeElement.matches({json.dumps(login_input)})')
        return
    if page in ('clients','devices','ports','insights','logs'):
        attempt('row-hover',lambda:css_action(pg,rows,'hover'),require=visible('.u-tbl tbody tr:hover'))
        def sort_header():
            if is_c:
                current = "[...document.querySelectorAll('.u-tbl th[aria-sort]')].map(th => [th.textContent.trim(), th.getAttribute('aria-sort')])"
                before = pg.evaluate(current)
                css_action(pg, '.u-tbl .u-tbl-sort')
                after = pg.evaluate(current)
                if not after or before == after:
                    raise LookupError('Sort did not change')
                return
            if not pg.evaluate("(()=>{const es=[...document.querySelectorAll('thead th')];const e=es.find(e=>e.innerText.trim()==='Name')||es.find(e=>e.innerText.trim());if(!e)return false;(e.querySelector('button')||e).click();return true})()"):
                raise LookupError('Sortable header absent')
        attempt('sort',sort_header,require=visible('.u-tbl th[aria-sort]'))
        if page in ('clients','devices','ports'):
            attempt('panel-overview',lambda:css_action(pg,rows+'.u-click' if is_c else rows),
                    require=visible('.u-pnl[aria-hidden=false] [role=tab][aria-label=Overview][aria-selected=true]'))
            for tab in ('Insights','Settings') if page!='ports' else ('Settings',):
                def tabclick(tab=tab):
                    if is_c: css_action(pg,f'.u-pnl [role=tab][aria-label="{tab}"]')
                    else:
                        css_action(pg,'section[class*=inner__] button[class*=tab__]',index=1 if tab=='Insights' else 2)
                attempt('panel-'+tab.lower(),tabclick,require=visible(f'.u-pnl [role=tab][aria-label="{tab}"][aria-selected=true]'))
            at_bottom = "[...document.querySelectorAll('.u-pnl[aria-hidden=false] .u-pnl-body')].some(e => e.scrollTop + e.clientHeight >= e.scrollHeight - 1)"
            attempt('panel-bottom',lambda:css_action(pg,'.u-pnl-body' if is_c else 'section[class*=inner__] [class*=scroll], section[class*=inner__]','scroll'),require=at_bottom)
            def close_panel():
                if is_c and not pg.evaluate(panel_open):
                    raise LookupError('Open panel absent before Escape')
                pg.key('Escape')
            attempt('panel-escape',close_panel,require=f'!({panel_open})')
            reset()
        if is_c and pg.evaluate("document.body.classList.contains('u-fold')"):
            css_action(pg,'.u-fold-btn')
        attempt('columns',lambda:click_text(pg,'Customize Columns',role='button'),require=visible('.modal .u-colpick'))
        pg.key('Escape')
        reset()
        def reveal_search():
            if not is_c:
                return
            open_filters()
        def focus_search():
            reveal_search()
            if is_c:
                selector = '.u-sidep input[type=search]'
                for _ in range(10):
                    if pg.evaluate(visible(selector)):
                        break
                    time.sleep(.1)
                css_action(pg, selector, 'focus')
            else:
                pg.key('/')
        attempt('search-focus',focus_search,require="document.activeElement.matches('.u-sidep input[type=search]')")
        def empty_search():
            reveal_search()
            pg.search('cortex_diff_no_results_zzzz')
        search_has_query = "document.querySelector('.u-sidep input[type=search]')?.value === 'cortex_diff_no_results_zzzz'"
        no_results = visible('.u-tbl-wrap [data-empty-kind=no-matches], .u-tbl-wrap .u-empty, .u-tbl-wrap .u-note:not([data-empty-kind])')
        attempt('empty-search',empty_search,require=no_results + ' && ' + search_has_query)
        reset()
        def collapse_filters():
            if is_c and pg.evaluate("document.body.classList.contains('u-fold')"):
                css_action(pg,'.u-fold-btn')
            css_action(pg,'.u-fold-btn' if is_c else 'button[class*=toggleDividerButton]')
        attempt('filters-collapsed',collapse_filters,
                require=f'!({side_open})' if size == 'phone' else "document.body.classList.contains('u-fold')")
        return
    if page=='dashboard':
        attempt('chart-hover',lambda:css_action(pg,'.u-chart-wrap' if is_c else 'svg[class^=chart__], [class*=recharts-wrapper], [class*=ChartContainer], canvas','hover'))
        attempt('chart-focus',lambda:css_action(pg,'.u-chart-wrap[tabindex],.u-chart[tabindex]' if is_c else '[class*=recharts-wrapper], [role=application]','focus'),
                require="document.activeElement.matches('.u-chart-wrap[tabindex]')")
        for text in ('1h','1D','1W','1M'):
            range_selected=f'.u-chart-bar button[aria-label="{text}"][aria-pressed=true]'
            attempt('range-'+text.lower(),lambda text=text:click_text(pg,text,role='button'),require=visible(range_selected))
        attempt('wifi',lambda:click_text(pg,'WiFi',role='button'))
        attempt('widgets',lambda:click_text(pg,'Dashboard Widgets',role='button'))
        pg.key('Escape');reset()
        attempt('latency-editor',lambda:click_text(pg,'Edit latency targets',role='button'),require=visible('#modal_overlay .u-lat-modal'))
        pg.key('Escape')
        return
    if page=='topology':
        attempt('node-hover',lambda:css_action(pg,'.u-tnode' if is_c else 'svg image,[class*=node]','hover'))
        attempt('branch-fold',lambda:css_action(pg,'.u-junc' if is_c else '[class*=collapse],svg circle'))
        attempt('zoom',lambda:css_action(pg,'.u-zoom button:nth-child(2)' if is_c else '[aria-label="Zoom In"],[aria-label="Zoom in"]'))
        attempt('infrastructure',lambda:click_text(pg,'Infrastructure',role='button'))
        return
    if settings:
        if size=='phone':
            attempt('navigation',lambda:css_action(pg,'.u-setbar') if is_c else click_text(pg,'Settings',role='button'),require=side_open)
            reset()
        if page=='overview':
            attempt('collapsed',lambda:css_action(pg,'.u-sbox-fold' if is_c else '[aria-label="Collapse"]'))
        elif page in ('wifi','networks','internet'):
            data_rows = '.u-set > .u-sbox:first-child .u-stbl tbody tr'
            attempt('row-hover',lambda:css_action(pg,data_rows if is_c else 'tbody tr','hover'),require=visible(data_rows+':hover'))
            attempt('edit',lambda:css_action(pg,data_rows+'.u-click' if is_c else 'tbody tr'),require=editor)
            attempt('edit-full',lambda:None,full=True,require=editor)
            reset()
            add = {'internet': 'Add Internet Connection', 'wifi': 'Add WiFi Network'}
            def open_new():
                if is_c and page in add:
                    try:
                        click_text(pg,add[page],role='button')
                        return
                    except LookupError:
                        pass
                click_text(pg,'Create New',role='button')
            attempt('new',open_new,require=editor)
            attempt('new-advanced',lambda:click_text(pg,'Advanced',role='button') if is_c else click_text(pg,'Manual'),require=editor_advanced)
            attempt('new-full',lambda:None,full=True,require=editor_advanced)
            attempt('input-focus',lambda:css_action(pg,'.u-editor input[type=text]' if is_c else 'input[type=text]','focus'),
                    require="document.activeElement.matches('.u-editor input[type=text]')")
            # No submit, even for invalid input: reference may write immediately.
            reset()
            if page=='wifi' and is_c:
                radio_buttons = '#u-plan .u-cp-h button'
                widths = visible('.u-editor [role=radiogroup][aria-label="Channel Width"]')
                attempt('radio-editor', lambda: css_action(pg, radio_buttons), require=widths)
                reset()
                attempt('radio-5g', lambda: click_text(pg, '5 GHz', role='button'), require=widths)
        elif page=='zones':
            # the policy table lives under the zone matrix (admin/settings/policy/policies is an alias of Zones)
            attempt('matrix-pair',lambda:css_action(pg,'.u-zc.allow') if is_c else click_text(pg,'Allow All'))
            reset()
            attempt('zone-new',lambda:click_text(pg,'Create Zone',role='button'),require=editor)
            attempt('zone-new-full',lambda:None,full=True,require=editor)
            reset()
            attempt('zone-edit',lambda:css_action(pg,'.u-stbl tbody tr.u-click' if is_c else 'tbody tr'),require=editor)
            reset()
            attempt('policy-new',lambda:click_text(pg,'Create Policy',role='button'),require=editor)
            attempt('policy-new-full',lambda:None,full=True,require=editor)
            reset()
            attempt('reorder',lambda:click_text(pg,'Reorder',role='button'))
        elif page=='security':
            attempt('forward-new',lambda:click_text(pg,'Create New' if is_c else 'Create New Policy',role='button'),require=editor)
            attempt('forward-advanced',lambda:click_text(pg,'Advanced',role='button'),require=editor_advanced)
            reset()
            if is_c:
                def rule_new():
                    if pg.evaluate(visible('a[href$="/admin/settings/policy/zones"]')):
                        click_text(pg,'Zones and policies',role='link')
                        stable(pg,side)
                        click_text(pg,'Create Policy',role='button')
                    else:
                        click_text(pg,'Create New',nth=1,role='button')
                attempt('rule-new',rule_new,require=editor)
                attempt('rule-advanced',lambda:click_text(pg,'Advanced',role='button'),require=editor_advanced)
        elif page=='system':
            if is_c:
                password_tab = '.u-stabs button[aria-label^=Password]'
                if not pg.evaluate(visible(password_tab)):
                    click_text(pg,'Advanced',role='button')
                attempt('password',lambda:css_action(pg,'.u-stabs button[aria-label^=Password]'),require=visible('.u-stab input[type=password]'))
                attempt('maintenance',lambda:click_text(pg,'Maintenance',role='button'),require=visible('.u-stab .u-sact .u-danger'))
                modal_title = "document.querySelector('#modal_overlay .modal > h4')?.textContent.trim() === 'Reboot the router?'"
                attempt('reboot-confirm',lambda:css_action(pg,'.u-stab .u-sact button.u-danger'),
                        require=visible('#modal_overlay .modal') + ' && ' + modal_title)
                if pg.evaluate(visible('#modal_overlay .modal')):
                    click_text(pg,'Cancel',role='button')
                attempt('firmware',lambda:css_action(pg,'.u-stabs button[aria-label^=Firmware]'),require=visible('.u-slot'))
                def backups():
                    if pg.evaluate(visible('.u-stabs button[aria-label="Backups"]')):
                        click_text(pg,'Backups',role='button')
                    else:
                        click_text(pg,'Maintenance',role='button')
                    click_text(pg,'Backup / Restore',role='link')
                    stable(pg,side)
                attempt('backups',backups,require="location.pathname.endsWith('/admin/system/flash')")
            else:
                attempt('backups',lambda:click_text(pg,'Backups',role='button'))
        elif page=='phone' and is_c:
            attempt('account-new',lambda:click_text(pg,'Add Account',role='button'),require=editor)
            attempt('account-full',lambda:None,full=True,require=editor)

def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--out',type=Path,default=SCRATCH/'codex-diff')
    ap.add_argument('--pages',default=','.join(PAGES))
    ap.add_argument('--modes',default='light,dark');ap.add_argument('--sizes',default='desktop,phone')
    ap.add_argument('--sides',default='cortex,unifi')
    ap.add_argument('--deep',action='store_true')
    ap.add_argument('--skip-existing',action='store_true')
    ap.add_argument('--cortex-page');ap.add_argument('--unifi-page')
    a=ap.parse_args();out=a.out.resolve()
    if out.is_relative_to(ROOT):ap.error('Capture output must be outside the public checkout')
    out.mkdir(parents=True,exist_ok=True);manifest=json.loads((out/'manifest.json').read_text()) if (out/'manifest.json').exists() else {}
    tabs=command('tab','list')['tabs']
    ctab=next((t for t in tabs if t['browserPageId']==a.cortex_page),None) if a.cortex_page else next((t for t in tabs if '192.168.1.254' in t['url'] or '/cgi-bin/luci/' in t['url']),None)
    utab=next((t for t in tabs if t['browserPageId']==a.unifi_page),None) if a.unifi_page else next((t for t in tabs if 'unifi.ui.com' in t['url'] or '/manage/default/' in t['url']),None)
    if ('cortex' in a.sides and not ctab) or not utab:ap.error('Open the Nokia and authenticated UniFi Network tabs in Orca first')
    ub=route_base(utab['url']);pages=a.pages.split(',')
    for size in a.sizes.split(','):
        for mode in a.modes.split(','):
            for side in a.sides.split(','):
                pg=Page(ctab['browserPageId'] if side=='cortex' else utab['browserPageId'])
                with ExitStack() as stack:
                    if side=='cortex':
                        stack.enter_context(router_batch())
                        sid=stack.enter_context(router_session())
                        base,audit=stack.enter_context(readonly_proxy('cortex',sid))
                    else:base=ub;audit={}
                    try:
                        for page in pages:
                            if a.skip_existing and not a.deep and manifest.get(f'{page}--base--{size}--{mode}--{side}',{}).get('status')=='captured':
                                continue
                            route=PAGES[page][0 if side=='cortex' else 1]
                            if route is None:
                                # No fictitious matching UniFi Phone page or signed-in login screenshot.
                                key=f'{page}--base--{size}--{mode}--{side}'
                                needs_fresh = page == 'setup' and side == 'unifi'
                                manifest[key]=dict(page=page,state='base',size=size,mode=mode,side=side,
                                                   status='unavailable' if needs_fresh else 'no-equivalent',
                                                   note='Use Chromium with --fresh-unifi-url' if needs_fresh else 'No same-application reference route')
                                continue
                            url=base+('/cgi-bin/luci/' if side=='cortex' else '')+route
                            def reset():
                                pg.go(url,size,mode);stable(pg,side)
                            try:
                                reset()
                                if side=='cortex' and page!='login':
                                    pg.evaluate("localStorage.setItem('cortex.mode','auto');localStorage.removeItem('cortex.fold'); document.body.classList.remove('u-fold'); if(window.cortexSetMode) cortexSetMode('auto')")
                                shot=lambda state,**kw:capture(pg,out,page,state,side,size,mode,manifest,**kw)
                                shot('base')
                                if a.deep:deep_states(pg,side,page,size,shot,reset)
                            except Exception as e:
                                state='crawl-error' if manifest.get(f'{page}--base--{size}--{mode}--{side}',{}).get('screenshot') else 'base'
                                key=f'{page}--{state}--{size}--{mode}--{side}'
                                manifest[key]=dict(page=page,state=state,size=size,mode=mode,side=side,status='failed',note=str(e).split('\n')[0][:200])
                                (out/'manifest.json').write_text(json.dumps(manifest,indent=1))
                                print(side,page,'FAILED',type(e).__name__,flush=True)
                    finally:
                        (out/f'audit-{side}-{size}-{mode}.json').write_text(json.dumps(audit,indent=1))
    (out/'manifest.json').write_text(json.dumps(manifest,indent=1))
    from verify import verify
    return verify(out)

if __name__=='__main__':raise SystemExit(main())
