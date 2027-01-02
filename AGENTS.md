# Agent handoff

Read this before changing the project. The user-facing commands are in [README.md](README.md), the explanation for readers is in [docs/how-it-works.md](docs/how-it-works.md), and the checks with their latest numbers are in [docs/verification.md](docs/verification.md).

## Objective

WWIT ("Whose World Is This?") is a static, browser-local, two-deck party mixer, formerly named Tandem. Preserve a working manual mixer and Auto mix before adding source types or analysis features. Do not substitute simulated playback, waveforms, BPM readings, meters, or synchronization for real behavior.

A normal page starts with one track in the queue, Nas's "The World Is Yours" (`e5PnuIRnJW8`), so the first thing a new visitor can do is load a real YouTube track. A page opened with `?acquire=<mode>` starts with an empty queue, because the checks address queue rows by position and the fake engine could only invent metadata for that video. `YouTubeTrack.label` is shown until real metadata arrives.

YouTube audio is acquired inside the browser with the embedded yt-dlp WASM engine and a CORS relay the user configures. Acquired audio runs through the same sample-accurate DSP as local files. The official visible embed is the fallback when acquisition fails, never a hidden second player.

## Ground rules

- Do not upload local audio or add an account, database, telemetry system, or required backend.
- Acquire YouTube audio only through the embedded engine and a relay: the one the visitor chose, the one the website runs, or or the project's own relay on Cloudflare Workers, which is the default when nothing else is set (`DEFAULT_RELAY_URL` in `src/audio/relayConfig.ts`). Do not add a relay run by a third party, a scraper, or a server of our own beyond that relay, and do not implement ad-blocking circumvention.
- The relay forwards to a fixed allowlist of YouTube hosts. Keep it a separate, optional component; the application itself stays static.
- A relay access key is a secret. Never log it, never place it in an error message, a status line, or a URL.
- Keep embed playback in the official visible iframe. Do not hide the player to simulate an audio-only source, and do not bypass embed restrictions for playback.
- Do not claim waveform, automatic BPM, EQ, key lock, metering, or sample-accurate phase sync for a YouTube embed. Those claims are true only for acquired audio.
- Process only media the user is authorized to acquire and use.
- Never commit recordings, cookies, browser profiles, tokens, credentials, or local environment files.
- Do not copy Cold Cut code or model data without a separate license review. Architecture can be studied independently.
- Keep the project static unless a requirement genuinely cannot be implemented in the browser.

## Commands

```sh
npm ci
npm run dev                 # development on port 3000, with Pyodide and a relay mounted
npm run lint
npm test                    # build, local production preview, five Chromium checks
npm audit --omit=dev
npm run relay               # standalone relay on 127.0.0.1:8787
npm run verify:audio        # the engine's output samples, in Chromium
npm run verify:firefox      # the system Firefox through WebDriver BiDi; LIVE=1 adds a real video
node scripts/verify-connector-firefox.mjs  # the connector's Firefox path in the system Firefox; skips without Firefox
npm run verify:standalone   # the Node relay with no Cloudflare Worker, with and without TLS
npm run verify:live         # real YouTube through the engine; needs the network, not part of npm test
npm run verify:session      # the seeded video with a signed-in cookies.txt, or SESSION=none without one; writes tmp/session-check.json
npm run deploy:static -- <dir>  # build and copy dist/ into a static host's folder, with release.json
npm run deploy:relay        # publish the project's relay to Cloudflare Workers; needs a wrangler login
npm run serve:static -- <website root> [port]  # serve a website folder the way its Netlify configuration does
```

`npm test` runs `scripts/verify-ui.mjs`, `verify-drag.mjs`, `verify-relay.mjs`, `verify-acquisition.mjs`, and `verify-playback.mjs` against one preview. For a hosted or separately started deployment:

```sh
TARGET_URL=https://example.test npm run verify:ui
```

`scripts/ui-review.mjs` photographs ten states at seven widths and measures overlaps, cut text, small targets, overflow, and what the fixed crossfader bar covers; `scripts/ui-review-summary.mjs` groups the findings (see docs/verification.md). `SEED_RELAY=<address>` saves that relay in the page before every check, which a hosted deployment needs because it has no relay of its own. `BROWSER=chromium|brave|firefox` runs a browser check on that engine (`firefox` is Playwright's own Gecko build; `HEADED=1` opens a window). `BROWSER_PATH` and `CHROMIUM_PATH` override the executable. `UI_RESULTS_DIR` changes the report directory. `PREVIEW_PORT` changes the port that `npm test` and the scripts that start their own preview use. `CONNECTOR_DIR` names the folder of the unpacked WWIT Connector for the extension half of the acquisition check (by default the one next to the `tandem` folder); without it that half is recorded as skipped. A script started directly reads `TARGET_URL` and otherwise expects a preview on `http://127.0.0.1:4173`. `YOUTUBE_URL` picks the video for `verify:live`. On a shared machine, set `PREVIEW_PORT`; the preview now checks that the port answers with this app before a check uses it.

CI runs lint, the browser checks, and the production dependency audit on Node 20. Do not make CI weaker to conceal a failure.

## Handoff verification

The last complete round passed on Node.js 26.13.1 with `npm run lint`, `npm audit --omit=dev`, and the checks below. The numbers and their limits are in [docs/verification.md](docs/verification.md).

- Chromium 156: `npm test` passes 87 UI, 107 drag, 37 relay, 242 acquisition (18 scenarios, the WWIT Connector scenario included, with automatic adoption at page start and the page side of its Firefox path), and 28 playback segments; `npm run verify:audio` passes. Brave 159 passed the round before the connector scenario, with 206 acquisition checks, and has not been rerun since.
- Playwright's Firefox 162: the UI, relay, and acquisition checks pass; the playback check fails its last reading, the audio-thread round trip (median 9 ms, up to 50 ms while a track installs, limit 20 ms). The reading is the same with a window and the real audio server.
- The system Firefox 153.9.0 through WebDriver BiDi: mount, demo playback, three layouts, and with `LIVE=1` a real 213 s video, ready in 11.7 s. `node scripts/verify-connector-firefox.mjs` passes there: the dialog finds the connector through the page's own window and reports that the browser holds no YouTube cookies.
- `npm run verify:standalone`: 50 checks in five scenarios pass without Cloudflare.
- `npm run verify:live` in Chromium: ready in 12.0 s, 114 BPM at 0.91 confidence, no browser errors. Deck A kept 17 ms frame gaps during the download. When the track moved into the engine, one main-thread task of 85 ms stalled the page's frames; the audio thread stayed under 2 ms.

Not verified: Safari, iOS, and Android; a deployed Cloudflare Worker; the relay behind TLS on another machine; whether the Firefox audio-thread reading is a stall a listener would hear.

## Architecture

- `src/hooks/usePartyMixer.ts` owns deck state, queue state, tempo decisions, YouTube handles, transitions, and Auto mix. It is the single writer. It creates the track loader and picks the real or fake acquisition from the URL. `pendingSeeks` stops the 100 ms position sampler from pulling a deck back to the engine's stale position while a seek is still queued; `seekDeckBy` steps repeated arrow presses from the recorded position.
- `src/audio/types.ts` defines `LibraryTrack` as a discriminated union (`local`, `demo`, `youtube`) and `DeckPlayback` as the state that selects a transport: `empty`, `loading`, `buffer`, `embed`, or `failed`. Only `buffer` has samples in the engine. `isBufferDeck`, `isEmbedDeck`, and `isPlayable` are type guards; branch on those, never on `track.kind`. Embed playback carries `ready`, deck state carries `ended`, and `readyForMix` gates automatic transitions.
- `src/audio/trackLoader.ts` is the one preparation path. It returns a buffer with peaks, or an embed fallback with the reason, and rejects with an `AbortError` when cancelled.
- `src/audio/youtubeAcquisition.ts` queues jobs behind one runtime per relay, arms a watchdog for each phase, tears down a hung runtime, and turns every failure into a `UserError` with a safe message.
- `src/audio/ytDlpRuntime.ts` adapts `@project516/yt-dlp-wasm`: lazy import, self-hosted Pyodide, no ffmpeg, metadata parsing. It records the worker the library constructs, by wrapping `globalThis.Worker` for the duration of the call, so a start that never finishes can be ended: the worker is terminated and an `error` event makes the library reject its boot request. Each acquisition slot passes an `AbortSignal`; a start nobody waits on (`warm()`) is bounded at 65 s.
- `src/audio/relayConfig.ts` resolves, validates, stores, and probes the relay. The key never leaves this module in a message.
- `src/audio/youtubeSession.ts` reads, judges, and stores the YouTube session (`YouTubeSession` in `types.ts`: the Netscape cookies.txt text, its name, the time it was added, and its `source`, `file` or `extension`). A file is kept in storage; a session from the extension is kept in memory only, is never written to `localStorage`, and is read again from the extension before each acquisition (`refreshExtensionSession` in `usePartyMixer.ts`), with a new `addedAt` so the engine starts afresh. When the extension cannot be reached, the last answer is kept and marked `stale`, and the dialog says so. `src/audio/youtubeConnector.ts` reaches the extension on two paths and remembers the one that answered: in Chromium it addresses the extension by its pinned ID through `chrome.runtime.sendMessage`; in Firefox, which gives a page no such object, it posts `{ type: 'wwit-youtube-cookies', version: 1, requestId }` to its own window every 250 ms for two seconds with a fresh `requestId`, and accepts only an answer from `window` whose `requestId` is one it sent, because the extension's content script there (`relay.js` in the connector) is placed when the page has finished loading. The protocol is in `docs/bridge-protocol.md` of the connector. Either answer goes through the same validation and the same `parseYouTubeSession` gate as a file. A file is accepted when it starts with the Netscape header and holds a cookie for `youtube.com`; it is signed in when `LOGIN_INFO` and a SAPISID-family cookie are present, and a file without them is accepted with a warning. The runtime factory takes the session and the adapter hands its text to the engine as `cookies`; the acquisition keys its engine on the relay and the session's `addedAt`, so a new or removed session starts a fresh engine, and a job keeps the session it started with. Cookie values are never logged, and `window.__wwitTest()` reports only `session: { loaded, signedIn, count }`.
- `src/audio/acquireFake.ts` is the lazy fake engine behind `?acquire=<mode>`: `ok`, `slow`, `timeout`, `fail:unavailable`, `fail:download`, `fail:relay`, `fail:relay-missing`, `fail:decode`. A normal page never fetches it.
- `src/audio/engine.ts` owns Web Audio and Signalsmith Stretch. The graph is stretch, three EQ bands, high-pass, low-pass, trim, channel level, crossfade gain, a per-deck gate, analyser, master, limiter. The gate closes over 20 ms before a pause, because the stretcher keeps about 126 ms of sound after a stop and then cuts it. The constructor takes an optional context, which the sample-level checks use to render offline. `decode` takes a `Blob` or `ArrayBuffer`. A per-deck promise chain serializes transport operations.
- `src/audio/analysis.worker.ts` estimates BPM and beat offset away from the UI thread. `src/audio/analysis.ts` owns the worker singleton.
- `src/audio/demo.ts` creates original stereo AudioBuffers and derives waveform peaks from samples.
- `src/audio/youtube.ts` loads the official API, parses URLs, and maps player errors. `src/components/YouTubeDeck.tsx` wraps the iframe player, and every player operation stays guarded by its readiness flag.
- `server/relay.mjs` is a Web-standard handler. `server/node.mjs` adapts it to Node and to Vite's dev and preview servers. `server/worker.mjs` is the Cloudflare Workers entry.
- `audio-checks.html` and `src/audio-checks/main.ts` are a second Vite entry that renders the engine offline and measures its output; the normal page never fetches it and the service worker does not keep it. `scripts/audio-checks.mjs` judges the numbers.
- `scripts/lib.mjs` holds the fixtures, the iframe stub, report writers, the preview lifecycle, `launchBrowser()`, and the audio-thread probe. `scripts/bidi.mjs` is a WebDriver BiDi client with no dependencies for the system Firefox. `scripts/render-brand.mjs` renders the PNG icons and the social card from the SVGs in `public/brand/`, and `scripts/capture-screenshots.mjs` produces the README screenshots.

A queue row can be dragged onto a deck with a mouse or a finger, without aiming. `src/hooks/useTrackDrag.ts` holds a three-phase state (`idle`, `pressed`, `dragging`) and never calls the mixer: `QueuePanel` forwards a press on a row's handle (`.queue-drag-handle`, the wrapper around the index, the icon and the title; the A, B and remove buttons sit outside it) to `begin(track, event)`, and a release with a target calls the hook's `onDrop`, which `App` turns into `mixer.loadTrack`, a closed queue, and below 1024 pixels a switch of the visible deck. `resolveTarget(x, y, width, height, cancelBand)` in `src/components/dragTarget.ts` is the one rule: the left half of the viewport below the header is deck A, the right half is deck B, the strip as tall as `.topbar` and anything outside the viewport cancel. A mouse lifts a row after 6 pixels; a finger after 12 pixels of sideways travel or a 300 ms hold with less than 8 pixels of travel, so a vertical swipe keeps scrolling the list (`touch-action: pan-y`), and once a row is lifted a non-passive `touchmove` listener stops the page from scrolling the drag away. While dragging, the panel keeps its class `is-dragging` (the closed transform, `pointer-events: none`), so it stays mounted and keeps the focus trap and the pressed row, and `src/components/TrackDragOverlay.tsx` draws the two deck-coloured halves, the labelled cancel strip, one line in the hovered half saying what a release does, a chip with the title 40 pixels above the pointer, and a live region that names the deck; it is portaled to `document.body`, takes no pointer, and holds nothing focusable. Escape is handled in the capture phase on the pressed handle and stopped, so the queue's own Escape listener does not close the queue; `pointercancel`, lost pointer capture, the window losing focus, and a resize or orientation change cancel as well. `scripts/verify-drag.mjs` proves all of it on the production preview.

`src/components/StatusLine.tsx` is the one place a notice appears: `notify(text, kind)` in `usePartyMixer.ts` replaces the previous notice, and it clears six seconds after the last one. The header's centre slot shows it from 1024 pixels; below that it is the top line of the fixed crossfader bar (`.crossfader-control` of the compact mixer), whose height is reserved by `--bar-height` on `.app-shell` and repeated as the page's bottom padding, so nothing sits under the bar at the end of the scroll. A notice is one sentence of plain words, at most 64 characters where the text allows. There is no toast library. The screenshot checks wait for the status line to empty (`waitNoticeClear` in `scripts/lib.mjs`); nothing can be clicked closed.

Below 560 pixels the jog wheel is 132 pixels and the tempo fader is the compact one, so CUE and PLAY are above the bar without scrolling at 360 by 740 and at 375 by 812. The queue, relay and help sheets keep their heading fixed and scroll only their body, with padding under the last line.

Local playback state is deliberately ephemeral. Only sync mode, fixed BPM, transition bars, instant/ramped preference, and the relay settings are stored in `localStorage`.

## How YouTube acquisition works

The YouTube iframe is cross-origin and does not expose audio to Web Audio. WWIT does not read the embed. It asks yt-dlp for the stream instead.

1. The relay is resolved and, on a cold engine, probed with a request for `https://www.youtube.com/robots.txt`. The probe requires the `X-Ytdlp-Status` header, so an unrelated server is reported as such.
2. Pyodide boots in a module worker from the memory snapshot the package ships. With `pyodideIndexURL` pointing at `/pyodide/` and `ffmpeg_location: '/no-ffmpeg'`, nothing loads from a CDN. The boot takes about 0.7 s.
3. `extractInfo` returns the title, artist, and duration. Live, upcoming, missing, or over-15-minute videos are refused before any download.
4. `download` fetches `bestaudio[ext=m4a]/bestaudio` through the relay and reports progress every 150 ms.
5. `decodeAudioData` decodes the stream, `makeWaveformPeaks` derives the waveform, and the engine takes the samples. Analysis copies its slice first, because `engine.loadBuffer` hands the buffer to the audio thread with a transfer list and the samples leave the main thread.

A warm runtime skips the probe. An aborted or stalled job terminates the runtime, and the next job rebuilds it. A clean yt-dlp error, such as a private video, keeps the runtime.

YouTube refuses anonymous requests from some networks, datacenter addresses among them, with "Sign in to confirm you're not a bot". There are three ways past it, in this order. The first is the WWIT Connector, a browser extension in its own repository (`~/co/wwit-connector`, the `WWIT Connector` with the pinned ID in `src/audio/youtubeConnector.ts`): an installed connector is adopted automatically at page start and before an acquisition that has no session (or whose session came from it), so the extension is the default without a click; the page keeps that session in memory only, asks again before each acquisition so a cookie YouTube rotated is never sent stale, and **REMOVE** under RELAY stops the asking until the next reload. Under RELAY, **USE THE EXTENSION** asks by hand. Chromium asks the extension by ID through `chrome.runtime.sendMessage`; Firefox has no such call, so the page posts to its own window every 250 ms until the connector's content script answers. The second is a cookies.txt file loaded under RELAY, which is kept in storage until REMOVE. The third is a relay on the visitor's home connection, which YouTube rarely asks to sign in. In every case the engine signs its API calls with the session, and the cookies travel through the relay as the Cookie header, so whoever runs the relay can use the session. An install on your own computer uses the relay the dev server mounts; the hosted site uses the project's relay, which runs where YouTube asks visitors to sign in. When the relay answers "Target host is not allowed" while the metadata is read, YouTube has bounced the request to a sign-in page on another host; the deck says so and points at RELAY. A download-phase refusal and a real relay fault keep their relay wording.

The relay protocol is what yt-dlp's fetch handler expects. The request is `GET|HEAD|POST <relay>?url=<encoded target>` with the upstream headers as JSON in `X-Ytdlp-Headers` and an optional `X-Ytdlp-Key`. The answer is always HTTP 200 with the upstream body, `X-Ytdlp-Status`, `X-Ytdlp-Reason`, and `X-Ytdlp-Response-Headers` as a JSON array of pairs. Relays must expose those headers with `Access-Control-Expose-Headers`. Any other status is a relay fault, which yt-dlp reports as `CORS proxy error <status>`. Redirects are handed back instead of followed, and a decoded body drops its stale `Content-Length`.

A real download reached `www.youtube.com`, `manifest.googlevideo.com`, and one `rr…googlevideo.com` host. The allowlist also admits `youtu.be`, `ytimg.com`, `googleusercontent.com`, and `youtubei.googleapis.com`, which no run has needed yet. Operators can narrow it with `ALLOWED_HOSTS`.

The browser needs JavaScript Promise Integration for the engine: `WebAssembly.Suspending` and `WebAssembly.promising`. Without it the deck falls back at once with `unsupported-browser`.

Daniel Nouri's [Cold Cut](https://github.com/dnouri/cold-cut) showed the value of access to PCM before playback. It prepares authorized audio offline with Python tooling and plays the result with a static Web Audio player. WWIT keeps the real-time half and moved acquisition into the browser. Cold Cut's README names GPL-3.0-or-later, LGPL-2.1, and CC BY-NC-SA 4.0 for its parts. Do not copy its code or model data without a license review.

## BPM sync behavior and its UX problem

Analysis happens when a local or acquired track loads. It does not by itself change tempo.

Tempo sync happens on **SYNC**, **MIX NOW**, and Auto mix transitions. If the target deck is stopped, its next play enters on a beat. If both decks hold samples and are playing, **SYNC** also changes phase alignment.

The large BPM editor deliberately preserves source BPM. **EFFECTIVE** displays source BPM multiplied by rate. Users found this distinction too subtle; do not "fix" it by overwriting source BPM. Improve labels, sync feedback, or transition history while retaining both values and the current engine semantics.

Tempo matching and beat-phase alignment are separate. An embed receives tempo assistance but has no beat grid, so a transition into or out of one is timed only.

## Open work and risks

### 1. Sample-level audio is measured on three engines, with open edges

`npm run verify:audio` renders the engine and judges its samples: start, pause, seek, loop wrap, fader and EQ steps, pitch with and without key lock, the crossfader curve, EQ and filter response, the limiter, and level linearity. It passes on Chromium, Brave, and Firefox. Not covered: the frame-driven transition fade (the static curve and step responses are covered), physical output through a device, a loop whose length is not a whole number of cycles (the stretcher smooths it, so the check's controls run on a raw source instead), and analysis with low confidence or a changing tempo.

### 2. Analysis is not universally reliable

Analysis uses the first channel and at most the first 120 seconds. Half/double-tempo ambiguity, weak percussion, changing tempo, and inaccurate first-beat offsets remain possible. The beat-offset estimator is not a downbeat detector. Keep manual and tap BPM and keep confidence visible. Build a licensed test corpus.

### 3. YouTube can refuse the relay

YouTube throttles datacenter addresses and asks some of them to sign in. When that happens the deck says so and falls back. It is the most likely failure for a hosted relay, and no code here can prevent it. A relay on a residential address works best. A loaded YouTube session gets past the request in many cases, but YouTube rotates the cookies of an account that is used from a new address, and yt-dlp then reports "The provided YouTube account cookies are no longer valid" and the request is refused again. A file has to be exported again. With the WWIT Connector the page reads the browser's jar again before each acquisition, so the rotated cookie is picked up as long as the browser's own YouTube window is still signed in; the sign-out itself is not prevented. `npm run verify:session` records what happens with and without a session file through a relay of your choice.

### 4. The engine's yt-dlp is pinned

`@project516/yt-dlp-wasm@0.9.5` embeds yt-dlp 2026.12.12. YouTube changes its site, and an old extractor fails. Update the pin when the package releases a build with a newer wheel, and run `npm run verify:live` afterwards. The package declares `engines.node >= 25` and its ffmpeg dependency `>= 24`, so `npm ci` on Node 20 prints `EBADENGINE` warnings and continues. WWIT uses the browser entry and never runs either package in Node.

### 5. Memory scales with track length

A 15-minute limit bounds acquisition at about 345 MB of decoded stereo. The stretcher owns the samples once they are transferred, so there is one copy, not two. There is still no explicit budget for local files. Measure real use before adding limits, and do not break seek and loop.

### 6. Feeding the stretcher more than one buffer breaks playback

`engine.loadBuffer` must call `addBuffers` once per deck load, with the whole track. Adding the same track in several pieces before playback started froze the playhead at 0.2 s in every configuration tried, although the library's README describes multiple calls. If chunked feeding is ever needed, prove it on this library version first.

### 7. Browser coverage now includes Firefox, and one reading there is open

Chromium 156 and Brave 159 pass every check. Playwright's Firefox 162 passes the UI, relay, and acquisition checks and fails one playback reading: the audio-thread round trip has a median of 9 ms and peaks at 40 to 50 ms while a track installs, against a limit of 20 ms taken from Chromium. The reading is the same with a window and the real audio server. Decide whether it is a stall a listener would hear, and either reduce it or set a Firefox limit with a stated reason. The system Firefox 153.9.0 is checked through WebDriver BiDi for mount, demo playback, layouts, and a real video. Width emulation is not mobile audio certification. Safari, iOS, and Android are not tested.

### 8. A two-core machine stalls the page while a track loads

On a machine with two cores, the segment that loads a track while another plays measures a playhead stall of 133 to 150 ms against the limit of 120 ms, and a frame gap of 100 ms. Reproduce it here with `taskset -c 0,1` on the playback check. On sixteen cores the same reading is 50 ms, the sampler's floor. The reading comes from the load's burst of work on the main thread and the analysis worker next to the audio thread. The sound itself was not measured there. CI runs the suite a second time when the first run fails and keeps the first run's report. The next step is to find the burst (the copy for analysis, the install, or the worker's start) and spread it.

### 9. Offline support excludes YouTube

The service worker precaches the application shell and does not precache the engine, its worker, the memory snapshot, or Pyodide. A page that loads demos or local files fetches none of them, and `verify-ui.mjs` asserts that. Offline, YouTube links fall back to the embed.

### 10. Modal focus management is better, not finished

The help and relay dialogs focus their first control, keep Tab inside, close on Escape and on the backdrop, and return focus to their trigger. This is tested for the relay dialog with Tab, Shift+Tab, Escape, and focus return. The help dialog shares the same hook but is not tested the same way, and neither has been used with a screen reader. The queue uses `inert` while closed and still needs the same review.

### 11. YouTube integration needs manual network tests

CI never contacts YouTube. Manually test an embeddable video, a private or removed video, an embed-disabled video, a blocked iframe API, and playback-rate rejection. A broken embed must mark the deck and let Auto mix skip it without an uncaught exception.

### 12. Development-only audit findings remain

`npm audit --omit=dev` reports zero vulnerabilities. The full audit reports four moderate findings through Workbox's build-time dependency chain. Do not apply `npm audit fix --force` blindly.

### 13. A runtime factory that never settles no longer conceals its worker (resolved)

Forensics in the production build showed one idle worker left behind per stalled engine start (1, 2, 3 across three attempts, about 0.7 MB each): the library constructs its worker before it awaits the boot reply, and a fetch that never completes keeps that reply pending. The adapter now records the worker while the library constructs it, and a start watchdog, a replaced slot, or `dispose()` terminates it through the slot's `AbortSignal`. The repro is `tmp/forensics/repro.mjs` in the development checkout. When `@project516/yt-dlp-wasm` offers a signal or a handle before boot, prefer that over the wrapper.

## Resolved failures that must not regress

### Blank public deployment

A hosted build returned HTTP 200 HTML but mounted nothing because its hashed entry JavaScript was absent. The browser check now fails if React does not mount or any application resource returns an HTTP error. After any deployment, run `TARGET_URL=<deployment> npm run verify:ui` against the actual origin. Deploy `pyodide/` and `assets/snapshot-*.bin` with the rest of `dist/`.

### The relay dropped every body

The Node adapter streamed the upstream body with the promise form of `stream.pipeline`, which rejects an `HTTPServerResponse` as its destination. The response still carried status 200 and the protocol headers, so a check that read only the headers passed while the body was empty. `verify-relay.mjs` now streams 300 KB through the adapter and compares every byte.

### The relay swallowed the dev server

Mounted without a path, the relay middleware answered every request, including `/`. Vite now mounts it at `/ytdlp-proxy`. Vite also installs its own CORS middleware ahead of plugin middleware in dev and preview, so it answers preflights for every route; the relay's origin checks apply to the real request.

### Every pause ended in a click

The stretcher keeps about 126 ms of sound after `stop()` and then cuts the waveform at whatever sample it reached: a step of 0.12 to 0.17 against a limit of 0.052. Each deck now has a gate that closes over 20 ms before the stop and opens right before a start. `verify:audio` measures the pause on every engine.

### Repeated arrow presses collapsed on Firefox

The waveform and jog wheel computed each step from the rendered position, and the 100 ms position sampler wrote the engine's stale position over a seek the engine had not applied yet. Chromium won the race and Firefox lost it: deck B reached 11 s instead of 17 after 17 presses. Relative seeks now go through `seekDeckBy`, and the sampler leaves a deck alone while a seek is pending (`pendingSeeks`). Keep the acquisition check that presses the key 17 times.

### A failed engine download was reported as a relay fault

A snapshot or Pyodide file that could not be fetched during the start phase showed "The relay could not be reached", which was wrong advice, because the start phase never contacts the relay. The start phase now always reports `unavailable`, and `verify-acquisition.mjs` proves it with an aborted snapshot and a stubbed relay probe.

### Another server answered on the preview port

On a shared machine another project's server owned port 4173 and answered 200 before Vite gave up on `--strictPort`, so the checks ran against the wrong site. The preview now accepts a port only when the document's title names this app, and every run on a shared machine sets `PREVIEW_PORT`.

### yt-dlp refused a relative relay address

The loopback default is the path `/ytdlp-proxy`, and yt-dlp requires an absolute `http(s)://` URL. The runtime adapter now resolves the path against `document.baseURI` before it reaches the engine.

### The audio-thread probe measured its own traffic

The first probe sent a hundred thousand round trips a second from the main thread and stored each as an object. Its reports, deserialized on the main thread, appeared as long tasks, and its garbage collection appeared as a 70 ms stall. The probe now runs from a Worker, pings at most every 2 ms, and ships typed arrays. Every run proves it observes an induced stall before trusting it, and keeps that stall out of its baselines.

### YouTube player initialization race

Position polling previously called `getCurrentTime` before `YT.Player` was ready. All getters and commands are readiness-guarded, and destruction is checked. Preserve these guards.

### Keyboard interference

Global arrow shortcuts previously moved the crossfader while a custom EQ, filter, or jog slider was being adjusted. Global shortcuts ignore form fields, editable content, open dialogs, and `[role="slider"]`. Repeated transport and sync keydown events are ignored. Preserve this isolation.

### Keyboard seeking collapsed under key repeat

Each arrow press aimed one second past the position last drawn, and `seekDeck` recorded the new position only after awaiting the engine, so presses arriving faster than that await all aimed at the same second. `seekDeck` now records the intended position first.

### Preference initialization order

Saved settings are loaded lazily during state initialization so defaults cannot overwrite them before they are read. If settings expand, validate stored values and test reload persistence.

### Touch-target test false positives

Transient toast exit animations and a previous host watermark caused false undersized-target reports. The check measures only the application root; notices no longer float, so there is nothing to dismiss.

### Closed queue created hidden mobile overflow

The translated off-canvas queue remained rendered below the mobile viewport. The closed queue now uses `display: none`, and the browser check covers closed, open, and re-closed states.

## Definition of done

- `npm run lint` passes.
- `npm test` passes against the production build.
- No uncaught application exception or unexpected HTTP or resource failure occurs.
- Every promised feature is exercised, not merely rendered.
- Local, demo, and acquired claims are supported by real audio state. Embed limitations remain explicit.
- Desktop and mobile controls remain usable, including keyboard and focus behavior affected by the change.
- New acquisition is tested for success and failure without uploading local media and without the network. Changes to the engine, the relay, or `engine.loadBuffer` are followed by `npm run verify:live`.
- `docs/how-it-works.md` and `docs/verification.md` are updated if behavior or numbers change.
- Changes to the engine also run `npm run verify:audio` on Chromium, and on Brave and Firefox with `BROWSER`.
- The brand files come from the SVGs in `public/brand/`; regenerate the PNGs with `node scripts/render-brand.mjs` after a change.
