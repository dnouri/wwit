import { useEffect, useRef } from 'react'
import { Knob, VerticalFader } from './Controls'
import { isBufferDeck, isEmbedDeck, type DeckId, type DeckState, type EngineDeckSnapshot } from '@/audio/types'

interface Props {
  deck: DeckState
  onChange: (key: 'low' | 'mid' | 'high' | 'filter' | 'trim' | 'level', value: number) => void
  getSnapshot: (id: DeckId) => EngineDeckSnapshot
  /** The compact mixer already names its deck in its own small heading. */
  compact?: boolean
}

export default function ChannelStrip({ deck, onChange, getSnapshot, compact = false }: Props) {
  const meter = useRef<HTMLDivElement>(null)
  const stateRef = useRef({ deck, getSnapshot })
  // EQ, filter, and the meter act on samples, so they exist only while a deck has samples.
  const hasSignal = isBufferDeck(deck)
  // With samples the strip is named after its deck; without them, the space stays empty until there is something to say.
  const label = hasSignal ? `DECK ${deck.id}` : isEmbedDeck(deck) ? 'VOLUME' : deck.playback.kind === 'loading' ? 'LOADING' : ''

  useEffect(() => {
    stateRef.current = { deck, getSnapshot }
  }, [deck, getSnapshot])

  useEffect(() => {
    let frame = 0
    const update = () => {
      const { deck: current, getSnapshot: snapshot } = stateRef.current
      if (meter.current) {
        const level = isBufferDeck(current) ? snapshot(current.id).level : 0
        const segments = meter.current.children
        for (let index = 0; index < segments.length; index += 1) {
          const active = level > index / segments.length
          ;(segments[index] as HTMLElement).style.opacity = active ? '1' : '0.16'
        }
      }
      frame = requestAnimationFrame(update)
    }
    frame = requestAnimationFrame(update)
    return () => cancelAnimationFrame(frame)
  }, [])

  return (
    <div className={`channel-strip channel-${deck.id.toLowerCase()}`}>
      {!compact && (
        <div className="channel-heading">
          <strong>{label}</strong>
        </div>
      )}
      <div className="eq-row">
        <Knob label="HIGH" value={deck.high} min={-28} max={8} display={`${deck.high > 0 ? '+' : ''}${deck.high.toFixed(0)}`} onChange={(value) => onChange('high', value)} disabled={!hasSignal} accent={deck.id === 'A' ? 'lime' : 'cyan'} />
        <Knob label="MID" value={deck.mid} min={-28} max={8} display={`${deck.mid > 0 ? '+' : ''}${deck.mid.toFixed(0)}`} onChange={(value) => onChange('mid', value)} disabled={!hasSignal} accent={deck.id === 'A' ? 'lime' : 'cyan'} />
        <Knob label="LOW" value={deck.low} min={-28} max={8} display={`${deck.low > 0 ? '+' : ''}${deck.low.toFixed(0)}`} onChange={(value) => onChange('low', value)} disabled={!hasSignal} accent={deck.id === 'A' ? 'lime' : 'cyan'} />
      </div>
      <div className="filter-row">
        <Knob label="FILTER" value={deck.filter} min={-1} max={1} display={Math.abs(deck.filter) < 0.02 ? 'OFF' : deck.filter > 0 ? 'HPF' : 'LPF'} onChange={(value) => onChange('filter', value)} disabled={!hasSignal} accent={deck.id === 'A' ? 'lime' : 'cyan'} />
        <Knob label="TRIM" value={deck.trim} min={0} max={1.5} defaultValue={0.8} display={`${Math.round(deck.trim * 100)}%`} onChange={(value) => onChange('trim', value)} accent={deck.id === 'A' ? 'lime' : 'cyan'} />
      </div>
      <div className="channel-bottom">
        <VerticalFader label="LEVEL" value={deck.level} min={0} max={1} defaultValue={0.85} display={`${Math.round(deck.level * 100)}`} onChange={(value) => onChange('level', value)} accent={deck.id === 'A' ? 'lime' : 'cyan'} compact />
        <div className="vu-wrap" aria-label={hasSignal ? `Deck ${deck.id} output level` : `Deck ${deck.id} output level unavailable`}>
          <div className="vu-meter" ref={meter}>
            {Array.from({ length: 10 }, (_, index) => <span key={index} className={index > 7 ? 'vu-hot' : ''} />)}
          </div>
          {/* The label under the meter names the scale it shows; without samples there is no reading to name. */}
          <small>{hasSignal ? 'PEAK' : ''}</small>
        </div>
      </div>
    </div>
  )
}
