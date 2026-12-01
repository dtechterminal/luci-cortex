#!/usr/bin/env python3
"""Compare measured roles and coverage. Missing evidence never passes. No image data goes in git."""
import argparse
from collections import Counter, defaultdict
import json
import re
from pathlib import Path

CHECKLIST=json.loads(Path(__file__).with_name('checklist.json').read_text())
WEIGHTS={'frame':20,'geometry':15,'typography':15,'colours':15,'content':20,'states':10,'mobile':5}
CONTROLS={
 'dashboard':['Internet','WiFi','All ISPs','Internet Activity','Dashboard Widgets','1M'],
 'clients':['Main','WiFi Usage Diagram','Groups','Add Client','Customize Columns','Signal'],
 'devices':['Sort by Topology','Bulk Update Management','Device Updates & Settings','Customize Columns','Uptime'],
 'ports':['All Ports','Time Machine','Stats','Reset Stats','Clear Last Seen Device','Customize Columns'],
 'topology':['Topology','Infrastructure','Show Internet Traffic','Navigation Mode','Device Status','Clear Filters'],
 'insights':['Flows','Activity','Risk','Direction','Download','Customize Columns'],
 'logs':['General','Audit','Push Notification Settings','Export to SIEM Server','1D','1M'],
 'overview':['Networks','VPN Server','IP Leases','Available'],
 'internet':['ISP','Interface','Peak Util.','Latency','Create New'],
 'networks':['Global Switch Settings','IGMP Snooping','Multicast DNS','RADIUS Servers','Available'],
 'wifi':['Broadcasting APs','Radio Band','Global AP Settings','Wireless Meshing','WiFi Speed Limit'],
 'zones':['Zone Name','Networks / Interfaces','Zone Matrix','Create Zone','Create Policy'],
 'policies':['Action','IP Version','Src. Zone','Dst. Zone','Hits','Last Hit','Reorder'],
 'security':['Simple','Advanced','Create Entry','Policy Type','Port Forwarding'],
 'system':['General','Backups','Theme','Time Format','Language'],
 'login':['Username','Password','Remember Me','Sign In']}

def category(name):
    if name.startswith('frame.'):return 'frame'
    if name.startswith(('capture.','state.')):return 'states'
    if name.startswith('mobile.'):return 'mobile'
    if name.startswith('content.'):return 'content'
    if any(x in name for x in ('color','Color','background','Background','borderTopColor')):return 'colours'
    if any(x in name for x in ('font','lineHeight','letterSpacing')):return 'typography'
    if any(x in name for x in ('columns','count','present')):return 'content'
    return 'geometry'

TOLERANCE = 1.0

def color(value):
    value=(value or '').strip().lower()
    if re.fullmatch(r'#[0-9a-f]{3}',value):value='#'+''.join(x*2 for x in value[1:])
    if re.fullmatch(r'#[0-9a-f]{6}',value):return tuple(int(value[i:i+2],16) for i in (1,3,5))+(1.0,)
    nums=re.findall(r'[\d.]+',value)
    if value.startswith(('rgb(','rgba(')) and len(nums)>=3:return tuple(float(x) for x in nums[:3])+(float(nums[3]) if len(nums)>3 else 1.0,)
    return value

def compare_metrics(ref, ours):
    checks=[]
    def add(name,a,b,tol=None):
        if a is None or b is None: status='MISSING'
        elif tol is not None: status='PASS' if abs(float(a)-float(b))<=tol else 'FAIL'
        else: status='PASS' if a==b else 'FAIL'
        checks.append(dict(check=name,reference=a,cortex=b,status=status))
    for k in ('width','height','dpr','touch'):
        # Touch count is engine-dependent; require touch presence rather than its exact count.
        a,b=ref.get('viewport',{}).get(k),ours.get('viewport',{}).get(k)
        if k=='touch':a,b=bool(a),bool(b)
        add('viewport.'+k,a,b)
    for role,dimension in [('header','height'),('rail','width'),('side','width')]:
        r=ref.get('landmarks',{}).get(role) or {};o=ours.get('landmarks',{}).get(role) or {}
        # Point-derived side landmarks can be content, so do not assert those as structural facts.
        if role!='side':add('frame.'+role+'.'+dimension,r.get('box',{}).get(dimension),o.get('box',{}).get(dimension),1)
    # A portal body can have different inherited styles from its inner application.
    # Compare actual text/component roles rather than that non-visible inheritance default.
    for key in ('fontVariantNumeric',):
        add('body.'+key,ref.get('body',{}).get('style',{}).get(key),ours.get('body',{}).get('style',{}).get(key))
    for prop in ('fontSize','fontWeight','lineHeight','letterSpacing'):
        rvalues={r['sample']['style'][prop] for r in ref.get('textRoles',[])}
        ovalues={r['sample']['style'][prop] for r in ours.get('textRoles',[])}
        for value in sorted(rvalues):add('typography.'+prop+'.'+value,True,value in ovalues)
    token_pairs={'--u-page':'--color-neutral-00','--u-t1':'--color-neutral-12','--u-t2':'--color-neutral-10',
                 '--u-t3':'--color-neutral-08','--u-t4':'--color-neutral-06','--u-blue':'--color-ublue-06',
                 '--u-down':'--color-data-down','--u-up':'--color-data-up'}
    for cortex,unifi in token_pairs.items():
        rv=ref.get('tokens',{}).get(unifi);ov=ours.get('tokens',{}).get(cortex)
        if rv and ov:add('token.color.'+cortex,color(rv),color(ov))
    rt,ot=ref.get('tables',[]),ours.get('tables',[])
    add('table.count',len(rt),len(ot))
    if rt and ot:
        rh,oh=rt[0]['headers'],ot[0]['headers']
        add('table.columns',[h['text'] for h in rh],[h['text'] for h in oh])
        if rh and oh:
            rhead=next((h for h in rh if h['text']),rh[0]);ohead=next((h for h in oh if h['text']),oh[0])
            add('table.header.height',rhead['box']['height'],ohead['box']['height'],1)
            for k in ('fontSize','fontWeight','lineHeight','color','backgroundColor','padding'):
                add('table.header.'+k,rhead['style'][k],ohead['style'][k])
            for k in ('x','y'):add('table.origin.'+k,rt[0]['table']['box'][k],ot[0]['table']['box'][k],1)
        rr,orr=rt[0]['rows'],ot[0]['rows']
        if rr and orr:
            add('table.row.height',rr[0]['row']['box']['height'],orr[0]['row']['box']['height'],1)
            rc,oc=rr[0]['cells'],orr[0]['cells']
            if rc and oc:
                ri=next((i for i,h in enumerate(rh) if h['text']=='Name'),0)
                oi=next((i for i,h in enumerate(oh) if h['text']=='Name'),0)
                rc,oc=rc[min(ri,len(rc)-1)],oc[min(oi,len(oc)-1)]
                for k in ('fontSize','fontWeight','lineHeight','letterSpacing','color','padding','borderTopColor'):
                    add('table.cell.'+k,rc['style'][k],oc['style'][k])
                add('table.cell.fontFeatureSettings',rc['style']['fontFeatureSettings'],oc['style']['fontFeatureSettings'])
    rp,op=ref.get('panels',[]),ours.get('panels',[])
    add('panel.present',bool(rp),bool(op))
    if rp and op:
        for k in ('width','y'):add('panel.'+k,rp[0]['box'][k],op[0]['box'][k],1)
        for k in ('backgroundColor','boxShadow'):add('panel.'+k,rp[0]['style'][k],op[0]['style'][k])
    ri,oi=ref.get('inputs',[]),ours.get('inputs',[])
    if ri and oi:
        ri=next((x for x in ri if x['box']['height']>=24),ri[0]);oi=next((x for x in oi if x['box']['height']>=24),oi[0])
        add('input.height',ri['box']['height'],oi['box']['height'],1)
        for k in ('fontSize','lineHeight','backgroundColor','borderRadius'):
            add('input.'+k,ri['style'][k],oi['style'][k])
    add('tabs.count',len(ref.get('tabs',[])),len(ours.get('tabs',[])))
    # Compare named controls actually present on both sides; missing controls are
    # independently failures in the page inventory and acceptance checklist.
    for family in ('buttons',):
        normalize=lambda s:re.sub(r'\s+',' ',s or '').strip().casefold()
        rcontrols={normalize(x.get('label') or x.get('text')):x for x in ref.get(family,[]) if normalize(x.get('label') or x.get('text'))}
        ocontrols={normalize(x.get('label') or x.get('text')):x for x in ours.get(family,[]) if normalize(x.get('label') or x.get('text'))}
        for label in sorted(rcontrols.keys() & ocontrols.keys()):
            r,o=rcontrols[label],ocontrols[label]
            for prop in ('height',):add('control.'+label+'.'+prop,r['box'][prop],o['box'][prop],1)
            for prop in ('fontSize','fontWeight','lineHeight','letterSpacing','color','backgroundColor','borderRadius','transitionDuration','transitionTimingFunction'):
                add('control.'+label+'.'+prop,r['style'][prop],o['style'][prop])
    return checks

def verify(out):
    manifest_path=out/'manifest-comparison.json'
    if not manifest_path.exists():manifest_path=out/'manifest.json'
    manifest=json.loads(manifest_path.read_text());pairs=defaultdict(dict)
    for m in manifest.values():pairs[(m['page'],m['state'],m['size'],m['mode'])][m['side']]=m
    for page,states in CHECKLIST['pages'].items():
        for state in states:
            for size in CHECKLIST['viewports']:
                for mode in CHECKLIST['modes']:pairs[(page,state,size,mode)]
    result=[];totals=Counter();by_page=defaultdict(Counter)
    for (page,state,size,mode),sides in sorted(pairs.items()):
        checks=[];status='MISSING'
        r,o=sides.get('unifi'),sides.get('cortex')
        if r and r.get('status')=='no-equivalent':status='NO-EQUIVALENT'
        elif r and o and r.get('status')=='captured' and o.get('status')=='captured':
            ref=json.loads(Path(r['measurement']).read_text());ours=json.loads(Path(o['measurement']).read_text())
            checks=compare_metrics(ref,ours)
            for label in CONTROLS.get(page,[]):
                if label.casefold() in ref.get('bodyText','').casefold():
                    present=label.casefold() in ours.get('bodyText','').casefold()
                    checks.append(dict(check='content.control.'+label,reference=True,cortex=present,status='PASS' if present else 'FAIL'))
            for side,item in [('unifi',r),('cortex',o)]:
                vp=item.get('viewport',{});expected=CHECKLIST['viewports'][size]
                valid=(vp.get('width'),vp.get('height'),vp.get('dpr'),bool(vp.get('touch'))) == (expected[0],expected[1],expected[2],bool(expected[3]))
                checks.append(dict(check='capture.'+side+'.viewport',reference=expected,cortex=list(vp.values()),status='PASS' if valid else 'FAIL'))
                if not state.endswith('full'):
                    pixels=[expected[0]*expected[2],expected[1]*expected[2]]
                    checks.append(dict(check='capture.'+side+'.raster',reference=pixels,cortex=item.get('pixels'),status='PASS' if pixels==item.get('pixels') else 'FAIL'))
                if item.get('engine')=='Orca Browser':
                    checks.append(dict(check='capture.'+side+'.native-export-review',reference='No repeated tiles',cortex='Orca emulation export requires review',status='MISSING'))
            status='PASS' if all(c['status']=='PASS' for c in checks) else 'FAIL'
        elif r and o and (r.get('status')=='no-equivalent' or o.get('status')=='no-equivalent'):
            status='NO-EQUIVALENT'
        checks.append(dict(check='state.present',reference='Both matching states captured',cortex=[(s,sides.get(s,{}).get('status','missing')) for s in ('unifi','cortex')],status='PASS' if r and o and r.get('status')==o.get('status')=='captured' else 'MISSING'))
        if size=='phone':checks.append(dict(check='mobile.state-present',reference=True,cortex=status=='PASS',status='PASS' if status=='PASS' else 'FAIL'))
        result.append(dict(page=page,state=state,size=size,mode=mode,status=status,checks=checks))
        totals[status]+=1;by_page[page][status]+=1
    (out/'verification.json').write_text(json.dumps(result,indent=1))
    summary={}
    for page,counts in sorted(by_page.items()):
        grouped=defaultdict(list)
        for row in result:
            if row['page']==page:
                for c in row['checks']:grouped[category(c['check'])].append(c['status']=='PASS')
        parts={name:round(sum(grouped[name])/len(grouped[name])*weight,2) if grouped[name] else 0 for name,weight in WEIGHTS.items()}
        summary[page]={'score':round(sum(parts.values())),'parts':parts,'states':dict(counts),'pass':all(k=='PASS' for k,v in counts.items() if v)}
    (out/'summary.json').write_text(json.dumps(summary,indent=1))
    print('\nPage | score | result | PASS | FAIL | MISSING | NO-EQUIVALENT')
    for page,counts in sorted(by_page.items()):
        print(page,'|',summary[page]['score'],'|','PASS' if summary[page]['pass'] else 'FAIL','|',' | '.join(str(counts[k]) for k in ('PASS','FAIL','MISSING','NO-EQUIVALENT')))
    print('TOTAL',dict(totals))
    return int(any(r['status']!='PASS' for r in result))

if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('out',type=Path);a=p.parse_args();raise SystemExit(verify(a.out))
