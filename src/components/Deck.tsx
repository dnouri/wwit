import { useState } from 'react'
import { AlertTriangle, Info, KeyRound, Link2, LoaderCircle, Pause, Play, Youtube } from 'lucide-react'
import Waveform from './Waveform'
import JogWheel from './JogWheel'
import LoadRing from './LoadRing'
import YouTubeDeck from './YouTubeDeck'
import { VerticalFader } from './Controls'
import { effectiveBpm, formatRemaining, isBufferDeck, isEmbedDeck, isPlayable, type DeckState } from '@/audio/types'
import type { usePartyMixer } from '@/hooks/usePartyMixer'

interface Props {
  deck: DeckState
  mixer: ReturnType<typeof usePartyMixer>
  onOpenRelay: () => void
  onOpenQueue: () => void
  mobileActive?: boolean
}

function BpmEditor({ deck, onChange }: { deck: DeckState; onChange: (bpm: number) => void }) {
  const [value, setValue] = useState(deck.bpm?.toFixed(1) || '')
  const commit = () => {
    const parsed = Number(value)
    if (Number.isFinite(parsed) && parsed >= 40 && parsed <= 240) onChange(parsed)
    else setValue(deck.bpm?.toFixed(1) || '')
  }
  return (
    <div className="bpm-editor">
      <input
        value={value}
        inputMode="decimal"
        aria-label={`Deck ${deck.id} BPM`}
        placeholder="— BPM"
        disabled={!isPlayable(deck)}
        onChange={(event) => setValue(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }}
      />
      {/* The unit goes with the number; a value that is not there yet is one quiet placeholder. */}
      {value.trim() && <span>BPM</span>}
    </div>
  )
}

function Eyebrow({ deck }: { deck: DeckState }) {
  const { playback, track } = deck
  // The eyebrow names what the deck plays and, when it matters, how: the YouTube player when the audio could not be fetched.
  // While a track loads it still names the source; the stage is said once, on the progress line under the waveform.
  const label = !track ? 'EMPTY'
    : playback.kind === 'failed' ? 'LOAD FAILED'
    : isEmbedDeck(deck) ? 'YOUTUBE PLAYER'
    : track.kind === 'youtube' ? 'YOUTUBE' : track.kind === 'demo' ? 'DEMO LOOP' : 'LOCAL FILE'
  const broken = playback.kind === 'failed' || (playback.kind === 'embed' && playback.playerError)
  return (
    <div className="deck-eyebrow" aria-live="polite">
      {track?.kind === 'youtube' ? <Youtube size={12} /> : null}
      <span>{label}</span>
      {deck.analysis === 'analyzing' && <LoaderCircle size={12} className="spin" />}
      {broken ? <AlertTriangle size={12} /> : isEmbedDeck(deck) ? <Info size={12} /> : null}
    </div>
  )
}

export default function Deck({ deck, mixer, onOpenRelay, onOpenQueue, mobileActive = true }: Props) {
  const { playback, track } = deck
  const loading = playback.kind === 'loading'
  const embed = isEmbedDeck(deck)
  const buffer = isBufferDeck(deck)
  const failed = playback.kind === 'failed'
  const playable = isPlayable(deck)
  const currentBpm = effectiveBpm(deck)
  const retry = track && (embed || failed) ? () => void mixer.loadTrack(deck.id, track, false, false) : undefined
  const displayTitle = track?.kind === 'youtube' && track.title === `YouTube · ${track.videoId}` ? 'YouTube video' : track?.title

  const subtitle = playback.kind === 'embed' && playback.playerError
    ? playback.reason.message
    : playback.kind === 'failed'
      ? playback.error.message
      : loading
        ? track?.kind === 'youtube' ? track.artist : track?.kind === 'local' ? 'Decoding on this device' : 'Synthesizing on this device'
        : track?.kind === 'youtube' && isEmbedDeck(deck) ? 'Plays in the YouTube player. Speed, EQ and loops are off.'
        : track?.artist

  // The subtitle over the player already says that the embed plays without speed, EQ and loops, so the caption
  // under the transport stays empty for an embed unless the subtitle says something else (a player error).
  const embedCaption = embed && !(playback.kind === 'embed' && !playback.playerError) ? 'Embed fallback · tempo assistance only' : ''
  const footnote = loading
    ? track?.kind === 'youtube' ? 'Full DSP starts when the audio arrives' : track?.kind === 'local' ? 'Decoding audio on this device' : 'Synthesizing the demo loop'
    : embed
      ? embedCaption
      : failed
        ? 'Retry, or drop another track'
        : deck.analysis === 'analyzing'
          ? 'Analyzing tempo and beat grid on this device'
          : deck.confidence != null
            ? `Beat grid ${Math.round(deck.confidence * 100)}%`
            : deck.bpm ? 'Manual beat grid · adjust BPM anytime' : ''

  return (
    <section
      id={`deck-panel-${deck.id}`}
      role="tabpanel"
      className={`deck-shell deck-${deck.id.toLowerCase()} ${mobileActive ? 'mobile-active' : ''} ${embed ? 'is-embed' : ''} ${embed || failed ? 'has-capability-drop' : ''}`}
      aria-label={`Deck ${deck.id}`}
      aria-busy={loading || undefined}
      onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'copy' }}
      onDrop={(event) => {
        event.preventDefault()
        event.stopPropagation()
        void mixer.dropOnDeck(deck.id, Array.from(event.dataTransfer.files), event.dataTransfer.getData('text/uri-list') || event.dataTransfer.getData('text/plain'))
      }}
    >
      <header className="deck-header">
        <div className={`deck-monogram ${deck.id === 'A' ? 'lime-bg' : 'cyan-bg'}`}>{deck.id}</div>
        <div className="deck-title-block">
          <Eyebrow deck={deck} />
          <h2>{displayTitle || `Deck ${deck.id} is empty`}</h2>
          {subtitle && <p>{subtitle}</p>}
        </div>
        {/* An empty deck has no tempo to show or edit, so the field is left out rather than shown as a dash. */}
        {track && <BpmEditor key={`${track.id}:${deck.bpm ?? ''}`} deck={deck} onChange={(bpm) => mixer.setManualBpm(deck.id, bpm)} />}
      </header>

      <Waveform
        deck={deck}
        peaks={mixer.getPeaks(deck.id)}
        getSnapshot={mixer.getVisualSnapshot}
        onSeek={(seconds) => void mixer.seekDeck(deck.id, seconds)}
        onSeekBy={(seconds) => void mixer.seekDeckBy(deck.id, seconds)}
        onRetry={retry}
        onOpenRelay={onOpenRelay}
        onOpenQueue={onOpenQueue}
      />

      <div className="deck-stage">
        <div className="deck-stage-main">
          {embed && track?.kind === 'youtube' ? (
            <YouTubeDeck
              ref={(instance) => mixer.registerYouTubeDeck(deck.id, instance)}
              deckId={deck.id}
              videoId={track.videoId}
              onReady={mixer.onYouTubeReady}
              onState={mixer.onYouTubeState}
              onError={mixer.onYouTubeError}
              onRate={mixer.onYouTubeRate}
            />
          ) : loading ? (
            <LoadRing deck={deck} progress={playback.progress} />
          ) : (
            <JogWheel deck={deck} getSnapshot={mixer.getVisualSnapshot} onSeek={(seconds) => void mixer.seekDeck(deck.id, seconds)} onSeekBy={(seconds) => void mixer.seekDeckBy(deck.id, seconds)} />
          )}
        </div>
        <VerticalFader
          label="TEMPO"
          value={deck.rate}
          min={0.75}
          max={1.25}
          step={0.001}
          defaultValue={1}
          display={`${deck.rate > 1 ? '+' : ''}${((deck.rate - 1) * 100).toFixed(1)}%`}
          onChange={(rate) => void mixer.changeRate(deck.id, rate)}
          disabled={!playable}
          accent={deck.id === 'A' ? 'lime' : 'cyan'}
        />
      </div>

      <div className="deck-readout">
        <div><span>EFFECTIVE</span><strong>{currentBpm ? currentBpm.toFixed(1) : '—'}</strong></div>
        <div><span>REMAINING</span><strong>{formatRemaining(deck)}</strong></div>
        <button className="text-control" onClick={() => mixer.tapTempo(deck.id)} disabled={!playable}>TAP BPM</button>
      </div>

      <div className="deck-button-grid">
        <button className={`deck-tool sync-button ${deck.syncEnabled ? 'is-active' : ''}`} onClick={() => void mixer.syncDeck(deck.id)} disabled={!playable}>
          <Link2 size={15} /> SYNC
        </button>
        <button
          className={`deck-tool ${buffer && deck.keyLock ? 'is-active' : ''}`}
          onClick={() => void mixer.toggleKeyLock(deck.id)}
          disabled={!buffer}
          title={embed ? 'Key lock needs the acquired audio. The embed fallback cannot hold a key.' : buffer ? 'Preserve musical key while tempo changes' : undefined}
        >
          <KeyRound size={15} /> KEY
        </button>
        <button className="deck-tool" onClick={() => void mixer.nudge(deck.id, -1)} disabled={!playable}>−1/16</button>
        <button className="deck-tool" onClick={() => void mixer.nudge(deck.id, 1)} disabled={!playable}>+1/16</button>
      </div>

      <div className="loop-row">
        <span>LOOP</span>
        {([4, 8, 16] as const).map((beats) => (
          <button key={beats} className={deck.loopBeats === beats ? 'is-active' : ''} onClick={() => void mixer.setLoop(deck.id, beats)} disabled={!buffer || !deck.bpm}>{beats}</button>
        ))}
        <button className="cue-set" onClick={() => mixer.setCue(deck.id)} disabled={!playable}>SET CUE</button>
      </div>

      <div className="transport-row">
        <button className="cue-button" onClick={() => void mixer.returnToCue(deck.id)} disabled={!playable}>CUE</button>
        <button className={`play-button play-${deck.id.toLowerCase()}`} onClick={() => void mixer.togglePlay(deck.id)} disabled={!playable} aria-label={deck.playing ? `Pause deck ${deck.id}` : `Play deck ${deck.id}`}>
          {deck.playing ? <Pause size={22} fill="currentColor" /> : <Play size={22} fill="currentColor" />}
          <span>{deck.playing ? 'PAUSE' : 'PLAY'}</span>
        </button>
      </div>

      <div className="deck-footnote">{footnote}</div>
    </section>
  )
}
