#!/usr/bin/env python3
"""Merge capture batches and render a public-safe evidence appendix; pixels stay outside git."""
import argparse
from collections import Counter, defaultdict
import csv
import json
from pathlib import Path
import re
from PIL import Image
from support import ROOT, SCRATCH
from verify import CHECKLIST, verify
from composite import build

DISPLAY={'dashboard':'Dashboard','clients':'Client Devices','devices':'Devices','ports':'Ports','topology':'Topology',
         'insights':'Insights','logs':'Logs','overview':'Settings Overview','internet':'Internet','networks':'Networks',
         'wifi':'WiFi','zones':'Zones','security':'Firewall & Security','phone':'Phone','system':'System','login':'Login',
         'setup':'Setup','chanai':'Channel AI','channel-plan':'Channel Plan','hardware':'Hardware extensions','hardware-phone':'Hardware / Phone'}
VARIANTS=[('desktop','light','DL'),('desktop','dark','DD'),('phone','light','PL'),('phone','dark','PD')]

def safe(text):
    text=re.sub(r'https?://\S+','[capture URL]',str(text))
    text=re.sub(r'(?i)\b(?:[0-9a-f]{2}:){5}[0-9a-f]{2}\b','[client identifier]',text)
    text=re.sub(r'\b(?:\d{1,3}\.){3}\d{1,3}\b','[address]',text)
    return text.replace('|','/').replace('\n',' ')[:180]

def load_batches(out):
    chosen={};ranking={}
    for path in out.rglob('manifest.json'):
        # Root /unifi and live-deep are the owner's 11.1 console, not the 10.6 benchmark.
        try:batch=json.loads(path.read_text())
        except (ValueError,OSError):continue
        for key,item in batch.items():
            # A crawl exception is an attempt diagnostic, not an application UI state.
            # Its missing required states remain in the checklist and cannot pass.
            if item.get('state')=='crawl-error':continue
            fresh_setup = item['page']=='setup' and item.get('note','').startswith('Isolated first-run controller')
            if item['side']=='unifi' and not fresh_setup and not any(part in ('reference','chromium','login','supplement') for part in path.relative_to(out).parts[:-1]):continue
            item=dict(item)
            score={'captured':1000,'unavailable':100,'no-equivalent':80,'failed':0}.get(item.get('status'),0)
            if str(item.get('engine','')).startswith('Chromium'):score+=200
            if 'reference' in path.parts or 'cortex-native' in path.parts:score+=20
            if 'synthetic WAN telemetry' in item.get('note','') and item.get('state')=='chart-hover':score+=50
            if item.get('measurement') and Path(item['measurement']).exists():
                d=json.loads(Path(item['measurement']).read_text())
                if item.get('state')=='chart-hover' and item.get('status')=='captured':
                    tips=[x for x in d.get('dialogs',[]) if x.get('text') and (x.get('role')=='tooltip' or 'u-cx-tip' in x.get('cls',''))]
                    tips += [s['sample'] for s in d.get('surfaces',[]) if 'u-cx-tip' in s['sample'].get('cls','') and s['sample'].get('text')]
                    if not tips:item['status']='unavailable';item['note']='Hover exported, but no visible tooltip in the recorded document; rerun tooltip control';score=300
                if len(d.get('bodyText','').strip())<30 or any(error in d.get('bodyText','') for error in ('Page Not Found','SessionError','Session expired','No related RPC reply')):
                    item['status']='failed';item['note']='Blank/error document; not valid state evidence';score=-100
                if item['state'].startswith('panel-') and item['state']!='panel-escape' and not d.get('panels'):
                    # Older captures used too narrow a panel heuristic: check recorded surfaces as well.
                    panel=next((s['sample'] for s in d.get('surfaces',[]) if s['sample']['box']['width']>=300 and
                                s['sample']['box']['width']<=650 and s['sample']['box']['height']>d['viewport']['height']*.6 and
                                s['sample']['style'].get('boxShadow')!='none'),None)
                    if panel:
                        d['panels']=[panel];Path(item['measurement']).write_text(json.dumps(d,indent=1))
                    else:
                        item['status']='failed';item['note']='Requested panel was not present in the measured document';score=-100
                if item.get('screenshot') and Path(item['screenshot']).exists():
                    with Image.open(item['screenshot']) as image:item['pixels']=list(image.size)
            if score>=ranking.get(key,-999):
                item['reference_version']='10.6.109' if item['side']=='unifi' else None
                chosen[key]=item;ranking[key]=score
    for page in ('phone', 'hardware', 'hardware-phone'):
        for state in set(CHECKLIST['pages'][page])|{m['state'] for m in chosen.values() if m['page']==page}:
            for size,mode,_ in VARIANTS:
                key=f'{page}--{state}--{size}--{mode}--unifi'
                chosen.setdefault(key,dict(page=page,state=state,side='unifi',size=size,mode=mode,status='no-equivalent',note='Network application has no Phone page or SIP/FXS account editor'))
    (out/'manifest-comparison.json').write_text(json.dumps(chosen,indent=1))
    return chosen

def inventories(out, manifest):
    """Export every captured style role without user/device text or identifiers."""
    styles=[];tokens=[];baseline=[]
    for item in manifest.values():
        if item.get('status')!='captured' or not item.get('measurement'):continue
        d=json.loads(Path(item['measurement']).read_text())
        prefix=[item[k] for k in ('page','state','size','mode','side')]
        for index,role in enumerate(d.get('textRoles',[])):
            sample=role['sample'];style=sample['style']
            for prop,value in style.items():
                styles.append(prefix+[index,role['count'],sample['tag'],prop,value])
        for prop,value in d.get('tokens',{}).items():
            # Token values can contain arbitrary app string settings; keep numeric styling only.
            if any(c.isdigit() for c in value) and not re.search(r'url\(|https?://|data:',value):
                tokens.append(prefix+[prop,value])
        for family in ('buttons','inputs','tabs','dialogs','panels','icons','headings'):
            for index,sample in enumerate(d.get(family,[])):
                for prop in ('width','height','x','y'):
                    baseline.append(prefix+[family,index,prop,sample['box'][prop]])
                for prop,value in sample['style'].items():baseline.append(prefix+[family,index,prop,value])
    for name,header,rows in [
        ('text-roles.tsv',['page','state','size','mode','side','role','count','tag','property','value'],styles),
        ('tokens.tsv',['page','state','size','mode','side','token','value'],tokens),
        ('components.tsv',['page','state','size','mode','side','family','index','property','value'],baseline)]:
        with (out/name).open('w') as f:
            w=csv.writer(f,delimiter='\t');w.writerow(header);w.writerows(rows)
    # A compact public-safe matrix provides the numeric entry point; full role inventories stay private.
    rows=[]
    for page in CHECKLIST['pages']:
        values=[]
        for side in ('unifi','cortex'):
            item=manifest.get(f'{page}--base--desktop--light--{side}',{})
            if item.get('status')!='captured':values.append('N/A');continue
            d=json.loads(Path(item['measurement']).read_text());tables=d.get('tables',[])
            if tables:
                t=tables[0];box=t['table']['box'];heads=t['headers'];r=t['rows']
                head=next((h for h in heads if h['text']),heads[0] if heads else None)
                values.append(f"({box['x']},{box['y']}); "+str(head['box']['height'] if head else '-')+'/'+str(r[0]['row']['box']['height'] if r else '-')+f"; {len(heads)}")
            else:values.append('No table')
        rows.append('| '+DISPLAY[page]+' | '+' | '.join(values)+' |')
    return ['### Baseline numerical table inventory','',
        'Desktop/light: **(table x,y); header height / first row height; column count**, CSS px. Empty/offline datasets explain missing row values; they do not excuse different columns. Other modes, text roles, component styles and every numeric custom property are fully enumerated in `$D/text-roles.tsv`, `$D/components.tsv` and `$D/tokens.tsv`. Those inventories omit device/user text; paired private JSON remains the source for context.',
        '', '| Page | UniFi | Cortex |','|---|---|---|']+rows+['']

def evidence(out, manifest, side, page, state, size='desktop', mode='light'):
    item=manifest.get(f'{page}--{state}--{size}--{mode}--{side}',{})
    if item.get('status')!='captured':
        context='`$D/'+str(Path(item['screenshot']).relative_to(out))+'` — ' if item.get('screenshot') else ''
        return context+f'**{side}: {state} {size}/{mode} {item.get("status","missing")}** (context only; skip ledger)'
    return '`$D/'+str(Path(item['screenshot']).relative_to(out))+'`'

def render(out,manifest,note):
    summary=json.loads((out/'summary.json').read_text())
    text=note.read_text()
    text=re.sub(r'`\$D` below is `[^`]+`', '`$D` below is `'+str(out)+'`',text,count=1)
    def refresh_path(m):
        if m['path'].startswith('unifi/'):return m[0] # explicitly labelled live Orca supplement
        return evidence(out,manifest,m['side'],m['page'],m['state'],m['size'],m['mode'])
    text=re.sub(r'`\$D/(?P<path>[^`]+?/(?P<side>unifi|cortex)/(?P<page>[a-z-]+)--(?P<state>[a-z0-9-]+)--(?P<size>desktop|phone)--(?P<mode>light|dark)\.png)`',refresh_path,text)
    # Resolve the per-finding evidence shorthand to literal paths of successful captures only.
    text=re.sub(r'\b([UC])\(([a-z-]+),([a-z0-9-]+)(?:,(phone))?\)',
                lambda m:evidence(out,manifest,'unifi' if m[1]=='U' else 'cortex',m[2],m[3],m[4] or 'desktop'),text)
    for page,display in DISPLAY.items():
        score=summary.get(page,{}).get('score',0)
        text=re.sub(r'(?m)^\| '+re.escape(display)+r' \| (?:See generated appendix|\d+(?: \(no equivalent page\))?) \|',
                    '| '+display+' | '+str(score)+(' (no equivalent page)' if page=='phone' else '')+' |',text,count=1)
    findings=Counter(re.findall(r'(?m)^\d+\. \*\*[^\n]*?\[(P[123])(?:,[^\]]*)?\]',text))
    status=Counter(m.get('status','missing') for m in manifest.values())
    rows=[];skipped=[];by_page=defaultdict(dict)
    for page,states in CHECKLIST['pages'].items():
        states=list(dict.fromkeys(states+[m['state'] for m in manifest.values() if m['page']==page]))
        for state in states:
            flags=[]
            for size,mode,label in VARIANTS:
                pair=[]
                for side in ('unifi','cortex'):
                    item=manifest.get(f'{page}--{state}--{size}--{mode}--{side}',{})
                    s=item.get('status','missing');pair.append({'captured':'yes','unavailable':'unavailable','failed':'failed','no-equivalent':'N/A'}.get(s,'missing'))
                    if s!='captured':skipped.append((page,state,size,mode,side,s,safe(item.get('note','State was not produced by this run'))))
                    rows.append((page,state,size,mode,side,s,item.get('screenshot',''),item.get('measurement','')))
                flags.append('/'.join(pair))
            by_page[page][state]=flags
    with (out/'evidence-index.tsv').open('w') as f:
        w=csv.writer(f,delimiter='\t');w.writerow(['page','state','size','mode','side','status','screenshot','measurement']);w.writerows(rows)
    with (out/'skipped.tsv').open('w') as f:
        w=csv.writer(f,delimiter='\t');w.writerow(['page','state','size','mode','side','status','reason']);w.writerows(skipped)
    lines=['## Generated evidence and coverage ledger','',
           f'Unique numbered findings: **{sum(findings.values())}** — P1 **{findings["P1"]}**, P2 **{findings["P2"]}**, P3 **{findings["P3"]}**.',
           f'Primary capture records: **{len(manifest)}**; export statuses: '+', '.join(f'{k}={v}' for k,v in sorted(status.items()))+'.',
           f'Expected states not demonstrated as successful captures: **{len(skipped)} side/variant entries**. These are not counted as implementation matches.',
           '', 'All literal image/measurement paths, including every variant, are in `$D/evidence-index.tsv`. Exact per-entry reasons are in `$D/skipped.tsv`; numeric assertion results are in `$D/verification.json`. Side-by-side images are in `$D/sbs/`. These private runtime files stay outside the public repository.',
           '', '| Page | Score | Automatic result | State counts (pass/fail/missing/no-equivalent) |','|---|---:|---|---|']
    for page in CHECKLIST['pages']:
        s=summary[page];c=s['states'];lines.append(f'| {DISPLAY[page]} | {s["score"]} | {"PASS" if s["pass"] else "FAIL"} | '+ '/'.join(str(c.get(k,0)) for k in ('PASS','FAIL','MISSING','NO-EQUIVALENT'))+' |')
    lines+=['','No page is accepted from this automatic table alone. Run the manual acceptance checks above, including validation/loading/toast/destructive-dialog cases and the documented data/asset exceptions.','',
            '### Every required page/state/variant','',
            'Cells are **UniFi/Cortex**. DL=desktop light, DD=desktop dark, PL=phone light, PD=phone dark. “yes” means a captured state, not a fidelity pass. N/A means an explicitly non-equivalent page. Missing and unavailable are different outcomes.','']
    for page,states in by_page.items():
        lines+=['#### '+DISPLAY[page]+' evidence','', '| State | DL U/C | DD U/C | PL U/C | PD U/C |','|---|---|---|---|---|']
        for state,flags in states.items():lines.append('| '+state+' | '+' | '.join(flags)+' |')
        lines.append('')
        for side in ('unifi','cortex'):
            successful=[m for m in manifest.values() if m['page']==page and m['side']==side and m.get('status')=='captured']
            families=sorted({str(Path(m['screenshot']).parent.relative_to(out)) for m in successful})
            for family in families:
                lines.append(f'{side.capitalize()} image family: `$D/{family}/{page}--STATE--SIZE--MODE.png`; replace STATE/SIZE/MODE using the successful cells above. Every literal filename is also in the TSV index.')
        lines.append('')
    lines+=inventories(out,manifest)
    lines+=['### Exact omissions and unresolved evidence','',
            'The following is the complete non-success ledger, grouped only when all four viewport/mode reasons are identical. A selector/timeout is a harness limitation, not proof that UniFi lacks that feature. An unavailable Cortex control can be corroborated by the cited source; a failed reference capture cannot.','']
    grouped=defaultdict(list)
    for page,state,size,mode,side,s,reason in skipped:grouped[(page,state,side,s,reason)].append(size+'/'+mode)
    lines+=['| Page/state | Side | Outcome | Variants | Reason |','|---|---|---|---|---|']
    for (page,state,side,s,reason),variants in sorted(grouped.items()):
        lines.append('| '+page+'/'+state+' | '+side+' | '+s+' | '+', '.join(variants)+' | '+reason+' |')
    lines+=['', 'Additional operations deliberately not executed: final Save/Apply/Remove/Block/Disconnect/Reset Stats/Inform/reboot/firmware/slot actions; password or saved WiFi-key reveal; GPON serial reveal; enabling radios or creating traffic to populate missing data; every arbitrary combination of form values/filters; actual WAN/GPON/PoE/6 GHz/telephony transitions; network interruption/flash/reboot; full keyboard traversal/focus trapping/back-forward/reload combinations; frame-by-frame animation traces; every validation/error/toast/loading state. The router-read-only constraint and absent hardware/data prevent live execution of some of these; others remain unimplemented capture coverage and must be checked before claiming exhaustive 1:1 verification. Opening a captured editor does not establish those states.',
            '', 'The 11.1 Orca supplement is under `$D/unifi/` and `$D/live-deep/unifi/`; it is excluded from the primary 10.6 score. Original Orca exports have the repeated-tile limitation described above. Older `$D/chromium/`/Orca attempts are retained for diagnosis, with better successful native captures preferred in the primary manifest.']
    block='\n'.join(lines)
    text=re.sub(r'<!-- GENERATED-EVIDENCE-START -->[\s\S]*?<!-- GENERATED-EVIDENCE-END -->','<!-- GENERATED-EVIDENCE-START -->\n'+block+'\n<!-- GENERATED-EVIDENCE-END -->',text)
    note.write_text(text)
    (out/'report-totals.json').write_text(json.dumps({'findings':dict(findings),'capture_status':dict(status),'non_success_entries':len(skipped),'summary':summary},indent=1))
    print('Findings',dict(findings),'Capture statuses',dict(status),'Non-success entries',len(skipped))

def main():
    ap=argparse.ArgumentParser();ap.add_argument('out',type=Path,nargs='?',default=SCRATCH/'codex-diff');ap.add_argument('--note',type=Path,default=ROOT/'notes/ui/unifi-diff.md');a=ap.parse_args()
    manifest=load_batches(a.out)
    verify(a.out)
    # composite.py accepts the primary manifest through this explicit path in a temporary view.
    primary=a.out/'manifest.json';original=primary.read_text() if primary.exists() else None
    try:
        primary.write_text(json.dumps(manifest,indent=1));build(a.out)
    finally:
        if original is not None:primary.write_text(original)
        else:primary.unlink(missing_ok=True)
    render(a.out,manifest,a.note)

if __name__=='__main__':main()
