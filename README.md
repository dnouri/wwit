# WWIT

<img src="docs/screenshots/home-desktop.png" alt="WWIT with two demo loops loaded and deck A playing" width="100%">

**WWIT** is short for **Whose World Is This?** It is a two-deck party mixer that runs in your web browser. You give it two songs, and it beats them together: it reads the beat of each track, matches their tempos while keeping the pitch, lines the beats up, and fades from one deck to the other on the beat. Load your own files or paste a YouTube link. Everything stays on your machine.

You can try it without installing anything at <https://danielnouri.org/files/wwit/>. The rest of this page runs the same app on your own computer, where YouTube links go through a relay on that computer.

The name is a nod to Nas. *The world is yours* is the answer to the question in the name, and the queue starts with that song, ready to play.

WWIT is free software under the GNU General Public License, version 3 or later. You may run it, study how it works, change it, and share it.

## What you can do in five minutes

You need Node.js 20.19 or later (or 22.12 or later) and a current Chrome, Edge, Brave, Firefox, or Safari. YouTube audio needs Chrome 137, Firefox 153, or Safari 27 or newer. Other browsers still play your files and show YouTube videos in their own player.

First, get the code and start the development server:

```sh
	git clone https://github.com/dnouri/wwit.git
	cd wwit
	npm ci
	npm run dev
```

Open `http://localhost:3000`. You will see two empty decks and a mixer between them. The **QUEUE** button shows that one track is waiting: *The World Is Yours*.

Now load the two demo loops. Click **TRY DEMO SET**. The loops appear on the two decks, each with its real waveform and its tempo: 120 BPM on deck A and 126 BPM on deck B.

Then press **PLAY** on deck A (or the **Q** key). The playhead moves along the waveform and the level meter dances.

Now bring in the tempo. Press **SYNC** on deck B. Deck B's tempo changes so that both decks run at 120 BPM. The large number on deck B still shows 126, the tempo of the original track, and the smaller **EFFECTIVE** readout shows 120. With **KEY** switched on, the music keeps its original pitch while it plays faster or slower.

Then press **MIX NOW**. Deck A fades out and deck B starts on a beat, with the crossfader moving from A to B. You can drag the crossfader yourself at any time, and press **AUTO MIX** to let WWIT run the whole queue, one beat-matched transition after the next.

## Add a YouTube link

WWIT can play the audio of a YouTube video as if it were a file, with the waveform, the tempo, key lock, loops, EQ, and beat sync. A YouTube player alone would give you none of that, because it does not hand its sound to the mixer. So WWIT fetches the audio stream of the video itself, inside your browser, and plays it through the same engine as your files.

Click **QUEUE**. The list holds *The World Is Yours*. Press the **B** button next to it to load it on deck B. You can also drag a row onto the screen: the left half loads deck A, the right half loads deck B. With a finger, pull the row sideways first, or hold it for a moment. Drop on the strip at the top to cancel. The deck shows what it is doing: it checks the relay, starts the engine, reads the video's details, downloads the audio, decodes it, and prepares the deck.

<img src="docs/screenshots/youtube-loading.png" alt="Deck B downloading the audio of The World Is Yours, with the video's real title" width="100%">

On this machine the whole process takes about 15 seconds for a four-minute song. When it is done, the deck looks like any other deck, with the real waveform and the measured tempo.

<img src="docs/screenshots/youtube-ready.png" alt="Deck B playing the audio of The World Is Yours with its waveform and tempo" width="100%">

The queue takes any YouTube link. Click **QUEUE**, paste a link into the address field, and click **ADD TO QUEUE**.

### The relay

Your browser cannot fetch audio from YouTube directly, because YouTube answers only its own pages. WWIT sends its requests through a small program called a relay, which forwards them to YouTube and nothing else. WWIT uses a relay that the project runs for everyone, so YouTube links load with no setup. Whoever runs a relay can see which videos you load through it, and YouTube sees the relay's address instead of yours. To use a relay of your own, enter it under **RELAY**. [Running the relay](docs/running-the-relay.md) shows how to run one.

If you put WWIT on another website, it uses the project's relay, and visitors can enter one of their own under **RELAY**. A website can also run its own relay next to the app, in Node or as a Cloudflare Worker. [Running the relay](docs/running-the-relay.md) walks you through both.

When WWIT has no relay, or YouTube will not hand over the audio, the deck shows the video in YouTube's own player instead, states the reason, and offers **RETRY**, and **RELAY** when a relay can fix it. The video plays with the controls YouTube gives, but without the waveform, tempo, key lock, and EQ.

<img src="docs/screenshots/fallback.png" alt="Deck B showing that no relay is set, with RETRY and RELAY buttons" width="100%">

Click **RELAY** to enter the address of your relay and, if it has one, its access key. Click **TEST** to check it before you save it.

There are three ways to get past that. The first is the **WWIT Connector**, a small browser extension. It hands the YouTube sign-in already in your browser to the WWIT page, so the page can ask YouTube for the video. It works with the hosted site and with an install on your own computer, in Chrome, Brave, Edge, and Firefox. To use it, install it from <https://github.com/dnouri/wwit-connector/releases> and open or reload WWIT. The page takes the session from the extension on its own and reads the browser's cookies again before each video it loads. It keeps them only while the page is open. The extension hands over the YouTube login this browser already has, so sign in to youtube.com in the browser you use, or the extension has only anonymous cookies to give. **REMOVE** under **RELAY** stops it until the next reload. The second way is a `cookies.txt` file: export the cookies of a signed-in YouTube window and load them under **YOUTUBE SIGN-IN** with **LOAD COOKIES.TXT**. The third is a relay on your home connection, which YouTube rarely asks to sign in. Whichever you choose, the cookies travel through your relay, and whoever runs the relay can use your YouTube session, so remove them when you are done. [Signing in](docs/how-it-works.md#signing-in) explains all three.

An install on your own computer, from `npm run dev` or `npm run preview`, uses the relay that the dev server mounts on the same machine. The hosted site at `danielnouri.org` uses the project's relay, which runs on a server YouTube may ask to sign in.

<img src="docs/screenshots/relay-dialog.png" alt="The relay settings dialog" width="100%">

## Controls

| Control | What it does |
| --- | --- |
| **PLAY** / **PAUSE** | Starts and stops a deck. Keys: **Q** for deck A, **W** for deck B. |
| **SYNC** | Matches this deck's tempo to the other deck and, when both play, lines their beats up. Keys: **Z** for deck A, **X** for deck B. |
| **MIX NOW** | Fades to the other deck over the number of bars chosen under **TRANSITION**. Key: **M**. |
| **AUTO MIX** | Plays the queue by itself, with one transition after the other. |
| **KEY** | Keeps the pitch when the tempo changes. Switch it off to change pitch and tempo together. |
| **LOOP** | Loops the next 4, 8, or 16 beats. **SET CUE** marks a point to return to with **CUE**. |
| **TAP BPM** | Sets the tempo by hand, by tapping along with the music. |
| Crossfader | Fades between the decks. Keys: **Left** and **Right**. |
| **HIGH**, **MID**, **LOW**, **FILTER**, **TRIM**, **LEVEL** | The EQ, the filter, and the levels of each deck. |
| Arrow keys | Seek one second at a time while the waveform or the jog wheel has focus. |
| Drag a queue row | Loads the track on deck A when you drop it on the left half of the screen, and on deck B when you drop it on the right half. Drop on the strip at the top to cancel. |

On a phone, the mixer shows one deck at a time. The tabs above it switch decks and show which deck is playing, loading, or needs your attention.

<img src="docs/screenshots/home-mobile.png" alt="WWIT on a phone, showing one deck at a time" width="320">

## Run it for other people

WWIT is a static site. Build it and put the `dist/` folder on any web server:

```sh
	npm run build
```

Deploy the whole folder. It includes `pyodide/` (13 MB), which loads only when a YouTube link reaches a deck, and the hashed files under `assets/`. Add a relay for YouTube links; the page needs `https://` to talk to a relay on another machine. [Running the relay](docs/running-the-relay.md) explains the Node relay, TLS, the access key, and Cloudflare Workers.

To copy a build into a folder of a website, run:

```sh
	npm run deploy:static -- ../danielnouri-www/files/wwit
```

The script builds, replaces the folder's contents with the new build, and writes a `release.json` with the commit it came from. `npm run serve:static -- ../danielnouri-www 4398` then serves that website the way its Netlify configuration does, so you can check the deployment before you publish it.

To run the checks against a deployment, set `TARGET_URL` to its address. To check the page as it behaves with a relay of your choosing, set `SEED_RELAY` to that address.

## What stays where

- Your files never leave your machine. WWIT decodes and analyzes them in the browser.
- There is no account, no database, and no tracking code.
- For a YouTube link, WWIT sends the video's address, and YouTube's requests for it, through a relay: the project's by default, or the one you set. Whoever runs the relay can see which videos you load. YouTube sees the relay's address instead of yours.
- The relay access key, the tempo settings, the relay address, and a `cookies.txt` file you loaded are the only things WWIT keeps in your browser. Reload the page and the decks are empty again.

WWIT plays what you give it. Whether you may play, download, or mix a track is yours to check. The music stays with the people who made it.

## How it works

[How it works](docs/how-it-works.md) explains the audio engine, how WWIT reads a track's tempo, how it lines up beats, how YouTube audio gets into a deck, and what each kind of deck can do.

## What has been checked

[Verification](docs/verification.md) lists every check and its latest numbers. In short, the whole suite passes on Chromium 156 and Brave 159, and the browser checks and the sample-level audio checks pass on Firefox. One Firefox measurement is still open: the audio thread takes longer to answer while another deck loads a track, and the document says by how much.

## Take part

You need the checks, not only the app:

```sh
	npx playwright install chromium
	npm run lint
	npm test
	npm audit --omit=dev
```

`npm test` never contacts YouTube. To try the real engine with a video you are allowed to use, run `npm run verify:live`. [AGENTS.md](AGENTS.md) is the handoff for anyone who changes the code: the rules, the module map, and the failures that must not come back.

## License and credits

WWIT is under the GNU General Public License, version 3 or later. See [LICENSE](LICENSE).

WWIT could not exist without yt-dlp (Unlicense), Pyodide (MPL 2.0), `@project516/yt-dlp-wasm` (AGPL 3.0 or later, and the Unlicense), Signalsmith Stretch (MIT), and the other libraries and fonts named in [public/third-party-licenses.txt](public/third-party-licenses.txt). The demo loops are original and come with the code.

Daniel Nouri's [Cold Cut](https://github.com/dnouri/cold-cut) showed how much a DJ tool gains from the actual sound samples of a track. WWIT keeps that gain in the browser and adds the live half.
