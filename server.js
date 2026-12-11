// Selfie Booth — booth server (first slice of the "booth agent")
// - serves public/ (index.html for tablets, host.html for the camera host on this PC)
// - relays WebRTC signaling + capture requests between each tablet and the camera host
// - stores which camera belongs to which booth in booths.json
//
// Run:  npm install && npm start      then open http://localhost:8080/host.html on this PC
// Tablets: http://<this-pc-ip>:8080/?booth=1

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WebSocketServer } = require('ws');
const dslr = require('./dslr');

const PORT = process.env.PORT || 8080;
const PUB = path.join(__dirname, 'public');
const BOOTHS_FILE = path.join(__dirname, 'booths.json');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

const log = (...a) => console.log(new Date().toLocaleTimeString(), ...a);

let booths = { "1": null, "2": null, "3": null, "4": null, "5": null, "6": null };
try { booths = { ...booths, ...JSON.parse(fs.readFileSync(BOOTHS_FILE, 'utf8')) }; } catch { /* first run */ }

// ---- Payments (provider: mock) ----
// A payment is created by the kiosk over WebSocket; the QR on the kiosk encodes http://<host>/pay/<code>.
// The customer's phone opens that page (a mock e-wallet), taps "Bayar", and POST /api/pay/<code>/confirm
// marks it paid; the server then pushes `payment-paid` to the tablet that created it.
// For real QRIS, swap this block for a Midtrans/Xendit call (QR string from the gateway, webhook -> markPaid).
const PAY_TTL_MS = 120 * 1000;
const MERCHANT = process.env.MERCHANT_NAME || 'Selfie Booth';
const payments = new Map();      // code -> { code, booth, tabletId, amount, copies, status, createdAt, expiresAt }
const makeCode = () => { const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let c = ''; for (let i = 0; i < 6; i++) c += A[Math.floor(Math.random() * A.length)]; return payments.has(c) ? makeCode() : c; };
function markPaid(code, via) {
  const pmt = payments.get(code); if (!pmt || pmt.status !== 'pending') return pmt;
  pmt.status = 'paid'; pmt.paidAt = Date.now(); pmt.via = via;
  log(`payment ${code} paid via ${via} (booth ${pmt.booth}, Rp ${pmt.amount})`);
  send(tabletById(pmt.tabletId), { type: 'payment-paid', code, via });
  return pmt;
}
setInterval(() => { const now = Date.now(); for (const p of payments.values()) if (p.status === 'pending' && now > p.expiresAt) { p.status = 'expired'; send(tabletById(p.tabletId), { type: 'payment-expired', code: p.code }); } }, 1000);
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };

// ---- HTTP: static files + APIs ----
const server = http.createServer((req, res) => {
  let url = req.url.split('?')[0];
  if (url === '/') url = '/index.html';
  if (url === '/api/status') {
    return json(res, 200, { host: !!host, hostSince, booths, tablets: [...tablets.entries()].map(([ws, t]) => ({ id: ws.id, booth: t.booth, link: t.link || 'unknown', since: t.since })), payments: [...payments.values()].slice(-20) });
  }
  // DSLR via digiCamControl (dslr.js). Only the host page on this PC may use these: a tablet must never fire
  // the shutter directly, it goes through `capture` like every other camera.
  if (url.startsWith('/api/dslr/')) {
    const ip = req.socket.remoteAddress || '';
    if (!/^(127\.|::1$|::ffff:127\.)/.test(ip)) return json(res, 403, { error: 'DSLR API is for the host page on this PC only' });
    if (url === '/api/dslr/status') return dslr.status().then(s => json(res, 200, s));
    if (url === '/api/dslr/liveview.jpg') return dslr.liveFrame().then(f => {
      if (!f) { res.writeHead(503, { 'Cache-Control': 'no-store' }); return res.end(); }
      res.writeHead(200, { 'Content-Type': f.type, 'Cache-Control': 'no-store' }); res.end(f.buf);
    });
    if (url === '/api/dslr/capture' && req.method === 'POST') return dslr.capture().then(
      f => { res.writeHead(200, { 'Content-Type': f.type, 'Cache-Control': 'no-store', 'X-Dslr-File': encodeURIComponent(f.name), 'X-Dslr-Ms': String(f.ms) }); res.end(f.buf); },
      e => json(res, 502, { error: e.message }));
    return json(res, 404, { error: 'unknown DSLR endpoint' });
  }
  // phone opens the QR link -> mock e-wallet page
  let m = url.match(/^\/pay\/([A-Z0-9]{6})$/);
  if (m) url = '/pay.html';
  m = url.match(/^\/api\/pay\/([A-Z0-9]{6})(\/confirm)?$/);
  if (m) {
    const pmt = payments.get(m[1]);
    if (!pmt) return json(res, 404, { error: 'unknown code' });
    if (m[2] && req.method === 'POST') {
      if (pmt.status === 'expired') return json(res, 410, { error: 'expired', status: pmt.status });
      markPaid(pmt.code, 'qr-scan');
    }
    return json(res, 200, { code: pmt.code, merchant: MERCHANT, booth: pmt.booth, amount: pmt.amount, copies: pmt.copies, status: pmt.status, expiresAt: pmt.expiresAt });
  }
  const fp = path.join(PUB, path.normalize(url));
  if (!fp.startsWith(PUB)) { res.writeHead(403); return res.end(); }
  fs.readFile(fp, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.setHeader('Content-Type', MIME[path.extname(fp)] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store');
    res.end(data);
  });
});

// ---- WebSocket: one host, many tablets ----
const wss = new WebSocketServer({ server });
let host = null, hostSince = null; // the camera host page (host.html) on this PC
const tablets = new Map();       // ws -> { booth, link, since }
let nextId = 1;
const send = (ws, msg) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); };
const tabletById = id => [...tablets.keys()].find(t => t.id === id);

// Heartbeat: every HB_MS the server pings each socket (browsers answer pong automatically) and also sends an
// app-level `hb` message, which the pages use as a watchdog so a dead Wi-Fi link is noticed within ~15 s
// instead of sitting half-open for minutes.
const HB_MS = 5000;
setInterval(() => {
  wss.clients.forEach(c => {
    if (c.alive === false) { log(`#${c.id} (${c.isHost ? 'host' : 'tablet ' + (c.booth || '?')}) heartbeat lost, dropping`); return c.terminate(); }
    c.alive = false; c.ping(); send(c, { type: 'hb', t: Date.now() });
  });
}, HB_MS);

wss.on('connection', (ws, req) => {
  ws.id = nextId++; ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('message', raw => {
    ws.alive = true;
    let m; try { m = JSON.parse(raw); } catch { return; }
    switch (m.type) {
      case 'host-hello': {
        const prev = host; host = ws; hostSince = Date.now(); ws.isHost = true;
        if (prev && prev !== ws) { log('camera host replaced (old page closed or reloaded)'); prev.terminate(); }
        log('camera host connected from', req.socket.remoteAddress);
        send(ws, { type: 'booths', booths });
        // tell every tablet the host is back, then re-introduce each tablet so the host re-offers its stream
        for (const [t, info] of tablets) { send(t, { type: 'host-online' }); send(host, { type: 'tablet-joined', tabletId: t.id, booth: info.booth, link: info.link }); }
        break;
      }

      case 'set-booths':                       // host saved a new booth -> camera map
        booths = m.booths;
        fs.writeFileSync(BOOTHS_FILE, JSON.stringify(booths, null, 2));
        log('booth map saved:', JSON.stringify(booths));
        wss.clients.forEach(c => send(c, { type: 'booths', booths }));
        break;

      case 'tablet-hello':
        tablets.set(ws, { booth: String(m.booth), link: 'connecting', since: Date.now() }); ws.booth = String(m.booth);
        log(`tablet #${ws.id} joined booth ${ws.booth} from ${req.socket.remoteAddress}`);
        send(ws, { type: 'hello-ok', tabletId: ws.id, host: !!host });
        if (host) send(host, { type: 'tablet-joined', tabletId: ws.id, booth: ws.booth });
        else send(ws, { type: 'no-host' });
        break;

      case 'link': {                            // tablet reports its camera-link state for the host's status board
        const info = tablets.get(ws); if (info) info.link = m.state;
        m.tabletId = ws.id; m.booth = ws.booth; send(host, m);
        break;
      }

      // host -> one tablet
      case 'offer': case 'ice-host': case 'capture-result': case 'no-camera':
        send(tabletById(m.tabletId), m);
        break;

      // tablet -> server: payments
      case 'payment-create': {
        const code = makeCode(); const now = Date.now();
        const pmt = { code, booth: ws.booth, tabletId: ws.id, amount: +m.amount || 0, copies: +m.copies || 1, status: 'pending', createdAt: now, expiresAt: now + PAY_TTL_MS };
        payments.set(code, pmt);
        // build the URL from the host the tablet used, so the phone reaches the same address
        const origin = `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers.host}`;
        send(ws, { type: 'payment-created', code, url: `${origin}/pay/${code}`, amount: pmt.amount, expiresAt: pmt.expiresAt });
        log(`payment ${code} created: booth ${pmt.booth}, ${pmt.copies} copies, Rp ${pmt.amount}`);
        break;
      }
      case 'payment-mark-paid':                 // staff/cashier fallback from the kiosk
        markPaid(m.code, 'cashier'); break;
      case 'payment-cancel': {
        const pmt = payments.get(m.code); if (pmt && pmt.status === 'pending') { pmt.status = 'cancelled'; log(`payment ${m.code} cancelled`); } break;
      }

      // tablet -> host  (`reoffer`: tablet's peer connection failed, asks the host for a fresh offer)
      case 'answer': case 'ice-tablet': case 'capture': case 'reoffer':
        m.tabletId = ws.id; m.booth = ws.booth;
        if (host) send(host, m); else send(ws, { type: 'no-host' });
        break;
    }
  });
  ws.on('close', () => {
    if (ws.isHost && host === ws) { host = null; hostSince = null; log('camera host disconnected'); tablets.forEach((_, t) => send(t, { type: 'no-host' })); }
    if (tablets.has(ws)) { tablets.delete(ws); log(`tablet #${ws.id} left`); send(host, { type: 'tablet-left', tabletId: ws.id }); }
  });
});

server.listen(PORT, () => {
  const ips = Object.values(os.networkInterfaces()).flat().filter(i => i.family === 'IPv4' && !i.internal).map(i => i.address);
  log(`Selfie Booth server on port ${PORT}`);
  log(`  camera host (this PC):  http://localhost:${PORT}/host.html`);
  log(`  DSLR (digiCamControl):  ${dslr.DIGICAM_URL}  (set DIGICAM_URL to change)`);
  ips.forEach(ip => log(`  tablets:                http://${ip}:${PORT}/?booth=1  (…booth=6)`));
});
