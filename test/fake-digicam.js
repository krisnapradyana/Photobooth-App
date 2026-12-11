// Simulated digiCamControl web server with a Canon EOS 600D attached — for working without the camera.
// Serves the same endpoints dslr.js uses, with the same quirks as the real thing:
//   - live view is off until /?CMD=LiveViewWnd_Show, and comes up ~0.6 s later
//   - live view stops while a photo is taken (Canon bodies flip the mirror) and has to be restarted
//   - lastcaptured is "-" while the shot is transferring, then the new file name
//   - frames are 1056×704 (600D live view), stills 5184×3456 (18 MP, 3:2)
// Images are SVG instead of JPEG (no image encoder without dependencies); browsers decode both the same way.
//
//   npm run fake-camera     (= node test/fake-digicam.js; port 5513 like the real app, FAKE_DIGICAM_PORT to change)
//   npm start               in a second terminal; in host.html pick "Canon DSLR" for a booth
// Don't run it while the real digiCamControl is open: both want port 5513.
//
// Test hooks: GET /_sim/unplug, /_sim/plug (camera off / back on), /_sim/slow?ms=N (slower capture),
//             /_sim/state (JSON).

const http = require('http');
const PORT = +process.env.FAKE_DIGICAM_PORT || 5513;   // same port as the real app, so `npm start` needs no settings
const sim = { connected: true, liveview: false, lvStarting: null, last: '', counter: 1, capturing: false, captureMs: 900, shots: 0, lvRequests: 0 };
const log = (...a) => console.log(new Date().toLocaleTimeString(), '[fake-600D]', ...a);

function scene(w, h, label, t) {
  const x = w / 2 + Math.sin(t / 700) * w * 0.12, hue = Math.round((t / 40) % 360);
  const r = h * 0.2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue},70%,85%)"/><stop offset="1" stop-color="hsl(${(hue + 80) % 360},60%,78%)"/></linearGradient></defs>
<rect width="${w}" height="${h}" fill="url(#g)"/>
<circle cx="${x}" cy="${h * 0.42}" r="${r}" fill="#fff"/>
<circle cx="${x - r * 0.35}" cy="${h * 0.39}" r="${r * 0.1}" fill="#2B1F36"/><circle cx="${x + r * 0.35}" cy="${h * 0.39}" r="${r * 0.1}" fill="#2B1F36"/>
<path d="M ${x - r * 0.4} ${h * 0.47} Q ${x} ${h * 0.47 + r * 0.45} ${x + r * 0.4} ${h * 0.47}" stroke="#2B1F36" stroke-width="${r * 0.08}" fill="none" stroke-linecap="round"/>
<rect x="${x - r * 1.2}" y="${h * 0.66}" width="${r * 2.4}" height="${h * 0.4}" rx="${r * 0.5}" fill="#fff"/>
<text x="${w * 0.03}" y="${h * 0.08}" font-family="sans-serif" font-size="${h * 0.045}" fill="#2B1F36">SIMULATED EOS 600D · ${label}</text>
<text x="${w * 0.03}" y="${h * 0.96}" font-family="monospace" font-size="${h * 0.04}" fill="#2B1F36">${new Date(t).toISOString().slice(11, 23)}</text>
</svg>`;
}
const send = (res, code, body, type = 'text/html; charset=utf-8') => { res.writeHead(code, { 'Content-Type': type }); res.end(body); };

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), q = u.searchParams;
  if (u.pathname === '/_sim/unplug') { sim.connected = false; sim.liveview = false; log('camera unplugged'); return send(res, 200, 'ok'); }
  if (u.pathname === '/_sim/plug') { sim.connected = true; log('camera plugged in'); return send(res, 200, 'ok'); }
  if (u.pathname === '/_sim/slow') { sim.captureMs = +q.get('ms') || 900; return send(res, 200, 'ok'); }
  if (u.pathname === '/_sim/state') return send(res, 200, JSON.stringify(sim), 'application/json');

  if (u.pathname === '/liveview.jpg') {
    sim.lvRequests++;
    if (!sim.connected || !sim.liveview || sim.capturing) return send(res, 200, '');   // real app sends nothing
    return send(res, 200, scene(1056, 704, 'live view', Date.now()), 'image/svg+xml');
  }
  if (u.pathname.startsWith('/image/')) {
    const name = decodeURIComponent(u.pathname.slice(7));
    if (!sim.last || name !== sim.last) return send(res, 404, 'not in session');
    return send(res, 200, scene(5184, 3456, name, sim.lastAt), 'image/svg+xml');
  }
  if (u.pathname === '/') {
    if (q.get('CMD') === 'LiveViewWnd_Show') {
      if (sim.connected && !sim.liveview && !sim.lvStarting) sim.lvStarting = setTimeout(() => { sim.lvStarting = null; if (sim.connected) { sim.liveview = true; log('live view on'); } }, 600);
      return send(res, 200, '');
    }
    if (q.get('CMD') === 'LiveViewWnd_Hide') { sim.liveview = false; return send(res, 200, ''); }
    if (q.get('slc') === 'get' && q.get('param1') === 'lastcaptured') return send(res, 200, sim.capturing ? '-' : sim.last);
    if (q.get('slc') === 'capture') {
      if (!sim.connected) return send(res, 200, 'No camera is connected');
      if (sim.capturing) return send(res, 200, 'Device busy');
      sim.capturing = true; sim.liveview = false; sim.shots++;
      log(`shutter (${sim.captureMs} ms)`);
      setTimeout(() => { sim.capturing = false; sim.last = `IMG_${String(sim.counter++).padStart(4, '0')}.JPG`; sim.lastAt = Date.now(); log('saved', sim.last); }, sim.captureMs);
      return send(res, 200, 'OK');
    }
  }
  send(res, 404, 'not found');
}).listen(PORT, '127.0.0.1', () => log(`simulated digiCamControl web server on http://127.0.0.1:${PORT}`));
