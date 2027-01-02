# How WWIT works

This page is for anyone who wants to understand WWIT before changing it. It explains the audio engine, how a track's tempo is found, how beats line up, how YouTube audio gets into a deck, and what each kind of deck can do. [AGENTS.md](../AGENTS.md) adds the rules for contributors and the module map.

## One engine for every source

Every song ends up as raw sound in the browser's Web Audio engine, whatever its source:

```text
A file on your computer -----------> decodeAudioData ---.
A YouTube link -> relay -> yt-dlp -> decodeAudioData ---+--> Signalsmith Stretch -> EQ -> filter -> trim
A demo loop ----------------------> createBuffer -----'         (tempo and pitch)             |
                                                                                    level -> crossfade -> meter
                                                                                    |
                                                                    master -> limiter -> speakers
```

The file decoders and the demo loops are part of the browser and the code. The YouTube path is the one that needs more than a browser, and it is described under [YouTube audio](#youtube-audio).

Once a track is in the engine, every feature works on it the same way: the waveform comes from the decoded samples, the tempo comes from analyzing those samples, and the DSP (tempo change with key lock, EQ, filter, levels, crossfade, limiter) is sample-accurate Web Audio.

## Reading a track's tempo

When a track with samples loads, a worker reads the first two minutes of its first channel and estimates the tempo and the position of the first beat. It also reports a confidence value, shown as **Beat grid** with its percentage under the deck.

The estimate can be wrong. A track with a weak beat, a changing tempo, or a tempo near 60, 120, or 240 can be measured at half or double its real tempo, and the first beat can be off. That is why **TAP BPM** exists and why the confidence stays visible.

The large number on a deck is the tempo of the original track. WWIT never overwrites it. The **EFFECTIVE** readout shows that tempo multiplied by the current tempo setting, which is what you hear.

## Matching tempo and lining up beats

Two things are separate:

- **Tempo matching** makes two tracks play at the same tempo. WWIT changes the tempo of the deck that should follow, and with **KEY** on, the pitch stays the same.
- **Beat alignment** moves the start of a deck so that its beats land on the beats of the other deck.

Tempo changes happen in three cases. Pressing **SYNC** matches the deck to the other one. **MIX NOW** and an automatic transition match the decks before they fade. Analysis alone never changes a tempo.

Under **TEMPO STRATEGY** you choose which deck gives the tempo. In **MASTER** mode the deck you sync follows the other deck. In **MEET** mode both decks move to the midpoint between their tempos. In **FIXED** mode both move to the tempo you set.

If a deck is stopped, **SYNC** sets its tempo, and its next play starts on a beat. If both decks hold samples and play, **SYNC** also lines up their beats.

## YouTube audio

YouTube's player is an iframe on a page that WWIT does not control. The browser does not let Web Audio read sound from it, so a video in the official player cannot give WWIT its samples. WWIT fetches the audio stream of the video instead:

1. WWIT checks the relay with a small request.
2. In a background worker, it starts the yt-dlp extractor on Pyodide, a Python that runs as WebAssembly.
3. yt-dlp reads the title, the artist, and the length of the video.
4. yt-dlp downloads the best audio stream through the relay.
5. The browser decodes the stream, WWIT derives the waveform from the samples, and the engine takes them.

The browser needs a recent feature, JavaScript Promise Integration, to run the extractor: Chrome 137, Firefox 153, or Safari 27 or newer. Videos must be shorter than 15 minutes and must not be live.

The whole track is loaded into memory before it plays. There is no partial playback and no cache between visits. The next track in the queue is loaded onto the free deck while the current one plays, so a transition can start at once.

### Signing in

YouTube asks some networks to sign in before it answers, and a relay on a datacenter address is often one of them. WWIT can then send the cookies of a signed-in YouTube session with its requests. There are three ways to get one.

The first is the **WWIT Connector**, a small browser extension. A page cannot read the cookies of youtube.com itself, because they belong to another origin and the ones that matter are HttpOnly. The extension can. Once it is installed, the page uses it without a click: at page start and before any video with no other session, and again before each video whose session came from it, the page asks the extension, which reads the cookies of youtube.com in the browser and hands them over. Only the pages the extension lists may ask, and the extension stores nothing and sends nothing anywhere itself. The **CONNECTOR** line under **RELAY** shows whether the extension is there and offers **USE THE EXTENSION** to ask again. **REMOVE** clears the session and stops the page asking until the next reload; a loaded `cookies.txt` file takes precedence over the extension. The page keeps that session in its memory for as long as it is open, never in storage, and asks the extension again before each video it loads, so a cookie YouTube rotated in the browser is never sent stale. When the extension cannot be reached, the page uses the earlier answer and the dialog says so. The connector has a build for Chrome, Brave, and Edge, and one for Firefox. In the first group the page calls the extension directly. Firefox gives a page no direct line to an extension, so the Firefox build places a small relay script on the WWIT page, and the page sends its request through the page window instead. The answer is the same. The extension's own README has the install steps for both builds.

The second is a `cookies.txt` file: choose it with **LOAD COOKIES.TXT** or drop it on the section. A browser extension such as "Get cookies.txt LOCALLY" exports one from a window that is signed in to YouTube. A file is kept in the browser's storage until **REMOVE**, and it is not refreshed.

The third is a relay on your home connection, which YouTube rarely asks to sign in. An install on your own computer, from `npm run dev` or `npm run preview`, uses the relay the dev server mounts on that machine; the hosted site uses the project's relay, which runs on a server YouTube may ask to sign in.

The file needs the Netscape header line and at least one cookie for `youtube.com`. WWIT does not read the cookies itself; it checks only whether the file holds a YouTube login (`LOGIN_INFO` and a `SAPISID` cookie). A file without one is accepted with a warning, because YouTube may still ask that network to sign in. The queue shows **SESSION · EXTENSION** or **SESSION · FILE** while a session is loaded, and **REMOVE** discards it.

The engine starts afresh with the session, and a track that was already loading keeps the engine it started with. YouTube rotates the cookies of an account that is used from a new address, so a file can stop working; export it again from a signed-in window.

When YouTube audio cannot be loaded, the deck falls back to the official player and says why. That happens when the browser is too old, when there is no relay, when the relay cannot be reached, when YouTube refuses the request (it does that for some networks, and then asks you to sign in at YouTube), or when the video is private, removed, or blocked. The deck offers **RETRY**, and **RELAY** when the relay is the likely cause.

### Moving a track from the queue to a deck

The **A** and **B** buttons on a queue row load the track on that deck. A row can also be dragged with a mouse or a finger. While the drag runs, the queue slides away and the screen is split in two: a drop on the left half loads deck A, a drop on the right half loads deck B, and a drop on the strip over the header cancels. The two halves are the whole drop target, so nothing has to be aimed at a small box. With a finger, the drag starts when the row moves sideways, or when it is held still for a moment; a vertical move still scrolls the list. On a phone, a drop on the half of the deck that is not on screen loads that deck and switches to it. The loaded track replaces whatever the deck held, the same way the buttons do.

### The relay

A browser page can only fetch from its own address or from servers that allow it. YouTube does not allow that, so the requests go through a relay. The relay is a small program that forwards requests to a fixed list of YouTube hosts and to nothing else. It never sees your files.

WWIT finds its relay in this order:

1. The address saved in the **RELAY** dialog.
2. The address given when WWIT was built (`VITE_YTDLP_PROXY_URL`).
3. `/ytdlp-proxy` on the same site, when the site runs on your own computer. This is what `npm run dev` and `npm run preview` provide.

A website that hosts WWIT runs a relay next to it, so a visitor needs no setup, or it names a relay that the project publishes. A visitor who prefers another relay enters it in the **RELAY** dialog. [Running the relay](running-the-relay.md) shows how to run one with the Node program in this repository or with Cloudflare Workers.

## What each kind of deck can do

| Capability | Files and demo loops | YouTube audio, loaded | YouTube video, official player |
| --- | --- | --- | --- |
| Play and seek | Yes | Yes | Yes |
| Waveform from the samples | Yes | Yes | No |
| Automatic tempo and first beat | Yes | Yes | No. Use **TAP BPM**. |
| Tempo change | Signalsmith Stretch DSP | Signalsmith Stretch DSP | Asks the player to change its rate |
| Pitch-preserving key lock | Yes | Yes | No |
| EQ, filter, and level meters | Yes | Yes | No |
| Beat alignment | Yes | Yes | No. Transitions are timed only. |
| Crossfade | Web Audio gain | Web Audio gain | Player volume |
| Automatic transition | Tempo-matched and beat-aligned | Tempo-matched and beat-aligned | Timed, only when the player is running |

YouTube can reject or restrict the playback rate a player is asked to use. WWIT does not block ads, and a paid YouTube account does not change what the player allows.

## Where the code lives

```text
src/audio/
  engine.ts                 The Web Audio graph and Signalsmith Stretch for each deck
  analysis.ts                The worker that estimates tempo and first beat
  analysis.worker.ts
  demo.ts                    The original demo loops and their waveform peaks
  types.ts                   Deck, track, and playback states
  trackLoader.ts             One preparation path for files, demos, and YouTube
  youtubeAcquisition.ts      Job queue, timeouts, relay snapshots, failure reasons
  ytDlpRuntime.ts            The adapter for @project516/yt-dlp-wasm
  relayConfig.ts             Relay resolution, validation, storage, and probe
  youtubeSession.ts          The YouTube session: parsing, judgement, and storage
  acquireFake.ts             A stand-in engine for the checks
  youtube.ts                 YouTube's iframe player, link parser, error list
src/components/              Decks, mixer, queue, waveform, dialogs, relay settings
src/hooks/usePartyMixer.ts   Deck state, tempo sync, queue, transitions, Auto mix
server/relay.mjs             The relay, written with standard web types
server/node.mjs              The relay as a Node program and inside the dev servers
server/worker.mjs            The relay as a Cloudflare Worker
scripts/                     The checks and the tools that render the brand files
docs/                        This page, the relay guide, verification, screenshots
```

## Privacy

Files are decoded and analyzed on your device and are never uploaded. WWIT has no account, no backend of its own, and no tracking code.

For a YouTube link, the video's address and YouTube's requests for it pass through the relay the website runs or the one you set. Whoever runs the relay can see which videos you load, and YouTube sees the relay's address instead of yours.

When you load a YouTube session, its cookies pass through the relay with every request as well. Whoever runs the relay can use that session, which is why the session should be removed when it is no longer needed.

The relay address, its access key, the loaded YouTube session, the tempo strategy, the fixed tempo, the transition length, and the tempo-change preference are stored in your browser. Loaded tracks and the decks are not. YouTube audio is not kept for offline use.

Use only recordings you are allowed to acquire, process, and perform, and follow YouTube's terms.
