import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { LibraryTrack } from '@/audio/types'
import { headerHeight, resolveTarget, type DropTarget } from '@/components/dragTarget'

export type { DropTarget }

/**
 * A queue row lifted by a pointer. `pressed` is a press that has not become a drag yet; `dragging` names the
 * half of the screen the pointer is over. The hook never calls the mixer: it hands a release with a target
 * to `onDrop`, and anything else ends as `idle` with no load.
 */
export type TrackDragState =
  | { phase: 'idle' }
  | { phase: 'pressed'; track: LibraryTrack; pointerId: number; pointerType: string; x: number; y: number }
  | { phase: 'dragging'; track: LibraryTrack; pointerId: number; x: number; y: number; target: DropTarget }

export type DragTargetDeck = Exclude<DropTarget, null>

// A mouse lifts the row after this much travel. A finger needs this much sideways travel, so that a vertical
// swipe keeps scrolling the list, or a hold this long with less travel than `HOLD_STILL` under it.
const MOUSE_SLOP = 6
const TOUCH_SLOP = 12
const HOLD_MS = 300
const HOLD_STILL = 8

interface Session {
  pointerId: number
  detach: () => void
}

export function useTrackDrag(onDrop: (deck: DragTargetDeck, track: LibraryTrack) => void) {
  const [state, setState] = useState<TrackDragState>({ phase: 'idle' })
  const session = useRef<Session | null>(null)
  const drop = useRef(onDrop)
  useEffect(() => { drop.current = onDrop }, [onDrop])

  const finish = useCallback((next: TrackDragState) => {
    session.current?.detach()
    session.current = null
    setState(next)
  }, [])

  /** Ends the drag with no load. The queue stays as it is. */
  const cancel = useCallback(() => finish({ phase: 'idle' }), [finish])

  /** A press on a row's handle. A second pointer, or a mouse button other than the left one, is ignored. */
  const begin = (track: LibraryTrack, event: ReactPointerEvent<HTMLElement>) => {
    if (session.current) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    const element = event.currentTarget
    const { pointerId, pointerType } = event
    const isTouch = pointerType !== 'mouse'
    const origin = { x: event.clientX, y: event.clientY }
    const point = { ...origin }
    const targetOf = () => resolveTarget(point.x, point.y, window.innerWidth, window.innerHeight, headerHeight())
    let dragging = false
    let hold = 0

    const start = () => {
      if (!session.current) return
      window.clearTimeout(hold)
      dragging = true
      setState({ phase: 'dragging', track, pointerId, x: point.x, y: point.y, target: targetOf() })
    }
    const onMove = (moved: PointerEvent) => {
      if (moved.pointerId !== pointerId || !session.current) return
      point.x = moved.clientX
      point.y = moved.clientY
      const dx = point.x - origin.x
      const dy = point.y - origin.y
      const distance = Math.hypot(dx, dy)
      if (!dragging) {
        if (isTouch) {
          // A finger that has travelled this far is no longer holding still, so the hold cannot start the drag.
          if (distance > HOLD_STILL) window.clearTimeout(hold)
          if (Math.abs(dx) >= TOUCH_SLOP && Math.abs(dx) >= Math.abs(dy)) start()
        } else if (distance >= MOUSE_SLOP) start()
        if (!dragging) return
      }
      setState((previous) => previous.phase === 'dragging' ? { ...previous, x: point.x, y: point.y, target: targetOf() } : previous)
    }
    const onUp = (up: PointerEvent) => {
      if (up.pointerId !== pointerId || !session.current) return
      point.x = up.clientX
      point.y = up.clientY
      const wasDragging = dragging
      finish({ phase: 'idle' })
      if (!wasDragging) return
      const deck = targetOf()
      if (deck) drop.current(deck, track)
    }
    // A finger that has lifted a row must not let the page scroll the drag away. The listener is not passive,
    // so it can stop the scroll; it acts only once the row is lifted, so a vertical swipe still scrolls.
    const onTouchMove = (touch: TouchEvent) => { if (dragging) touch.preventDefault() }
    // Capture phase on the pressed element, so the event is stopped before the queue's own Escape listener
    // on the document closes the queue.
    const onKeyDown = (key: KeyboardEvent) => {
      if (key.key !== 'Escape') return
      key.preventDefault()
      key.stopPropagation()
      finish({ phase: 'idle' })
    }
    const onContextMenu = (menu: Event) => menu.preventDefault()
    const onCancel = () => finish({ phase: 'idle' })

    session.current = {
      pointerId,
      detach: () => {
        window.clearTimeout(hold)
        element.removeEventListener('pointermove', onMove)
        element.removeEventListener('pointerup', onUp)
        element.removeEventListener('pointercancel', onCancel)
        element.removeEventListener('lostpointercapture', onCancel)
        element.removeEventListener('touchmove', onTouchMove)
        element.removeEventListener('keydown', onKeyDown, true)
        element.removeEventListener('contextmenu', onContextMenu)
        window.removeEventListener('contextmenu', onContextMenu)
        window.removeEventListener('blur', onCancel)
        window.removeEventListener('resize', onCancel)
        window.removeEventListener('orientationchange', onCancel)
        try { if (element.hasPointerCapture(pointerId)) element.releasePointerCapture(pointerId) } catch { /* Already released. */ }
      },
    }
    element.addEventListener('pointermove', onMove)
    element.addEventListener('pointerup', onUp)
    element.addEventListener('pointercancel', onCancel)
    element.addEventListener('lostpointercapture', onCancel)
    element.addEventListener('touchmove', onTouchMove, { passive: false })
    element.addEventListener('keydown', onKeyDown, true)
    element.addEventListener('contextmenu', onContextMenu)
    window.addEventListener('contextmenu', onContextMenu)
    window.addEventListener('blur', onCancel)
    window.addEventListener('resize', onCancel)
    window.addEventListener('orientationchange', onCancel)

    // Focus moves to the handle, so Escape reaches it.
    element.focus({ preventScroll: true })
    try { element.setPointerCapture(pointerId) } catch { /* Capture is not available; the window listeners still end the drag. */ }
    if (isTouch) hold = window.setTimeout(start, HOLD_MS)
    setState({ phase: 'pressed', track, pointerId, pointerType, x: origin.x, y: origin.y })
  }

  return { state, begin, cancel }
}
