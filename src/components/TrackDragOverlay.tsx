import { createPortal } from 'react-dom'
import type { DeckId } from '@/audio/types'
import type { DragTargetDeck } from '@/hooks/useTrackDrag'

export interface DeckDragStatus {
  loading: boolean
  playing: boolean
  /** Below 1024 pixels only one deck is on screen; a drop on the other one switches to it. */
  hidden: boolean
}

export interface Props {
  /** The drag state; the overlay is drawn only while a row is dragged. */
  state: { phase: 'dragging'; track: { title: string }; x: number; y: number; target: DragTargetDeck | null }
  decks: Record<DeckId, DeckDragStatus>
  /** The height of the strip over the header, where a release cancels. */
  cancelBand: number
}

/** What a release on this deck does, in one line. */
function zoneAction(deck: DeckId, status: DeckDragStatus): string {
  const name = `DECK ${deck}`
  if (status.hidden) return `${name} · SWITCHES DECK`
  if (status.loading) return `${name} · REPLACES A LOADING DECK`
  if (status.playing) return `${name} · REPLACES A PLAYING DECK`
  return `${name} · LOAD`
}

const ANNOUNCEMENT: Record<DragTargetDeck | 'none', string> = { A: 'Deck A', B: 'Deck B', none: 'Cancel' }

/**
 * The two halves of the screen a dragged queue track can land on, with the strip over the header that
 * cancels. It draws over the page and takes no pointer: the pressed row keeps the pointer, so nothing
 * here can be clicked, focused, or read by a screen reader other than the one live line.
 */
export default function TrackDragOverlay({ state, decks, cancelBand }: Props) {
  if (typeof document === 'undefined') return null
  const { x, y, target } = state
  const width = window.innerWidth
  const height = window.innerHeight
  const half = width / 2
  // The chip floats above the pointer, so a finger does not cover it. It is centred on the pointer and at
  // most 40% of the screen wide, so keeping its centre between 20% and 80% keeps it on the screen.
  const chipY = Math.max(cancelBand + 8, y - 40)
  const chipX = Math.min(width * 0.8, Math.max(width * 0.2, x))
  const zone = (deck: DragTargetDeck, left: number, span: number) => {
    const hovered = target === deck
    return (
      <div
        key={deck}
        className={`drag-zone drag-zone-${deck.toLowerCase()}${hovered ? ' is-active' : ''}`}
        data-drop-zone={deck}
        aria-hidden="true"
        style={{ left: left, top: cancelBand, width: span, height: height - cancelBand }}
      >
        <span className="drag-zone-letter">DECK {deck}</span>
        {hovered && <span className="drag-zone-action">{zoneAction(deck, decks[deck])}</span>}
      </div>
    )
  }
  return createPortal(
    <>
      <div className="track-drag-overlay" aria-hidden="true">
        <div className="drag-cancel-band" data-drop-zone="cancel" style={{ height: cancelBand }}>RELEASE TO CANCEL</div>
        {zone('A', 0, half)}
        {zone('B', half, width - half)}
        <div className="drag-chip" style={{ left: chipX, top: chipY }}>{state.track.title}</div>
      </div>
      {/* The live line sits outside the hidden overlay, so a screen reader still reads it. */}
      <div className="drag-live sr-only" role="status" aria-live="polite">{ANNOUNCEMENT[target ?? 'none']}</div>
    </>,
    document.body,
  )
}
