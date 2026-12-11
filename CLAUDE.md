# Photobooth-App — project brief for Claude Code

Owner: Krisna (interactive engineer / contractor). Working folder: `E:\Hobby Project\Photobooth-App`.
This file is the handoff from the planning conversation. Read it fully before changing code.

## What this is

A Korean-style self-service photobooth (reference: Selfie Time, Life4Cuts, Photoism). A tablet in each
booth runs a kiosk web app; a single PC ("host") owns the cameras and, later, the printers. Current stage:
a working UI mockup for pitching to client candidates, plus the first real piece of infrastructure —
the PC streams its webcams to booth tablets over WebRTC.

Full plan and stack (read for anything not covered here):
- English: https://claude.ai/code/artifact/8e2f71e4-b859-4ea1-82a2-fd8ca2420dbb
- Indonesian: https://claude.ai/code/artifact/8b163073-fea2-4e72-8955-d3f716779220

## Repo layout

    server.js          Node 20+, dependency: ws. Serves public/, relays WebRTC signaling and capture
                       requests between tablets and the host page, persists booth→camera map in booths.json.
    dslr.js            DSLR driver (Canon EOS 600D) over digiCamControl's web server (DIGICAM_URL, default :5513).
                       server.js exposes it as /api/dslr/{status,liveview.jpg,capture} — loopback only (403 from LAN).
    booths.json        { "1": <deviceId|"dslr"|null>, …, "6": … } — written by host.html via the server.
    public/index.html  Kiosk app (single file, vanilla JS, no build step). Opened by tablets as /?booth=N.
    public/host.html   Camera host. Runs in Chrome/Edge on the PC at http://localhost:8080/host.html.
    public/pay.html    Mock e-wallet page opened by the customer's phone from the payment QR (/pay/<code>).
    public/vendor/qrcode.js  qrcode-generator (MIT). Global `qrcode(typeNumber, ecl)`; used for real QR codes.
    test/camera-link.py  Headless Playwright check of the camera link (host reload, server restart, unplug,
                       drop mid-shoot). Run it after touching server.js / host.html / connectHost().
                       Needs `pip install playwright` — not installed on the dev PC as of v0.4.
    test/fake-digicam.js  Simulated digiCamControl + 600D (`npm run fake-camera`, port 5513) with the real app's
                       quirks; /_sim/unplug|plug|slow?ms= hooks. test/dslr-driver.js (`npm run test:dslr`)
                       checks dslr.js against it, plain Node.
    README.md          Setup/run instructions for humans — keep it in sync with behaviour changes.

Run: `npm install && npm start` → http://localhost:8080. Host page must stay open while booths are in use.

## Architecture (current)

    tablet (index.html?booth=N) ──WS──▶ server.js ◀──WS── host.html (PC, cameras 1..6)
            ▲                                                  │
            └──────── WebRTC video for booth N's camera ───────┘

- Tablet browsers cannot see the PC's cameras; the host page opens them with getUserMedia and streams one
  per tablet. `server.js` only relays messages; media goes PC → tablet directly on the LAN (no STUN/TURN).
- Message types: `host-hello`, `tablet-hello{booth}` → `hello-ok{tabletId,host}`, `booths`, `set-booths`,
  `tablet-joined{tabletId,booth,link?}/tablet-left`, `host-online`, `offer`, `answer`, `ice-host`, `ice-tablet`,
  `reoffer` (tablet → host: my peer connection died, send a new offer), `link{state}` (tablet → host: status
  board), `capture{reqId}`, `capture-result{reqId,image}`, `no-host`, `no-camera`, `hb` (server → all, every 5 s).
- Link hardening (v0.3): server pings every 5 s and drops silent sockets; pages have a 15 s watchdog and
  reconnect with 1 s → 10 s backoff. Host reload: server re-sends `host-online` + `tablet-joined` for every
  tablet, host re-opens cameras from `booths.json` and re-offers. Camera `ended` → `no-camera` to that booth,
  retry every 8 s + on `devicechange`; if the deviceId changed, re-link by remembered label (localStorage
  `boothLabels`) and save. Tablet `cam.state` ∈ offline · no-host · connecting · live · no-camera, shown in the
  corner badge (dot colour) and staff menu, reported to the host via `link`. Shoot screen pauses on a drop
  ("Reconnecting camera…", `waitForLink`, 20 s cap, then falls back for the rest of that sequence).
- Payment messages (tablet↔server): `payment-create{amount,copies}` → `payment-created{code,url,qrText?,
  amount,expiresAt}`; `payment-paid{code,via}`; `payment-expired{code}`; `payment-mark-paid{code}` (staff);
  `payment-cancel{code}`. HTTP: `GET /pay/<code>` (pay.html), `GET /api/pay/<code>`, `POST /api/pay/<code>/confirm`.
  Provider is `mock` today; real QRIS = gateway string in `qrText` + webhook → `markPaid(code,'qris')`.
  Payment URL is built from the tablet's `Host` header so the phone reaches the same address.
- Shutter: tablet sends `capture{reqId}`; host draws the camera's native frame (e.g. 1920×1080) to a canvas and
  returns a JPEG data URL. Tablet falls back to a frame of the live stream after 10 s (was 3 s; raised for the
  DSLR), then to a placeholder. `reqId` stops a late reply from landing on the next shot; the source is logged
  per shot (`shot.source`). If a shot comes back as the placeholder after the tablet has been live (camera
  dropped during that shot), the shoot loop retakes it once the link is back, without a new tap (`redo`).
- DSLR (v0.4): booth value `"dslr"` in booths.json. host.html polls /api/dslr/liveview.jpg into a 1056×704
  canvas → `captureStream(30)` → same WebRTC path as a webcam (one shared stream; one DSLR per PC because
  digiCamControl's live view follows its selected camera). Shutter: POST /api/dslr/capture → dslr.js fires
  `slc=capture`, polls `lastcaptured` (`-` while transferring) up to 9 s, downloads `/image/<name>`; host scales
  to 2400 px long edge for `capture-result`. Camera lost = no frame for 5 s outside a capture, or a failed shot
  with no fresh frame → `no-camera` to the booth's tablets; back on the first frame → re-offer. No new message
  types. Not yet verified on the real camera (it was on order when this was written).
- Framing: viewfinder is an exact 3:2 crop matching capture (the arch mask was dropped from the viewfinder);
  shot strip and pick tiles are 3:2; pick tiles are numbered (#n) with frame-position badges on placed ones;
  Selesai/retake buttons are anchored; the printer status label lives in the staff menu.
- If `index.html` is opened as a plain file (no server), it uses the device's own webcam (`REMOTE=false`).
- The host page is the seed of the "booth agent" from the plan: an agent here means a local background
  program that drives hardware (camera, printer) on behalf of the tablet — NOT an AI agent.

## Kiosk flow (public/index.html)

Splash → Instructions (5 horizontal cards, 30 s) → Copies 1–4 (20 s) → Pay (QRIS QR, 120 s; cashier
fallback via PIN, key P for presenters) → Frame (3/4/6/8 photos, 45 s)
→ Filter (5 presets, live preview, 20 s) → Shoot (tap to start; 3-2-1; shoots slots+2)
→ Pick shots (tap photo, tap slot to swap; one retake; 45 s) → Review (change filter, 15 s auto-print)
→ Print + QR (20 s) → Splash. Plus Staff menu (5 taps top-left on splash, PIN 1234, or key `S`) and Error.

Design decisions already made — do not undo without asking:
- Filter is chosen BEFORE shooting, one filter for the whole strip (kills the post-capture queue problem).
- "Number of prints" = copies of one composite (1–4), not extra photos. One strip sheet = two 2×6 strips.
- Every screen after Splash has a countdown with a valid default and auto-advances; timers are enforced.
- The shoot countdown never starts by itself: user taps first. Default one tap starts the sequence;
  staff toggle `tapEveryShot` requires a tap per photo.
- Preview is mirrored (CSS `scaleX(-1)`); captures are NOT mirrored so prints read correctly.
  OPEN QUESTION: whether prints should be mirrored too (some Korean booths do). Decide before hot-folder printing.
- Payment happens right after Copies, before shooting (pay before you shoot; Korean-booth convention).
  Expiry goes to the Error screen with a Back button. Review shows a "Lunas · QRIS/kasir" line.
- Frames are data: `LAYOUTS` (slot rects at 300 dpi: strips 600×1800, cards 1200×1800), `THEMES`, `FRAMES`.
  `renderComposite(frame, shots, filterId)` is the single renderer for thumbnails, preview, review and print.
  `printSheet()` puts two identical strips on a 4×6 with a cut line. `FILTERS` are CSS filter strings used
  identically in live preview (`style.filter`) and compositing (`ctx.filter`).
- Copy is bilingual via `I18N` (id/en); Indonesian is primary. Plain verbs, sentence case, no emoji.

Visual identity: pastel Korean-booth look — cream #FFF7F2, blush #FFD6E0, lavender #C9B8F5, mint #7FD1C0,
butter #FFE29A, ink #2B1F36; Fredoka typeface; marquee bulbs across the top, pink tile band at the bottom,
arch-shaped live view. Stage is a fixed 1280×800 kiosk scaled to the viewport. Keep this; don't drift to
generic dashboard styling.

## Conventions

- Keep the kiosk a single self-contained HTML file with no build step until there is a real reason not to.
- Vanilla JS, no frameworks in the kiosk or host page. Server stays plain Node + `ws`.
- Test the flow headlessly when you change it: Chromium with `--use-fake-ui-for-media-stream
  --use-fake-device-for-media-stream`, host page + tablet page in one context (this was done with Playwright).
- Update README.md whenever setup or behaviour changes. Update this file when architecture decisions change.
- Ask before adding dependencies, changing message types, or changing the screen order/timers.

## Known gaps / open items

- QR on the print screen is still an illustrative pattern; switch it to `qrcode.js` once `/p/<code>` exists.
- Payments live in memory (`payments` Map in server.js); move to SQLite with sessions.
- "Print" downloads a PNG; real printing = write JPEG to DNP hot folder (Windows) from the server.
- Google Fonts (Fredoka) needs internet; falls back to a system font offline. Consider self-hosting the font.
- iPad Safari may require HTTPS for WebRTC on a LAN http address; Chrome on iPad works. `mkcert` is the fallback.
- Identical webcam models show identical labels in Windows; the host page assigns by deviceId, verify by tile.
- Six 1080p cameras need separate USB controllers, not one hub.

## Next steps (in order)

1. ~~Harden the camera link~~ — done in v0.3 (see Architecture). Remaining: nothing blocking; DSLR later.
2. Sessions: SQLite on the server (`session` state machine: idle→configuring→shooting→picking→reviewing→
   printing→done|failed), so a tablet crash or power cut can resume/reprint from the staff menu.
3. Printing: server writes `print.jpg` per copy into a configurable hot folder; staff Reprint uses the DB.
4. Frames as JSON files under `public/frames/` served by the server; host/admin page to enable/disable.
5. Real QR + download page (`/p/<code>`), 7-day expiry.
6. Real QRIS: Midtrans/Xendit sandbox provider behind the existing `payment-*` messages.
7. DSLR: first slice done in v0.4 (EOS 600D via digiCamControl, simulator-tested). Remaining: verify on the
   real 600D (error replies, live-view fps, transfer time), and an own EDSDK service for several DSLRs per PC.
   The kiosk still draws every shot into a 1080×720 canvas (`capture()`), so DSLR resolution is mostly lost
   before compositing — raise that before relying on DSLR print quality.
