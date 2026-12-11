// Checks dslr.js against the simulated 600D (test/fake-digicam.js). No browser, no camera, no extra packages.
//   node test/dslr-driver.js
const { spawn } = require('child_process');
const path = require('path');
const PORT = 5599;
process.env.DIGICAM_URL = `http://127.0.0.1:${PORT}`;
const dslr = require('../dslr');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const sim = p => fetch(`http://127.0.0.1:${PORT}/_sim/${p}`).then(r => r.text());
let fails = 0;
const ok = (label, cond, detail = '') => { console.log((cond ? 'PASS ' : 'FAIL ') + label, detail); if (!cond) fails++; };
async function frameWithin(ms) { const t = Date.now(); while (Date.now() - t < ms) { const f = await dslr.liveFrame(); if (f) return f; await sleep(100); } return null; }

(async () => {
  console.log = (orig => (...a) => { if (!String(a[1] || '').startsWith('[')) orig(...a); })(console.log); // quiet driver/sim logs
  let st = await dslr.status();
  ok('1 digiCamControl not running → unreachable', !st.reachable, st.lastError);
  let err = await dslr.capture().then(() => null, e => e.message);
  ok('2 capture without digiCamControl fails cleanly', !!err, err);

  const fake = spawn(process.execPath, [path.join(__dirname, 'fake-digicam.js')], { env: { ...process.env, FAKE_DIGICAM_PORT: PORT }, stdio: 'ignore' });
  try {
    await sleep(500);
    st = await dslr.status();
    ok('3 reachable once digiCamControl is up', st.reachable);
    const f0 = await dslr.liveFrame();
    ok('4 no frame before live view is started', f0 === null);
    const f1 = await frameWithin(3000);
    ok('5 driver starts live view by itself', !!f1, f1 && `${f1.buf.length} bytes ${f1.type}`);

    const shot = await dslr.capture();
    ok('6 capture returns the new full-size file', shot.name === 'IMG_0001.JPG' && /5184/.test(shot.buf.toString()), `${shot.name} in ${shot.ms} ms`);
    ok('7 live view restarts after the shot', !!(await frameWithin(5000)));

    const [a, b] = await Promise.all([dslr.capture(), dslr.capture()]);
    ok('8 two shutter presses are queued, not collided', a.name === 'IMG_0002.JPG' && b.name === 'IMG_0003.JPG', `${a.name}, ${b.name}`);

    await sim('unplug');
    err = await dslr.capture().then(() => null, e => e.message);
    ok('9 camera unplugged → capture error with reason', /refused.*No camera/.test(err || ''), err);
    ok('10 camera unplugged → no live frames', (await frameWithin(1500)) === null);
    await sim('plug');
    ok('11 camera plugged back → live view resumes', !!(await frameWithin(5000)));
    const again = await dslr.capture();
    ok('12 and shooting works again', again.name === 'IMG_0004.JPG', again.name);

    await sim('slow?ms=12000');
    const t0 = Date.now(); err = await dslr.capture().then(() => null, e => e.message);
    ok('13 stuck shot gives up within the timeout', !!err && Date.now() - t0 < 11000, `${err} (${Date.now() - t0} ms)`);
  } finally { fake.kill(); }
  console.info(`\n${fails} failure(s)`); process.exit(fails ? 1 : 0);
})();
