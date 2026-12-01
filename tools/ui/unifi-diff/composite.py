#!/usr/bin/env python3
"""Build same-state pairs. Copyrighted pixels are only read/written in the external capture folder."""
import argparse
from collections import defaultdict
import json
from pathlib import Path
from PIL import Image, ImageDraw

def build(out):
    manifest=json.loads((out/'manifest.json').read_text());pairs=defaultdict(dict)
    for item in manifest.values():
        if item.get('screenshot'):pairs[(item['page'],item['state'],item['size'],item['mode'])][item['side']]=item
    dst=out/'sbs';dst.mkdir(exist_ok=True);count=0
    for key,sides in pairs.items():
        if set(sides)!={'unifi','cortex'}:continue
        r,o=sides['unifi'],sides['cortex']
        with Image.open(r['screenshot']) as ri,Image.open(o['screenshot']) as oi:
            # Preserve source pixels, including actual DPR; never upscale to pretend a capture is DPR2.
            canvas=Image.new('RGB',(ri.width+oi.width,max(ri.height,oi.height)+28),'#888888')
            canvas.paste(ri,(0,28));canvas.paste(oi,(ri.width,28))
            draw=ImageDraw.Draw(canvas);draw.text((8,7),'UniFi ['+r.get('status','unknown')+'] | '+' / '.join(key),fill='white');draw.text((ri.width+8,7),'Cortex ['+o.get('status','unknown')+']',fill='white')
            canvas.save(dst/('--'.join(key)+'.png'));count+=1
    print('Side-by-side composites:',count)
    return count

if __name__=='__main__':
    ap=argparse.ArgumentParser();ap.add_argument('out',type=Path);build(ap.parse_args().out)
