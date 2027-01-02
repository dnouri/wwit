import { useRef } from 'react'
import { ExternalLink, X } from 'lucide-react'
import { useDialogFocus } from './useDialogFocus'

export default function HelpDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const panel = useRef<HTMLElement>(null)
  useDialogFocus(open, onClose, panel)
  if (!open) return null

  return (
    <div className="dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <section ref={panel} className="help-dialog" role="dialog" aria-modal="true" aria-labelledby="help-title">
        <header><div><span>ENGINE TRUTH</span><h2 id="help-title">Two sources. One engine.</h2></div><button data-autofocus onClick={onClose} aria-label="Close help"><X size={21} /></button></header>
        <div className="help-body">
          <p className="help-name">WWIT is short for <em>Whose World Is This?</em></p>
          <div className="help-source-grid">
            <article><span className="lime-text">LOCAL / DEMO</span><h3>Full deck DSP</h3><p>On-device BPM and beat-grid analysis, phase sync, pitch-preserving tempo, key lock, loops, three-band EQ, filter, metering, and beat-matched Auto mix.</p></article>
            <article><span className="cyan-text">YOUTUBE · ACQUIRED</span><h3>The same full deck DSP</h3><p>yt-dlp runs in a worker in this browser and fetches the audio stream through your relay. The samples are decoded, analyzed, stretched, and mixed exactly like a local file.</p></article>
            <article className="help-source-fallback"><span>YOUTUBE · EMBED FALLBACK</span><h3>Official embed controls</h3><p>When acquisition fails, the visible YouTube player takes over: seek, volume crossfades, manual or tap BPM, and tempo suggestions. Waveform, EQ, key lock, loops, and phase sync are then unavailable.</p></article>
          </div>
          <section className="help-explain">
            <h3>How YouTube audio is acquired</h3>
            <p>The README section “How YouTube acquisition works” covers every step below, the relay protocol included.</p>
            <p>The YouTube player does not expose audio to Web Audio, so WWIT asks yt-dlp for the stream instead. That engine needs a recent browser (Chrome 137, Firefox 153, Safari 27, or newer) and a relay that forwards to YouTube. Videos up to 15 minutes load; live streams do not. Whoever runs the relay can see which videos you request, so use your own or one you trust. When YouTube asks your network to sign in, install the WWIT Connector extension and use it under <strong>RELAY</strong> as a YouTube session, or export the cookies of a signed-in YouTube window as <code>cookies.txt</code> and load them there instead; either way the cookies travel through the relay too, so whoever runs it can use that session until you remove it.</p>
            <a href="https://github.com/Project516/yt-dlp-wasm" target="_blank" rel="noreferrer">How the browser engine works <ExternalLink size={13} /></a>
          </section>
          <section className="help-explain">
            <h3>Auto mix, without mystery</h3>
            <ol>
              <li>The idle deck preloads the next queue item while the live one plays.</li>
              <li>Master matches the live deck, Meet moves both to the midpoint, Fixed uses your chosen BPM.</li>
              <li>Tracks with samples enter on a beat and crossfade over 4–32 bars. Embed fallbacks are timed and tempo-assisted only, and no transition starts before the incoming deck is ready.</li>
            </ol>
          </section>
          <section className="shortcut-section">
            <h3>Keyboard</h3>
            <div><kbd>Q</kbd><span>Play / pause A</span><kbd>W</kbd><span>Play / pause B</span><kbd>Z</kbd><span>Sync A</span><kbd>X</kbd><span>Sync B</span><kbd>M</kbd><span>Mix now</span><kbd>← →</kbd><span>Crossfader</span></div>
          </section>
          <p className="privacy-note">Audio files never leave this device. YouTube video addresses pass through the relay the website runs or the one you configure, along with this browser's requests for YouTube content. Only mixer preferences and the relay address are stored in this browser; loaded audio and playback state are not restored. Process only media you are authorized to use.</p>
          <a className="license-link" href={`${import.meta.env.BASE_URL}third-party-licenses.txt`} target="_blank" rel="noreferrer">OPEN-SOURCE LICENSES <ExternalLink size={12} /></a>
        </div>
      </section>
    </div>
  )
}
