#!/usr/bin/env python3
"""Reproduce both apps, all finite states, sizes/modes, and legacy local login.

Only this wrapper's simulator is started/stopped. Runtime evidence and temporary
controller settings stay in scratch; the exact original properties are restored.
Exit 1 means comparison failed; exit 2 means capture infrastructure failed.
"""
import argparse
import contextlib
import fcntl
from pathlib import Path
import signal
import socket
import ssl
import subprocess
import sys
import time
import urllib.error
import urllib.request

from support import ROOT, SCRATCH
from capture import PAGES

@contextlib.contextmanager
def simulator(out, demo):
    with socket.socket() as probe:
        if probe.connect_ex(('localhost',8443))==0:
            raise RuntimeError('A controller already uses port 8443; stop only your own simulator before this wrapper')
    props=SCRATCH/'unifi-dl/x/UniFi/data/system.properties'
    original=props.read_bytes()
    text=original.decode()
    lines=[line for line in text.splitlines() if not line.strip().startswith('demo.mode=')]
    props.write_text('\n'.join(lines)+f'\ndemo.mode={str(demo).lower()}\n')
    proc=None
    try:
        with (out/('server-demo.log' if demo else 'server-login.log')).open('w') as log:
            proc=subprocess.Popen([str(SCRATCH/'uiscripts/unifi-run.sh')],stdout=log,stderr=subprocess.STDOUT,start_new_session=True)
            deadline=time.monotonic()+180
            while time.monotonic()<deadline:
                if proc.poll() is not None:raise RuntimeError('Simulator stopped during startup; see external server log')
                try:
                    with urllib.request.urlopen('https://localhost:8443/manage/account/login',context=ssl._create_unverified_context(),timeout=2) as response:
                        if response.status==200:break
                except (OSError,urllib.error.URLError):time.sleep(1)
            else:raise RuntimeError('Simulator startup timed out')
            yield
    finally:
        if proc and proc.poll() is None:
            osignal=signal.SIGTERM
            # start_new_session gives this process its own group, including its Mongo child.
            import os
            os.killpg(proc.pid,osignal)
            try:proc.wait(timeout=30)
            except subprocess.TimeoutExpired:
                os.killpg(proc.pid,signal.SIGKILL);proc.wait()
        props.write_bytes(original)

def run_capture(out, *args):
    result=subprocess.run([sys.executable,str(Path(__file__).with_name('capture_chromium.py')),'--out',str(out),'--deep',*args],cwd=ROOT)
    if result.returncode not in (0,1):raise RuntimeError('Capture process failed with exit '+str(result.returncode))

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out',type=Path,required=True)
    parser.add_argument('--pages',default=','.join(PAGES))
    parser.add_argument('--sizes',default='desktop,phone')
    parser.add_argument('--modes',default='light,dark')
    parser.add_argument('--sides',default='cortex,unifi')
    a=parser.parse_args();out=a.out.resolve()
    if out.is_relative_to(ROOT):parser.error('Evidence must stay outside the public repository')
    out.mkdir(parents=True,exist_ok=True)
    with socket.socket() as probe:
        if 'unifi' in a.sides.split(',') and probe.connect_ex(('localhost',8443))==0:raise RuntimeError('Port 8443 is occupied; this wrapper refuses to stop an existing controller')
    common=['--sizes',a.sizes,'--modes',a.modes]
    with (SCRATCH/'.ui-diff-server.lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        # Separate batches ensure the router lock is not held during simulator restarts.
        if 'cortex' in a.sides.split(','):run_capture(out/'cortex-native','--sides','cortex','--pages',a.pages,*common)
        normal=[p for p in a.pages.split(',') if p!='login']
        if normal and 'unifi' in a.sides.split(','):
            with simulator(out,True):
                run_capture(out/'reference','--sides','unifi','--pages',','.join(normal),*common)
                if 'dashboard' in normal:run_capture(out/'supplement/chart-tooltip','--sides','unifi','--pages','dashboard','--states','chart-hover','--chart-fixture',*common)
        if 'login' in a.pages.split(',') and 'unifi' in a.sides.split(','):
            with simulator(out,False):run_capture(out/'login','--sides','unifi','--pages','login',*common)
    # Render a scratch report; do not overwrite the reviewed repository note on each run.
    note=out/'unifi-diff.md';note.write_text((ROOT/'notes/ui/unifi-diff.md').read_text())
    subprocess.run([sys.executable,str(Path(__file__).with_name('report.py')),str(out),'--note',str(note)],cwd=ROOT,check=True)
    from verify import verify
    return verify(out)

if __name__=='__main__':
    try:raise SystemExit(main())
    except (RuntimeError,OSError) as error:
        print('Capture infrastructure failed:',error,file=sys.stderr);raise SystemExit(2)
