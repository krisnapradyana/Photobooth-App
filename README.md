# Selfie Booth — Kiosk mockup + booth server

Kiosk UI for the photobooth flow, plus the first slice of the booth server: the PC captures its webcams
and streams each one to the tablet of a specific booth over WebRTC. One PC, up to six cameras, six tablets.

    Photobooth-App/
    ├─ server.js          Node server: static files, WebRTC signaling relay, booth→camera map
    ├─ booths.json        which camera belongs to which booth (saved from host.html)
    ├─ package.json       one dependency: ws
    └─ public/
       ├─ index.html      kiosk app for the tablets  →  http://<pc-ip>:8080/?booth=1
       ├─ host.html       camera host, runs on the PC →  http://localhost:8080/host.html
       ├─ pay.html        mock e-wallet page the customer's phone opens from the payment QR
       └─ vendor/qrcode.js  QR encoder (qrcode-generator, MIT) — real, scannable QR codes, offline

## Why a "host" page

A browser on the tablet can only open cameras plugged into the tablet itself. So the PC does the capturing:
`host.html` opens the webcams with `getUserMedia`, and for each tablet that joins a booth it creates a
WebRTC peer connection and streams that booth's camera. When the kiosk fires the shutter, it asks the host
for a full-resolution still (JPEG from the camera's native frame, e.g. 1920×1080) rather than grabbing a
compressed frame from the stream. `server.js` only relays the signaling messages; video goes PC → tablet
directly over the LAN. Later, the DSLR replaces `getUserMedia` inside the host; the tablet side does not change.

    tablet (index.html?booth=1) ──WebSocket──▶ server.js ◀──WebSocket── host.html (PC, cameras 1..6)
              ▲                                                             │
              └──────────────── WebRTC video, booth 1 camera ───────────────┘

## Setup (Windows PC)

1. Install Node.js 20+ (https://nodejs.org).
2. In this folder:

        npm install
        npm start

   The console prints the URLs, including your PC's LAN IP.
3. On the PC, open **http://localhost:8080/host.html** in Chrome or Edge. Click **Enable cameras**, allow
   access, pick a camera for each booth, click **Save booth map**. Keep this tab open.
4. On each tablet (same Wi-Fi), open **http://<pc-ip>:8080/?booth=N** (N = 1–6). The badge at the bottom
   left says "Booth N · server camera connected" once the stream is up.
5. Windows Firewall will ask to allow Node on first run — allow it on private networks. If the tablet cannot
   load the page, that is almost always the firewall.

Quick single-PC demo without the server: open `public/index.html` directly; it falls back to the PC's own
webcam. If no camera is available at all, a placeholder face keeps the flow running.

### Tablet browsers

Chrome/Edge (Windows, Android) and Chrome on iPad all play WebRTC over plain `http://` on a LAN.
Safari on iPad may insist on HTTPS; if so, create a local certificate with `mkcert` and run the server
behind it, or simply use Chrome on the iPad. The host page must run on `localhost` (it does) or HTTPS
because `getUserMedia` requires a secure context.

### Six cameras on one PC

- Spread cameras across separate USB controllers (motherboard rear ports + a PCIe USB card), not one hub:
  six 1080p streams saturate a single USB 3 controller.
- Windows shows identical camera models with identical labels ("USB Camera"); assign them one at a time
  and check the live tile, or use different models per booth (the DSLRs will have distinct names later).
- The host opens cameras at 1920×1080 @ 30 fps; lower `width/height` in `openAssigned()` if the PC struggles.

## QRIS payment (mock)

Payment sits right after "how many prints", before the frame. The flow is the real one; only the money is fake.

1. Kiosk asks the server to create a payment (amount = copies × price). The server answers with a 6-char
   code and the URL `http://<pc-ip>:8080/pay/<code>`, which the kiosk renders as a scannable QR with a
   2-minute countdown.
2. The customer scans with any phone camera. The link opens `pay.html`: a mock e-wallet showing merchant,
   booth, amount and a **Bayar** button. No app, no account, nothing charged.
3. Tapping Bayar calls `POST /api/pay/<code>/confirm`; the server marks it paid and pushes `payment-paid`
   to the tablet that created it. The kiosk shows the green tick and moves on to frame selection.
4. Fallbacks so a demo never stalls: **Bayar di kasir** (PIN 1234) on the payment screen marks it paid as
   "cashier"; a presenter with a keyboard can press **P**. If the page is opened without the server
   (`file://`), the QR is a placeholder and only the fallbacks work.

For the demo the phone must reach the PC, so **open the tablet page via the PC's LAN IP, not localhost**
(the QR link reuses whatever address the tablet used), and put the phone on the same Wi-Fi. Safest at a
client visit: share a hotspot from your laptop and join both the tablet and the phone to it.

Going real: keep the screen, swap the provider. A Midtrans or Xendit sandbox returns a dynamic QRIS string
per transaction — put it in the `qrText` field of `payment-created` (the kiosk already prefers `qrText`
over `url`), and let the gateway's webhook call `markPaid(code, 'qris')` in `server.js`. The customer's
own bank app then replaces `pay.html`.

## Flow changes in this version

- **Tap before the timer.** On the shoot screen the countdown never starts on its own: the user taps the
  live view to start. By default one tap starts the whole sequence (Korean-booth style); the staff menu has
  "Tap before every shot" to require a tap for each photo.
- Capture is asynchronous: the shutter asks the host for the still, falls back to a frame from the live
  stream if the host does not answer within 1.5 s, and to the placeholder if there is no camera.

## Kiosk controls

- Staff menu: tap the top-left corner 5× on the splash screen, PIN **1234** (or press **S** with a keyboard).
  Toggles: screen timers, camera, tap-before-every-shot, price; test print and reprint download a PNG.
- Payment screen: **Bayar di kasir** + PIN marks the session paid; key **P** does the same for presenters.
- Language toggle ID/EN on the splash screen. Press **F11** for full-screen.

## Where things live in `public/index.html`

- `FILTERS`, `LAYOUTS`, `THEMES`, `FRAMES` — filters and frame templates as data; `renderComposite()` draws
  every preview and the print file; `printSheet()` places two strips on a 4×6 sheet.
- `connectHost()` / `requestHostCapture()` — the tablet side of the camera link.
- `enterPay()` / `onPaymentCreated()` / `onPaid()` / `drawPayQr()` — the payment screen; `payment-*` messages in `server.js`.
- `DUR` — per-screen timer durations; `I18N` — copy in both languages.

## Next steps toward the real booth

1. Replace `getUserMedia` in `host.html` with DSLR live view + capture (Canon EDSDK / gphoto2 behind a small
   local service); keep the same `offer / capture / capture-result` messages.
2. Send the final composite to the printer hot folder from `server.js` instead of downloading a PNG.
3. Persist sessions and payments in SQLite on the server; add the real soft-copy download page (`/p/<code>`)
   and encode it with the same QR encoder now used for payment.
5. Real QRIS via Midtrans/Xendit sandbox behind the existing `payment-*` messages (see above).
4. Move `FRAMES` to JSON served by the server so designers add frames without touching code.
