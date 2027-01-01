import { useEffect, useRef, type PointerEvent } from 'react'
import { effectiveBpm, formatRemaining, formatTime, type DeckId, type DeckState, type EngineDeckSnapshot } from '@/audio/types'

interface Props {
  deck: DeckState
  getSnapshot: (id: DeckId) => EngineDeckSnapshot
  onSeek: (seconds: number) => void
  onSeekBy: (seconds: number) => void
}

export default function JogWheel({ deck, getSnapshot, onSeek, onSeekBy }: Props) {
  const ring = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; position: number } | null>(null)
  const stateRef = useRef(deck)
  const snapshotRef = useRef(getSnapshot)

  useEffect(() => {
    stateRef.current = deck
    snapshotRef.current = getSnapshot
  }, [deck, getSnapshot])

  useEffect(() => {
    let frame = 0
    const update = () => {
      const current = stateRef.current
      if (ring.current) {
        const bpm = effectiveBpm(current) || 120
        const position = snapshotRef.current(current.id).position
        ring.current.style.transform = `rotate(${(position * bpm * 90) / 60}deg)`
      }
      frame = requestAnimationFrame(update)
    }
    frame = requestAnimationFrame(update)
    return () => cancelAnimationFrame(frame)
  }, [])

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!deck.track) return
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { x: event.clientX, position: getSnapshot(deck.id).position }
  }
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return
    const next = drag.current.position + (event.clientX - drag.current.x) * 0.025
    onSeek(Math.max(0, Math.min(deck.duration, next)))
  }

  return (
    <div
      className={`jog-wheel jog-${deck.id.toLowerCase()} ${!deck.track ? 'is-disabled' : ''}`}
      role="slider"
      tabIndex={deck.track ? 0 : -1}
      aria-label={`Deck ${deck.id} jog wheel. Drag to scrub.`}
      aria-valuemin={0}
      aria-valuemax={Math.round(deck.duration)}
      aria-valuenow={Math.round(deck.position)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={() => { drag.current = null }}
      onPointerCancel={() => { drag.current = null }}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault()
          onSeekBy(event.key === 'ArrowRight' ? 1 : -1)
        }
      }}
    >
      <div className="jog-ring" ref={ring}>
        {Array.from({ length: 12 }, (_, index) => <span key={index} style={{ transform: `rotate(${index * 30}deg)` }} />)}
      </div>
      <div className="jog-center">
        <span className="jog-deck-letter">{deck.id}</span>
        <strong>{formatTime(deck.position)}</strong>
        <span>{formatRemaining(deck)}</span>
        <small>DRAG TO SCRUB</small>
      </div>
    </div>
  )
}
