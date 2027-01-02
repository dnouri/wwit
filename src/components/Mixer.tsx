import { Sparkles } from 'lucide-react'
import ChannelStrip from './ChannelStrip'
import { Crossfader, Knob } from './Controls'
import type { DeckState } from '@/audio/types'
import type { usePartyMixer } from '@/hooks/usePartyMixer'

interface Props {
  decks: DeckState[]
  mixer: ReturnType<typeof usePartyMixer>
  mobileDeck?: 'A' | 'B'
  compact?: boolean
}

export default function Mixer({ decks, mixer, mobileDeck, compact = false }: Props) {
  const visibleDecks = mobileDeck ? decks.filter((deck) => deck.id === mobileDeck) : decks
  return (
    <section className={`mixer-shell ${compact ? 'mixer-compact' : ''}`} aria-label="Mixer">
      <div className="mixer-heading">
        <span>{mobileDeck ? `DECK ${mobileDeck}` : 'MIXER'}</span>
        <Knob label="MASTER" value={mixer.settings.master} min={0} max={1} defaultValue={0.9} display={`${Math.round(mixer.settings.master * 100)}%`} onChange={mixer.changeMaster} />
      </div>

      <div className={`mixer-channels ${mobileDeck ? 'single-channel' : ''}`}>
        {visibleDecks.map((deck) => (
          <ChannelStrip key={deck.id} deck={deck} compact={compact} onChange={(key, value) => mixer.changeDeckValue(deck.id, key, value)} getSnapshot={mixer.getVisualSnapshot} />
        ))}
      </div>

      {!compact && (
        <div className="sync-strategy">
          <div className="section-label">TEMPO STRATEGY</div>
          <div className="segmented-control three-wide">
            {(['master', 'middle', 'fixed'] as const).map((mode) => (
              <button key={mode} className={mixer.settings.syncMode === mode ? 'is-active' : ''} onClick={() => mixer.changeSyncMode(mode)}>
                {mode === 'master' ? 'MASTER' : mode === 'middle' ? 'MEET' : 'FIXED'}
              </button>
            ))}
          </div>
          {mixer.settings.syncMode === 'fixed' && (
            <label className="fixed-bpm-field">FIXED BPM
              <input type="number" min="60" max="200" value={mixer.settings.fixedBpm} onChange={(event) => mixer.changeFixedBpm(Number(event.target.value))} />
            </label>
          )}
          <div className="transition-options">
            <label>TRANSITION
              <select value={mixer.settings.transitionBars} onChange={(event) => mixer.changeTransitionBars(Number(event.target.value) as 4 | 8 | 16 | 32)}>
                <option value="4">4 bars</option>
                <option value="8">8 bars</option>
                <option value="16">16 bars</option>
                <option value="32">32 bars</option>
              </select>
            </label>
            <button className={`instant-toggle ${mixer.settings.instantSync ? 'is-active' : ''}`} onClick={mixer.toggleInstantSync} aria-pressed={mixer.settings.instantSync}>
              {mixer.settings.instantSync ? 'INSTANT' : 'RAMPED'}
            </button>
          </div>
          <button className="mix-now-button" onClick={mixer.mixNow} disabled={!decks.some((deck) => deck.playing)} title={!decks.some((deck) => deck.playing) ? 'Start one deck before mixing' : undefined}><Sparkles size={16} /> MIX NOW</button>
          <p className="auto-status" aria-live="polite">{mixer.autoStatus}</p>
        </div>
      )}

      <Crossfader value={mixer.settings.crossfader} onChange={mixer.changeCrossfader} notice={compact ? mixer.notice : undefined} />
    </section>
  )
}
