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
        <header><h2 id="help-title">HELP</h2><button data-autofocus onClick={onClose} aria-label="Close help"><X size={21} /></button></header>
        <div className="help-body">
          <div className="help-source-grid">
            <article><span className="lime-text">FILES AND DEMO LOOPS</span><p>Every control works. The speed and the beat grid are found in this browser.</p></article>
            <article><span className="cyan-text">YOUTUBE LINKS</span><p>The same controls as your files. The audio comes through your relay.</p></article>
            <article className="help-source-fallback"><span>YOUTUBE PLAYER</span><p>When the audio cannot be fetched, play, pause and volume work. Speed, EQ and loops are off.</p></article>
          </div>
          <section className="help-explain">
            <h3>AUTO MIX</h3>
            <ol>
              <li>While one deck plays, the other deck loads the next track in the queue.</li>
              <li>Master keeps the speed of the playing deck. Meet moves both decks to the speed halfway between them, and Fixed uses the speed you chose.</li>
              <li>Tracks loaded as audio start on a beat and crossfade over 4 to 32 bars. A track in the YouTube player is timed by the clock alone. No transition starts until the next deck is ready.</li>
            </ol>
          </section>
          <section className="shortcut-section">
            <h3>Keyboard</h3>
            <div><kbd>Q</kbd><span>Play / pause A</span><kbd>W</kbd><span>Play / pause B</span><kbd>Z</kbd><span>Sync A</span><kbd>X</kbd><span>Sync B</span><kbd>M</kbd><span>Mix now</span><kbd>← →</kbd><span>Crossfader</span></div>
          </section>
          <p className="privacy-note">Audio files never leave this device. YouTube links pass through the relay. Only your settings and the relay address are stored in this browser. Play music you have the right to use.</p>
          <a className="license-link" href={`${import.meta.env.BASE_URL}third-party-licenses.txt`} target="_blank" rel="noreferrer">OPEN-SOURCE LICENSES <ExternalLink size={12} /></a>
        </div>
      </section>
    </div>
  )
}
