"""Small adapter around Orca's typed CLI, always pinned to one browser page."""
import json
import re
import shutil
import subprocess
import time
from pathlib import Path

def command(*args):
    r = subprocess.run(['orca', *map(str,args), '--json'], text=True, capture_output=True, timeout=70)
    try: result = json.loads(r.stdout)
    except ValueError: raise RuntimeError('Orca did not return JSON') from None
    if not result.get('ok'):
        error = result.get('error', {})
        raise RuntimeError(error.get('code','orca_error') + ': ' + error.get('message',''))
    return result.get('result', {})

class Page:
    def __init__(self, page_id): self.id = page_id
    def call(self, name, *args): return command(name, '--page', self.id, *args)
    def evaluate(self, expression):
        r = self.call('eval', '--expression', expression).get('result')
        if isinstance(r,str):
            try: return json.loads(r)
            except ValueError: pass
        return r
    def snapshot(self):
        snap=self.call('snapshot', '--interactive')
        # Some desktop Orca versions return blank ref names while printing the correct AX name.
        for line in snap.get('snapshot','').splitlines():
            match=re.search(r'^\s*-\s+(\S+)\s+"((?:[^"\\]|\\.)*)".*?\bref=(e\d+)',line)
            if match:
                role,name,ref=match.groups()
                entry=snap.setdefault('refs',{}).setdefault(ref,{'role':role})
                if not entry.get('name'):
                    try:entry['name']=json.loads('"'+name+'"')
                    except ValueError:entry['name']=name
        return snap
    def go(self, url, size, mode):
        # Real in-app links preserve the live console shell and avoid a cloud reconnect per state.
        used=self.evaluate("(()=>{const u=new URL(%s);if(u.origin!==location.origin)return false;const a=[...document.querySelectorAll('a[href]')].find(a=>a.href===u.href);if(!a)return false;a.click();return true})()" % json.dumps(url))
        if used: time.sleep(.6)
        else:self.call('goto','--url',url)
        # Orca resets emulation on navigation; apply it after every load.
        self.call('viewport','--width',412 if size=='phone' else 1440,
                  '--height',915 if size=='phone' else 900,'--scale',2 if size=='phone' else 1,
                  *(['--mobile'] if size=='phone' else []))
        self.call('set','media','--color-scheme',mode)
        for _ in range(18):
            ready=self.evaluate("({length:document.body.innerText.length,loading:/Loading view/.test(document.body.innerText),text:document.body.innerText.slice(0,80)})")
            if ready and ready['length']>90 and not ready['loading']: break
            time.sleep(.4)
        self.snapshot()
    def click(self, name, nth=0, role=None, exact=True):
        snap=self.snapshot()
        refs=[k for k,v in snap.get('refs',{}).items() if (not role or v.get('role')==role) and
              (v.get('name')==name if exact else re.search(name,v.get('name','')))]
        if len(refs)<=nth: raise LookupError(f'Control absent: {name}')
        return self.call('click','--element','@'+refs[nth])
    def selector(self, selector, action='click', nth=0):
        # UI state inspection only; actions below never submit a form.
        q=json.dumps(selector)
        if action=='click':
            return self.evaluate(f"(()=>{{const e=[...document.querySelectorAll({q})].filter(e=>e.getBoundingClientRect().width>0)[{nth}];if(!e)return false;e.click();return true}})()")
        box=self.evaluate(f"(()=>{{const e=[...document.querySelectorAll({q})].filter(e=>e.getBoundingClientRect().width>0)[{nth}];if(!e)return null;e.scrollIntoView({{block:'nearest'}});const r=e.getBoundingClientRect();return {{x:r.x+r.width/2,y:r.y+r.height/2}}}})()")
        if not box: return False
        if action=='hover': self.call('mouse','move','--x',box['x'],'--y',box['y'])
        elif action=='focus': self.evaluate(f'document.querySelector({q})?.focus()')
        return True
    def search(self, value):
        snap=self.snapshot()
        refs=[k for k,v in snap.get('refs',{}).items() if v.get('role') in ('textbox','searchbox') and 'search' in v.get('name','').lower()]
        if not refs: raise LookupError('Search absent')
        self.call('fill','--element','@'+refs[0],'--value',value)
    def key(self,key): return self.call('keypress','--key',key)
    def screenshot(self,path,full=False):
        r=self.call('full-screenshot' if full else 'screenshot')
        shutil.copyfile(r['path'], path)
        return path
