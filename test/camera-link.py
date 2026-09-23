"""Headless check of the camera link (v0.3). Needs: pip install playwright && playwright install chromium.
Run from the project folder:  python test/camera-link.py
Starts server.js itself on :8080 with fake webcams and asserts that every failure recovers without touching the tablet."""
import subprocess, time, json, urllib.request, sys
from playwright.sync_api import sync_playwright

def start(): return subprocess.Popen(['node', 'server.js'], stdout=open('test/server.log', 'a'), stderr=subprocess.STDOUT)
def ok(label, cond, detail=''): print(('PASS ' if cond else 'FAIL ') + label, detail, flush=True); return cond
def status(): return json.load(urllib.request.urlopen('http://localhost:8080/api/status'))

srv = start(); time.sleep(1); fails = 0
try:
    with sync_playwright() as p:
        b = p.chromium.launch(args=['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'])
        ctx = b.new_context(permissions=['camera']); host = ctx.new_page(); tab = ctx.new_page()
        errs = []; tab.on('pageerror', lambda e: errs.append(str(e)))

        host.goto('http://localhost:8080/host.html'); host.click('#enable'); host.wait_for_timeout(800)
        host.select_option('#s1', index=1); host.click('#save'); host.wait_for_timeout(500)
        tab.goto('http://localhost:8080/?booth=1'); tab.wait_for_function("cam.state==='live'", timeout=10000)
        fails += not ok('1 tablet live, host board agrees', 'live' in host.inner_text('#t1'))

        host.reload(); tab.wait_for_function("cam.state==='live'", timeout=10000)
        fails += not ok('2 host reload → tablet live again', True)

        src = tab.evaluate("capture().then(c=>c.source)")
        fails += not ok('3 capture comes from host', src.startswith('host'), src)

        srv.terminate(); srv.wait(); tab.wait_for_function("cam.state==='offline'", timeout=5000); srv = start()
        tab.wait_for_function("cam.state==='live'", timeout=15000)
        fails += not ok('4 server restart → both ends reconnect', status()['tablets'][0]['link'] == 'live')

        tab.evaluate("S.frame=FRAMES[0].id; S.timersOn=false; show('shoot')"); tab.wait_for_timeout(300)
        host.close(); tab.wait_for_function("cam.state==='no-host'", timeout=5000)
        tab.click('#shootArch'); tab.wait_for_timeout(1500)
        fails += not ok('5a shoot holds while host is gone', tab.evaluate("S.shots.length===0 && document.querySelector('#shootHint').classList.contains('on')"))
        host = ctx.new_page(); host.goto('http://localhost:8080/host.html')
        tab.wait_for_function("S.screen==='pick'", timeout=60000)
        srcs = tab.evaluate("S.shots.map(s=>s.source)")
        fails += not ok('5b resumes and all shots come from host', all(s.startswith('host') for s in srcs), srcs)

        host.evaluate("const t=streams['1'].getVideoTracks()[0]; t.stop(); t.dispatchEvent(new Event('ended'))")
        tab.wait_for_function("cam.state==='no-camera'", timeout=5000); tab.wait_for_function("cam.state==='live'", timeout=15000)
        fails += not ok('6 camera unplugged → re-opened automatically', True)

        fails += not ok('7 no page errors on the tablet', not errs, errs)
        b.close()
finally:
    srv.terminate()
print('\n%d failure(s)' % fails); sys.exit(1 if fails else 0)
