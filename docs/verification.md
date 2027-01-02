# Verification

WWIT is checked by scripts you can run yourself. Each one writes a report under `test-results-local/` (or under `UI_RESULTS_DIR`), and each one fails with a message that quotes what it measured next to its limit. This page lists the checks and the numbers of the last complete round, so you know what a pass means.

The last round ran on Node 26.13.1, on one machine, once per browser: Chromium 156, Brave 159, Playwright's Firefox 162, and the system Firefox 153.9. The Chromium playback numbers come from a run while this machine was otherwise idle. A run while another project's tests loaded the machine measured a 67 ms playhead stall in Chromium, still inside the limits. One run per browser is not a distribution. Treat the numbers as what this machine did, not as a guarantee.

## What `npm test` runs

`npm test` builds the production site, starts a local preview with its relay, and runs five checks in Chromium. It never contacts YouTube.

| Check | What it proves | Count |
| --- | --- | --- |
| `scripts/verify-ui.mjs` | The site mounts with no exception, error, or failed request. The demo loops play and sync. The layouts fit at 360, 375, 430, 768, 1024, and 1440 pixels with 44-pixel touch targets, and no control sits under the fixed crossfader bar at the end of the scroll. On a 360 by 740 and a 375 by 812 screen CUE and PLAY are above the bar without scrolling, and every control name and value is at least 11 pixels. A notice sits in the header on wide screens and in the crossfader bar on narrower ones, covers no control, and leaves on its own. Focus stays inside the queue and the dialogs and returns on Escape. The queue's note fits on one line at 360 pixels with CLEAR on a row of its own; from 720 pixels a scrim dims the page beside the open queue, takes no focus, and closes the queue when pressed. A phone's queue has no scrim. A page that loads only demos fetches none of the YouTube engine files, and the service worker does not keep them for offline use. | 87 checks |
| `scripts/verify-drag.mjs` | A queue row dragged onto a deck, with a mouse at 1440, 1024, 768, 430, and 360 pixels and with a finger at 375 and 360: both halves of the screen below the header are targets and the queue is off the screen during the drag; a release in the bottom corners loads deck A or B, and below 1024 pixels a release on B switches the visible deck; a release on the strip over the header, or Escape, loads nothing and keeps the queue open, with the focus on the row; a sideways pull or a 300 ms hold lifts a row, a vertical swipe scrolls the list and lifts nothing, and a cancelled touch leaves nothing behind; a demo row dropped on a slowly loading deck replaces it, and the slow load never replaces the demo; the target rule as a pure function. | 107 checks |
| `scripts/verify-relay.mjs` | The relay streams a 300 KB body unchanged, forwards only to its host list, checks the access key and the page origin, handles redirects and compressed answers, and answers for the preview. The Cloudflare Worker entry is run with a stubbed network. | 37 checks |
| `scripts/verify-acquisition.mjs` | Every way a YouTube load can end, with a stand-in engine so no network is needed: a loaded deck with the real waveform and the measured tempo, a load replaced before it finishes, a silent player, a refused relay, an engine that cannot start, the relay dialog, and the YouTube session: a signed-in cookies.txt, one without a login, a refused file, a dropped file, a reload, and REMOVE, with the stand-in engine recording what it received; and the WWIT Connector extension in a second Chromium that carries it, with a cookie set through the DevTools protocol: the dialog without it; automatic adoption at page start and again after a reload; USE THE EXTENSION asking again; the memory-only session; the read before each load; the unreachable connector; and REMOVE clearing it until reload. Without the extension's repository next to this one, that half is recorded as skipped. The layouts are repeated for the loaded and the fallback deck. | 242 checks in 18 scenarios |
| `scripts/verify-playback.mjs` | Playback stays continuous while the other deck loads, during a transition, through loops and tempo changes, and when loads are cancelled or replaced. Every frame records both playheads, the meters, the frame time, and long tasks. A probe in the audio thread measures how long a round trip takes there, and proves it can see a stall by causing one. | 28 timed segments |

## Other checks

| Command | What it proves |
| --- | --- |
| `npm run verify:audio` | The engine's output samples: no clicks at start, pause, seek, loop wrap, fader moves, or EQ changes. Pitch stays within 25 cents with key lock at rates from 0.65 to 1.5. The crossfader follows its curve. The limiter stays below full scale and matches the browser's own compressor. Levels are linear. Run it with `BROWSER=brave` or `BROWSER=firefox` for the other engines. |
| `npm run verify:firefox` | The system Firefox through its own WebDriver protocol: the site mounts, the demo loop plays, the layouts fit at 375, 768, and 1440 pixels. With `LIVE=1` it also loads a real YouTube video through the engine. |
| `node scripts/verify-connector-firefox.mjs` | The Firefox path of the WWIT Connector, live: the system Firefox with a throwaway profile and the connector's Firefox build as a temporary add-on. The relay dialog finds the connector without `chrome.runtime`, offers USE THE EXTENSION, and asking it reports that the browser holds no YouTube cookies. It skips with a line when Firefox or the connector build is missing. It is not part of `npm test`. | 4 checks |
| `npm run verify:standalone` | The relay as its own Node program, with no Cloudflare Worker: plain HTTP on your own machine, an access key, TLS in front of it, no relay at all, and a relay set at build time. |
| `npm run verify:live` | A real YouTube video through the real engine. It needs the network and is not part of `npm test`. |
| `npm run verify:session` | The seeded video with a signed-in cookies.txt through the real engine and a relay you name with `RELAY_URL`; `SESSION=none` runs the same load without one. Each run appends its verdict to `tmp/session-check.json`. It needs the network and a cookie file exported from a signed-in YouTube window, and is not part of `npm test`. |

`BROWSER=brave` or `BROWSER=firefox` runs the five checks of `npm test` on that engine instead of Chromium.

## The interface review

```sh
npm run build && PREVIEW_PORT=<port> UI_REVIEW_DIR=tmp/ui-review/after node scripts/ui-review.mjs
node scripts/ui-review-summary.mjs tmp/ui-review/after/lint.json
```

`scripts/ui-review.mjs` photographs ten states at seven widths and measures them: pairs of controls whose rectangles overlap, text that is cut, targets under 44 pixels, controls beyond the viewport, and the controls the fixed crossfader bar covers. A control counts as covered when no scroll brings it clear of the bar; content that merely passes under the bar while scrolling is listed separately. The summary groups the findings by how many states show them. The last round, after the notices moved into a status line, the page reserved the bar's height at its end, the phones' stage shrank, the sheets kept their headings, the copy was shortened, and the labels grew to 11 pixels: overlaps fell from 39 to 26, covered controls from 34 to 0, controls beyond the viewport from 0 to 0, and no state cuts text or overflows sideways. The overlaps that remain are page content passing under the sticky header or the fixed bar at one scroll position. The round that added the drag, removed the footer label, and left out the BPM field on an empty deck changed none of these numbers: 26 overlaps, 0 covered, 0 beyond the viewport, no cut text, no sideways overflow (`tmp/ui-review/after-drag`). The round that gave the compact mixer one deck name, removed the level meter's label without audio, put CLEAR on its own row, dimmed the page beside the open queue, and showed the loading stage once brought the overlaps to 21: covered 0, beyond the viewport 0, no cut text, no sideways overflow (`tmp/ui-review/final`). That run lists one small target, the relay dialog's close button at 1280 pixels, measured a fraction under 44 pixels; the same button measures 44 by 44 when it is measured on its own.

## The YouTube session

YouTube asks some networks to sign in before it answers yt-dlp, and a relay on a datacenter address is one of them. A cookies.txt file exported from a signed-in YouTube window gets past that request in many cases. The offline check proves the whole path up to the engine: the dialog accepts a signed-in file, warns about one without a YouTube login, refuses one without the Netscape header, takes a dropped file, keeps the session across a reload, and REMOVE discards it. The stand-in engine records whether it received the session, whether it held a login, where it came from, and the names of its cookies, and the test hook reports the same facts (`loaded`, `signedIn`, `count`, `source`). No cookie value appears in the console or on the page.

The extension half runs in a second Chromium that carries the unpacked WWIT Connector from `../wwit-connector` relative to the `tandem` folder, or `CONNECTOR_DIR`, with a cookie for `.youtube.com` set through the DevTools protocol. It proves that the dialog says the connector is not installed when it is absent, that an installed connector is used at page start without opening the dialog and its cookies become a session with `source: 'extension'` that is never written to storage, that the page reads the jar again before each load and starts a fresh engine with the new answer, that an unreachable connector leaves the earlier answer in place with a note in the dialog, that a reload reads the session from the connector again, and that REMOVE clears it and stops the asking until reload. The extension's own `scripts/smoke.mjs` checks its message contract. The repository has to be present for that half to run.

The live check is `npm run verify:session`, which loads the seeded video through the real engine. What it shows depends on two things outside this repository. YouTube rotates the cookies of an account that is used from a new address, so yt-dlp may report that the account cookies are no longer valid and treat the session as anonymous; a fresh export from the signed-in window is then needed. And the relay's address decides whether YouTube asks at all: on the checking machine the session loaded the track through a relay on that machine's own address, while the project's relay on Cloudflare Workers was refused during the check, with and without the session, an hour after the file was exported. Run the check with `SESSION=none` as the control, and read the two verdicts next to each other.

## Playback continuity

The limits are fixed and come from what a listener can hear: a frame gap of 150 ms, a long task of 200 ms, a playhead stall of 120 ms, a playhead jump of 0.18 s, a signal gap of 120 ms, and an audio-thread round trip of 20 ms.

| Reading, worst over the segments that ran | Chromium 156 (14) | Brave 159 (14) | Firefox 162 (first 6) |
| --- | --- | --- | --- |
| Longest frame gap | 17 ms | 34 ms | 67 ms |
| Longest long task | 0 ms | 0 ms | 0 ms |
| Longest playhead stall | 50 ms | 67 ms | 67 ms |
| Largest playhead jump | 0.157 s | 0.157 s | 0.157 s |
| Audio-thread round trip, worst while a track loads on the other deck | 1.5 ms | 1.5 ms | 50 ms |
| Audio-thread round trip, median | 0.2 ms | 0.2 ms | 9 ms |
| The induced stall, as seen by the probe | 118 ms | 106 ms | 104 ms |

The Firefox column stops at the sixth segment, because the check ends when the audio-thread reading crosses its limit. The eight segments after it, the Auto mix transitions with a loading deck among them, have therefore not run on Firefox.

The largest playhead jump of 0.157 s is the loop wrap in the controls segment, which is a deliberate jump back to the start of the loop.

**A second reading on small machines.** With two cores, the segment that loads a track while another plays measures a playhead stall of 133 to 150 ms and a frame gap of 100 ms. The check reproduces it with `taskset -c 0,1`. The sound itself was not measured on two cores. CI runs the suite a second time when the first run fails and keeps both reports.

**The one open reading.** In Firefox, the audio thread takes longer to answer than in Chromium and Brave: a median of 9 ms, and up to 50 ms while another deck installs a track. The reading stayed the same with a window and the machine's real audio server, so it is not an artifact of the headless mode. Part of it is how often Firefox's audio thread handles messages. Part may be a real stall while a track is installed. The check fails on Firefox at the 20 ms limit, and the limit stays, because the limit describes what a listener could hear. If you can separate the two causes, or reduce the stall, that is the next fix.

## Sample-level audio

`npm run verify:audio` renders the real engine with an offline audio context (in real time on Firefox) and judges the output samples. Limits come from the requirement: a sample step may be 1.5 times the largest slope the test signal can have, pitch may differ by 25 cents (a quarter of a semitone), the crossfader may differ from its curve by 0.2 dB, levels by 0.1 dB.

| Reading | Chromium 156 | Brave 159 | Firefox 162 | Limit |
| --- | --- | --- | --- | --- |
| Largest sample step at a pause | 0.034 | 0.034 | 0.034 | 0.052 |
| Pitch error with key lock, worst rate | 1.8 cents | 1.8 cents | 1.8 cents | 25 cents |
| Crossfader position error | 0.001 dB | 0.001 dB | 0.001 dB | 0.2 dB |
| Limiter output peak, steady | 0.96 | 0.96 | 0.83 | below 1.0 |
| Limiter gain reduction, against the same compressor rendered alone | 0.07 dB | 0.08 dB | 0.03 dB | 1.5 dB |

Two things the checks found and fixed:

- Every pause ended in a click. The time-stretching library keeps about 126 ms of sound after a stop and then cuts it off. Each deck now has a gate that closes over 20 ms before the stop.
- The limiter's gain reduction was judged against a textbook curve. Chromium and Brave add a makeup gain to their compressor, so the check now compares the engine against the same compressor rendered alone in the same browser.

The stretcher shifts every tone by about 0.5 Hz. That is under 2 cents at 440 Hz and 15 cents at 55 Hz. It is reported, not judged.

## The real engine, live

A run against a real 213-second video on this machine and network, written to `tmp/live-verification.json`, loaded in 12.0 s in Chromium 156, measured 114 BPM with a confidence of 0.91, and played with a live meter. While the video loaded, deck A kept playing. During the download, frames came 17 ms apart with no long task. When the decoded track moved into the engine, one task of 85 ms blocked the page: the frames before and after were 67 ms apart and the playhead stalled for 100 ms, inside the limits of 200 ms, 150 ms, and 120 ms. The audio thread's round trip peaked at 4.8 ms during the download and at 1.4 ms during the install, so the sound itself was not interrupted. The 85 ms task is the main thread copying the samples for the tempo analysis. Moving that copy off the main thread is the next improvement to make.

In Firefox 153.9, the same video loaded in 11.7 s with the same tempo and confidence.

The first video in the queue, *The World Is Yours* (248 s), loaded in 15.6 s in one run during development. YouTube's answers change and its speed depends on the network. These runs show that the path works, not how fast it always is.

## The relay without Cloudflare

`npm run verify:standalone` passes 50 checks in five scenarios: the relay as a Node program on your own machine with the page's probe answered through it, the access key accepted and rejected, TLS in front through a local HTTPS proxy (with the test certificate accepted by the browser for the test), a static site with no relay at all where a YouTube link falls back to the player and the demos still play, and a relay given at build time. Nothing in `src/` refers to Cloudflare. The Worker entry in `server/worker.mjs` is one more way to run the same relay.

## The deployment at danielnouri.org/files/wwit

The same build is deployed as a static folder on a website and checked at its real address. `verify:ui` passes 63 of 63 there and proves every file of the release arrives with its full size. With `SEED_RELAY` set, `verify:acquisition` passes 183 of 183 and `verify:playback` passes 14 of 14 segments (worst frame gap 50 ms, longest long task 55 ms, audio-thread round trip 2.3 ms, while another project's tests loaded the machine).

Three more things were checked there by hand, with a script that records its readings. Without a relay, the deck shows the official YouTube player, which loads on the real address and reports the song's title. After the service worker has taken control of the page, an offline reload mounts the app and plays a demo. With a relay on the checking machine and the browser's permission to reach the local network granted, the real engine loaded the Nas track through that relay from the public page: 248.3 s, playing with a live meter, in 47 s on that run.

Chrome asks for that permission with a prompt the first time a public page calls a relay on your own machine. An automated browser that is not given the permission gets "The relay could not be reached from this browser", which is the message a visitor sees who has not yet allowed it.

## The session through the extension

`node scripts/verify-connector-live.mjs` places a fresh export from a signed-in browser into a test browser as youtube.com cookies, loads the WWIT Connector unpacked, opens WWIT and does not touch the dialog, and loads the seeded video through a relay that admits the page. In the last run the page adopted the extension's session at page start by itself, and the deck became a buffer with the real title in 248 seconds and played, while the same page with the session removed through the dialog was refused in the same minutes. `npm run verify:session:pair` does the same for the file import: it exports the session again, runs the load with the file and without it, and writes `tmp/session-pair.json`.


## The connector's Firefox path

`node scripts/verify-connector-firefox.mjs` starts the system Firefox headless with a throwaway profile, installs the connector's Firefox build as a temporary add-on, and opens the production preview. In the last run (Firefox 153.9.0) the relay dialog found the connector, although the page had no `chrome.runtime`, and offered USE THE EXTENSION; pressing it reported "This browser holds no cookies for youtube.com", which is the answer a fresh profile should give. The page's side of that path is also checked in `npm test`: with `chrome` hidden and a script in the page answering the way the extension's content script does, the dialog offers the extension and the session loads with two cookies.

## Not verified

- Safari, iOS, and Android. The drag's finger checks send emulated touch events to Chromium; a real finger on a phone has not tried it.

- A deployed Cloudflare Worker, and the relay behind TLS on another machine. The TLS path was exercised locally.
- Whether the Firefox audio-thread reading is a stall a listener would hear.
- A link preview of `og.png` on a real chat or social service.
- Firefox and Safari behavior for a public page that calls a relay on the visitor's own machine.
- The main-thread task of about 85 ms when a long track becomes ready. It is measured, not removed.
