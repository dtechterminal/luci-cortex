#!/usr/bin/env python3
"""Accurate DPR raster supplement: router plus the provided local UniFi 10.6 simulator.

Orca desktop sign-in cookies are deliberately inaccessible; this script never attempts to
transfer that account. The live console comparison remains in Orca's own exported evidence.
"""
import argparse
from contextlib import ExitStack
import json
import math
from pathlib import Path
import re
import urllib.parse

from playwright.sync_api import TimeoutError as PlaywrightTimeout, sync_playwright
from capture import PAGES, capture, deep_states, stable
from support import ROOT, SCRATCH, router_batch, router_session, readonly_proxy, UNIFI

class Page:
    engine='Chromium raster / local 10.6 reference'
    def __init__(self, page, side):self.page=page;self.side=side
    def evaluate(self,expr):return self.page.evaluate(expr)
    def go(self,url,size,mode):
        self.page.goto(url,wait_until='domcontentloaded',timeout=60000)
        self.page.wait_for_timeout(1200)
    def key(self,key):self.page.keyboard.press(key)
    def snapshot(self):
        es=self.page.locator('a,button,input,select,textarea,li[tabindex],tr,th,[role=tab],[role=button],[role=radio]')
        items = es.evaluate_all("""elements => elements.flatMap((e, i) => {
            const box = e.getBoundingClientRect();
            if (!box.width || !box.height || getComputedStyle(e).visibility !== 'visible') return [];
            return [{i, tag:e.tagName, role:e.getAttribute('role'),
                name:e.getAttribute('aria-label')||e.innerText||e.getAttribute('placeholder')||'', type:e.type}];
        })""")
        refs={}
        for d in items:
            role=d['role'] or {'A':'link','BUTTON':'button','TR':'row','TH':'columnheader','LI':'listitem','SELECT':'combobox','TEXTAREA':'textbox'}.get(d['tag'])
            if d['tag']=='INPUT':role={'checkbox':'checkbox','radio':'radio','search':'searchbox'}.get(d.get('type'),'textbox')
            refs['e'+str(d['i'])]={'role':role,'name':re.sub(r'\s+',' ',d['name']).strip()}
        return {'refs':refs,'snapshot':'\n'.join('- '+str(v['role'])+' '+json.dumps(v['name'])+' [ref='+k+']' for k,v in refs.items())}

    @staticmethod
    def _click(control):
        if not control.is_enabled(timeout=1500):
            raise LookupError('Control disabled in this state')
        try:
            control.click(timeout=1500)
        except PlaywrightTimeout:
            # Wide tables and the mobile scrim can have a covered center.
            control.dispatch_event('click', timeout=1500)

    def click_named(self, text, nth, role):
        candidates = self.page.get_by_role(role, name=text, exact=True) if role else self.page.get_by_text(text, exact=True)
        control = candidates.filter(visible=True).nth(nth)
        if not control.count() and role and self.side == 'unifi':
            # Some simulator controls expose a name without a matching semantic role.
            control = self.page.get_by_text(text, exact=True).filter(visible=True).nth(nth)
        if not control.count():
            raise LookupError(f'Control absent: {text}')
        self._click(control)

    def selector_action(self, selector, action, index):
        control = self.page.locator(selector).filter(visible=True).nth(index)
        if not control.count():
            raise LookupError(f'Selector absent: {selector}')
        if action == 'click':
            self._click(control)
        elif action == 'focus':
            control.focus(timeout=1500)
        elif action == 'hover':
            control.hover(timeout=1500)
        elif action == 'scroll':
            control.evaluate('e => { e.scrollTop = e.scrollHeight; }', timeout=1500)
        else:
            raise ValueError(f'Unsupported selector action: {action}')

    def search(self,value):
        selector = '.u-sidep input[type=search]' if self.side == 'cortex' else 'input[type=search],input[placeholder*=Search]'
        control = self.page.locator(selector).filter(visible=True).first
        if not control.count():
            raise LookupError('Search absent')
        control.fill(value, timeout=1500)
    def screenshot(self,path,full=False):self.page.screenshot(path=str(path),full_page=full)

def fix_theme_response(route, mode):
    response=route.fetch()
    if 'application/json' not in response.headers.get('content-type',''):
        route.fulfill(response=response);return
    try:data=response.json()
    except ValueError:route.fulfill(response=response);return
    def visit(node):
        if isinstance(node,dict):
            for key,value in node.items():
                if 'theme' in key.lower() and isinstance(value,str) and value.lower() in ('dark','light','system','auto'):
                    node[key]=mode
                else:visit(value)
        elif isinstance(node,list):
            for value in node:visit(value)
    visit(data)
    route.fulfill(response=response,json=data)

def install_zone_fixture(ctx):
    """Same documented browser-only feature fixture used by the supplied 10.6 research.

    The simulated legacy gateway does not advertise ZBF. This exposes the actual vendor
    editor without changing its database; only six empty built-in zone objects are supplied.
    """
    def features(route):
        response=route.fetch();data=response.json()
        entry=next((x for x in data if x.get('name')=='ZONE_BASED_FIREWALL'),None)
        if entry:entry['feature_exists']=True
        else:data.append({'name':'ZONE_BASED_FIREWALL','feature_exists':True})
        route.fulfill(response=response,json=data)
    zones=[{'_id':f'{i+1:024x}','name':name,'zone_key':name.lower(),'default_zone':True,
            'network_ids':[],'attr_no_edit':name=='Gateway'}
           for i,name in enumerate(('Internal','External','Gateway','VPN','Hotspot','DMZ'))]
    ctx.route('**/described-features*',features)
    ctx.route('**/v2/api/site/default/firewall/zone',lambda route:route.fulfill(status=200,json=zones) if route.request.method=='GET' else route.abort())

def install_chart_fixture(ctx):
    """Deterministic browser-only telemetry exposes the real empty simulator's tooltip.

    No controller/router records are written. Fixture captures must be identified as such.
    """
    def aggregate(route):
        response=route.fetch();data=response.json();meta=data['dashboard_meta']
        start,end=meta['start_timestamp'],meta['end_timestamp']
        history=[]
        for i in range(288):
            rx=40e6+25e6*math.sin(i/17)+9e6*math.sin(i/3.1)
            tx=6e6+3e6*math.sin(i/11+1)
            history.append(dict(timestamp=start+i*(end-start)//288,avg_latency_ms=18+6*math.sin(i/9),
                max_latency_ms=40,min_latency_ms=9,avg_packet_loss_pct=1.5 if i%40==0 else 0,
                avg_rx_rate_bps=rx,max_rx_rate_bps=rx*1.3,avg_tx_rate_bps=tx,max_tx_rate_bps=tx*1.3,client_count=12))
        data['wan_activity']=dict(total_activity=dict(history=history,summary={}),network_groups=[],activity_by_network_group={})
        if 'wan_activity' not in meta['widgets']:meta['widgets'].append('wan_activity')
        route.fulfill(response=response,json=data)
    ctx.route('**/aggregated-dashboard*',aggregate)

def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--out',type=Path,default=SCRATCH/'codex-diff/chromium')
    ap.add_argument('--pages',default=','.join(PAGES))
    ap.add_argument('--sizes',default='desktop,phone');ap.add_argument('--modes',default='light,dark')
    ap.add_argument('--sides',default='cortex,unifi');ap.add_argument('--deep',action='store_true')
    ap.add_argument('--skip-existing',action='store_true')
    ap.add_argument('--states',help='Only export these comma-separated states; still replay their prerequisites')
    ap.add_argument('--chart-fixture',action='store_true',help='Browser-only synthetic reference telemetry, explicitly labelled in manifest')
    ap.add_argument('--unifi-url',default=UNIFI)
    ap.add_argument('--unifi-storage',type=Path,default=SCRATCH/'uiscripts/state.json')
    a=ap.parse_args();out=a.out.resolve()
    if out.is_relative_to(ROOT):ap.error('Output must stay outside the checkout')
    out.mkdir(parents=True,exist_ok=True)
    manifest=json.loads((out/'manifest.json').read_text()) if (out/'manifest.json').exists() else {}
    ref_state=json.loads(a.unifi_storage.read_text()) if a.unifi_storage.exists() else {'cookies':[]}
    ub=a.unifi_url.rstrip('/')+'/manage/default/'
    with sync_playwright() as p:
        browser=p.chromium.launch()
        try:
            for size in a.sizes.split(','):
                for mode in a.modes.split(','):
                    for side in a.sides.split(','):
                        with ExitStack() as stack:
                            if side=='cortex':
                                stack.enter_context(router_batch());sid=stack.enter_context(router_session())
                                base,audit=stack.enter_context(readonly_proxy('cortex',sid))
                            else:base=ub;audit={}
                            ctx=browser.new_context(viewport={'width':412 if size=='phone' else 1440,'height':915 if size=='phone' else 900},
                                color_scheme=mode,device_scale_factor=2 if size=='phone' else 1,is_mobile=size=='phone',has_touch=size=='phone',ignore_https_errors=True)
                            if side=='unifi':
                                # Only the supplied local simulator's existing test session is used.
                                cleaned=[]
                                for c in ref_state['cookies']:
                                    cc={k:v for k,v in c.items() if k in ('name','value','domain','path','expires','httpOnly','secure','sameSite')}
                                    if cc.get('sameSite') not in ('Strict','Lax','None'):cc.pop('sameSite',None)
                                    cc['domain']=urllib.parse.urlsplit(a.unifi_url).hostname
                                    cleaned.append(cc)
                                ctx.add_cookies(cleaned)
                                ctx.set_extra_http_headers({'DEMO_PASSTHROUGH_SECRET':'true'})
                                ctx.add_cookies([{'name':'DEMO_PASSTHROUGH_SECRET','value':'true','url':a.unifi_url}])
                                install_zone_fixture(ctx)
                                if a.chart_fixture:install_chart_fixture(ctx)
                                ctx.route(re.compile(r'.*/(?:api|v2/api)/.*(?:self|setting|preference).*'),lambda r,mode=mode:fix_theme_response(r,mode) if r.request.method=='GET' else r.continue_())
                            else:ctx.add_init_script("localStorage.setItem('cortex.mode','auto')")
                            pg=Page(ctx.new_page(),side)
                            try:
                                for page in a.pages.split(','):
                                    route=PAGES[page][0 if side=='cortex' else 1]
                                    if side=='unifi' and page=='system':route='settings/system/general'
                                    if side=='unifi' and page=='security':route='settings/traffic-and-firewall-rules'
                                    if page=='login' and side=='unifi':route='/login'
                                    if route is None:
                                        manifest[f'{page}--base--{size}--{mode}--{side}']=dict(page=page,state='base',side=side,size=size,mode=mode,status='no-equivalent',note='No corresponding Network application page')
                                        continue
                                    url=base+('/cgi-bin/luci/' if side=='cortex' else '')+route
                                    if page=='login':
                                        if side=='cortex':
                                            anonymous,_=stack.enter_context(readonly_proxy('cortex'))
                                            url=anonymous+'/cgi-bin/luci/'
                                        else:
                                            ctx.clear_cookies();ctx.set_extra_http_headers({})
                                            url=a.unifi_url.rstrip('/')+'/manage/account/login'
                                    if a.skip_existing and not a.deep and manifest.get(f'{page}--base--{size}--{mode}--{side}',{}).get('status')=='captured':continue
                                    def reset():
                                        pg.go(url,size,mode)
                                        if side=='unifi' and a.chart_fixture:pg.page.wait_for_timeout(8000)
                                        if page=='login':pg.page.locator('input[type=password]').first.wait_for(state='visible',timeout=15000)
                                        else:stable(pg,side)
                                    try:
                                        reset()
                                        if side=='unifi':
                                            for label in ('Remind Me Later','Got It'):
                                                button=pg.page.get_by_text(label,exact=True)
                                                if button.count() and button.first.is_visible():button.first.click()
                                        def shot(state,**kw):
                                            if a.states and state not in a.states.split(','):return
                                            if a.skip_existing and manifest.get(f'{page}--{state}--{size}--{mode}--{side}',{}).get('status')=='captured':return
                                            if side=='unifi' and a.chart_fixture:kw['note']='Browser-only synthetic WAN telemetry; real vendor chart/tooltip; no controller writes. '+kw.get('note','')
                                            capture(pg,out,page,state,side,size,mode,manifest,**kw)
                                        if not a.states or 'base' in a.states.split(','):shot('base')
                                        if a.deep:deep_states(pg,side,page,size,shot,reset)
                                    except Exception as e:
                                        key=f'{page}--crawl-error--{size}--{mode}--{side}'
                                        manifest[key]=dict(page=page,state='crawl-error',side=side,size=size,mode=mode,status='failed',note=type(e).__name__+': '+str(e).split('\n')[0][:160])
                                        print(side,page,'FAILED',type(e).__name__,flush=True)
                                        (out/'manifest.json').write_text(json.dumps(manifest,indent=1))
                            finally:
                                ctx.close();(out/f'audit-{side}-{size}-{mode}.json').write_text(json.dumps(audit,indent=1))
        finally:browser.close()
    (out/'manifest.json').write_text(json.dumps(manifest,indent=1))
    from verify import verify
    return verify(out)

if __name__=='__main__':raise SystemExit(main())
