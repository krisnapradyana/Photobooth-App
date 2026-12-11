// DSLR driver: Canon EOS 600D (or any camera digiCamControl supports) through digiCamControl's web server.
//
// digiCamControl (Windows, free, digicamcontrol.com) talks to the camera over USB with Canon's EDSDK.
// Its built-in web server (Settings > Webserver > "Use web server" + "Allow interaction via web server",
// default port 5513) gives us everything the booth needs:
//   /liveview.jpg                          latest live-view frame (only while live view is running)
//   /?CMD=LiveViewWnd_Show                 start live view
//   /?slc=capture&param1=&param2=          fire the shutter (answers "OK", or an error text)
//   /?slc=get&param1=lastcaptured&param2=  file name of the last capture ("-" while one is in progress)
//   /image/<file name>                     the full-resolution file from the current session
//
// server.js proxies these as /api/dslr/* so host.html (same origin, no CORS) can use the DSLR like a webcam.
// Only one DSLR per PC for now: digiCamControl's live view follows its *selected* camera. Six DSLRs on one PC
// will need our own EDSDK service; it can replace this file behind the same three functions.
//
// No camera yet? `node test/fake-digicam.js` serves the same endpoints with a simulated 600D.

const DIGICAM_URL = (process.env.DIGICAM_URL || 'http://127.0.0.1:5513').replace(/\/$/, '');
const CAPTURE_TIMEOUT_MS = 9000;   // shutter + autofocus + USB transfer of an 18 MP JPEG is usually 1–4 s;
                                   // the tablet gives up on the host after 10 s and uses a live-view frame
const log = (...a) => console.log(new Date().toLocaleTimeString(), '[dslr]', ...a);

const state = { reachable: false, liveview: false, lastError: null, lastFrameAt: 0, lastCapture: null, busy: false };

async function get(path, timeoutMs = 3000) {
  const res = await fetch(DIGICAM_URL + path, { signal: AbortSignal.timeout(timeoutMs) });
  state.reachable = true;
  return res;
}
async function text(path, timeoutMs) { const r = await get(path, timeoutMs); return (await r.text()).trim(); }
const slc = (cmd, p1 = '', p2 = '') => `/?slc=${cmd}&param1=${encodeURIComponent(p1)}&param2=${encodeURIComponent(p2)}`;
function fail(e) { state.lastError = e.message || String(e); if (/fetch failed|ECONNREFUSED|abort|timeout/i.test(state.lastError)) state.reachable = false; }

// ---- live view ----
let lastStartTry = 0;
async function startLiveView() {
  if (Date.now() - lastStartTry < 3000) return;   // don't hammer digiCamControl while the camera wakes up
  lastStartTry = Date.now();
  log('starting live view');
  await get('/?CMD=LiveViewWnd_Show').catch(fail);
}

/** Latest live-view frame as { buf, type }, or null (live view starting, camera off, app not running). */
async function liveFrame() {
  try {
    const r = await get('/liveview.jpg', 2000);
    const buf = Buffer.from(await r.arrayBuffer());
    if (r.ok && buf.length > 100) {
      state.liveview = true; state.lastFrameAt = Date.now(); state.lastError = null;
      return { buf, type: r.headers.get('content-type') || 'image/jpeg' };
    }
    // digiCamControl sends nothing when live view is not running (or right after a capture on Canon bodies)
    if (state.liveview && Date.now() - state.lastFrameAt > 1500) state.liveview = false;
    if (!state.busy) startLiveView();
    return null;
  } catch (e) { fail(e); state.liveview = false; return null; }
}

// ---- capture ----
const sleep = ms => new Promise(r => setTimeout(r, ms));
let queue = Promise.resolve();

/** Fire the shutter, wait for the file, return { buf, type, name, ms }. Throws with a readable message. */
function capture() {
  const run = queue.then(doCapture, doCapture);   // one shot at a time
  queue = run.catch(() => {});
  return run;
}
async function doCapture() {
  const t0 = Date.now(); state.busy = true;
  try {
    const prev = await text(slc('get', 'lastcaptured'));
    const answer = await text(slc('capture'), 8000);
    if (answer && answer.toUpperCase() !== 'OK') throw new Error(`camera refused the shot: ${answer.slice(0, 200)}`);
    // wait for a new file name (digiCamControl answers "-" while the shot is still being transferred)
    let name = '';
    while (Date.now() - t0 < CAPTURE_TIMEOUT_MS) {
      await sleep(150);
      const cur = await text(slc('get', 'lastcaptured')).catch(() => '');
      if (cur && cur !== '-' && cur !== prev) { name = cur; break; }
    }
    if (!name) throw new Error(`no new photo after ${CAPTURE_TIMEOUT_MS / 1000} s (autofocus failed? card full? camera asleep? "Allow interaction via web server" off?)`);
    // the file can take a moment to land on disk after its name is known
    for (let i = 0; i < 20; i++) {
      const r = await get('/image/' + encodeURIComponent(name), 8000);
      const buf = Buffer.from(await r.arrayBuffer());
      if (r.ok && buf.length > 1000) {
        const ms = Date.now() - t0;
        state.lastCapture = { name, bytes: buf.length, ms, at: Date.now() }; state.lastError = null;
        log(`captured ${name} (${Math.round(buf.length / 1024)} KB) in ${ms} ms`);
        return { buf, type: r.headers.get('content-type') || 'image/jpeg', name, ms };
      }
      await sleep(150);
    }
    throw new Error(`photo ${name} was taken but could not be downloaded from digiCamControl`);
  } catch (e) {
    fail(e);
    if (!state.reachable) state.lastError = `digiCamControl not reachable at ${DIGICAM_URL} (running? web server on?)`;
    log('capture failed:', state.lastError); throw new Error(state.lastError);
  }
  finally { state.busy = false; }
}

/** Status for host.html and /api/status. Pings digiCamControl if we have not heard from it recently. */
async function status() {
  if (!state.reachable || Date.now() - state.lastFrameAt > 5000) await text(slc('get', 'lastcaptured'), 1500).catch(fail);
  return { url: DIGICAM_URL, ...state };
}

module.exports = { liveFrame, capture, status, DIGICAM_URL };
