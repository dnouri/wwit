import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react'
import { AlertTriangle, Info, Plus } from 'lucide-react'
import { STAGE_LABEL, downloadPercent, isBufferDeck, relayCanFix, type DeckId, type DeckState, type EngineDeckSnapshot } from '@/audio/types'

interface Props {
  deck: DeckState
  peaks: Float32Array | null
  getSnapshot: (id: DeckId) => EngineDeckSnapshot
  onSeek: (seconds: number) => void
  onSeekBy: (seconds: number) => void
  onRetry?: () => void
  onOpenRelay?: () => void
  onOpenQueue: () => void
}

export default function Waveform({ deck, peaks, getSnapshot, onSeek, onSeekBy, onRetry, onOpenRelay, onOpenQueue }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const stateRef = useRef({ deck, peaks, getSnapshot })

  useEffect(() => {
    stateRef.current = { deck, peaks, getSnapshot }
  }, [deck, peaks, getSnapshot])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const context = canvas.getContext('2d')
    if (!context) return
    let frame = 0
    let width = 0
    let height = 0
    const resize = () => {
      const rect = canvas.getBoundingClientRect()
      const ratio = Math.min(2, window.devicePixelRatio || 1)
      width = rect.width
      height = rect.height
      canvas.width = Math.max(1, Math.round(width * ratio))
      canvas.height = Math.max(1, Math.round(height * ratio))
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
    }
    const observer = new ResizeObserver(resize)
    observer.observe(canvas)
    resize()

    const draw = () => {
      const { deck: current, peaks: currentPeaks, getSnapshot: snapshot } = stateRef.current
      context.clearRect(0, 0, width, height)
      if (!isBufferDeck(current) || !current.track || !currentPeaks || !current.duration) {
        frame = requestAnimationFrame(draw)
        return
      }
      const position = Math.min(current.duration, snapshot(current.id).position)
      const windowSeconds = Math.min(12, current.duration)
      const start = Math.max(0, Math.min(current.duration - windowSeconds, position - windowSeconds * 0.35))
      const accent = current.id === 'A' ? '212,255,0' : '0,229,255'
      const center = height / 2
      const playheadX = ((position - start) / windowSeconds) * width

      context.fillStyle = 'rgba(255,255,255,0.035)'
      context.fillRect(0, center - 0.5, width, 1)

      const base = current.bpmExact || current.bpm
      if (base) {
        const beatDuration = 60 / base
        const first = Math.floor((start - current.beatOffset) / beatDuration) - 1
        const last = Math.ceil((start + windowSeconds - current.beatOffset) / beatDuration) + 1
        for (let beat = first; beat <= last; beat += 1) {
          const time = current.beatOffset + beat * beatDuration
          const x = ((time - start) / windowSeconds) * width
          context.strokeStyle = beat % 4 === 0 ? 'rgba(255,255,255,0.17)' : 'rgba(255,255,255,0.065)'
          context.lineWidth = 1
          context.beginPath()
          context.moveTo(Math.round(x) + 0.5, 0)
          context.lineTo(Math.round(x) + 0.5, height)
          context.stroke()
        }
      }

      for (let x = 0; x < width; x += 2) {
        const time = start + (x / width) * windowSeconds
        const index = Math.floor((time / current.duration) * currentPeaks.length)
        const peak = currentPeaks[Math.max(0, Math.min(currentPeaks.length - 1, index))] || 0
        const amplitude = Math.max(1.5, peak * height * 0.44)
        const played = time <= position
        context.fillStyle = played ? `rgba(${accent},0.94)` : `rgba(${accent},0.28)`
        context.fillRect(x, center - amplitude, 1.4, amplitude * 2)
      }

      context.fillStyle = 'rgba(5,5,5,0.7)'
      context.fillRect(0, 0, Math.max(0, playheadX), height)
      context.fillStyle = '#f0f0f0'
      context.fillRect(Math.round(playheadX), 0, 1.5, height)
      frame = requestAnimationFrame(draw)
    }
    frame = requestAnimationFrame(draw)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [])

  const seekable = isBufferDeck(deck) && deck.duration > 0
  const seekFromPointer = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!seekable) return
    const rect = event.currentTarget.getBoundingClientRect()
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
    const windowSeconds = Math.min(12, deck.duration)
    const start = Math.max(0, Math.min(deck.duration - windowSeconds, deck.position - windowSeconds * 0.35))
    onSeek(start + ratio * windowSeconds)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLCanvasElement>) => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      onSeekBy(event.key === 'ArrowRight' ? 1 : -1)
    }
  }

  const { playback } = deck
  const loading = playback.kind === 'loading'
  const percent = loading ? downloadPercent(playback.progress) : null
  const failure = playback.kind === 'failed' ? playback.error : playback.kind === 'embed' ? playback.reason : null
  const showRelay = failure !== null && relayCanFix(failure.code)

  return (
    <div className={`waveform-wrap${loading ? ' is-loading' : ''}`}>
      <canvas
        ref={canvasRef}
        className="waveform-canvas"
        // The canvas is a slider only while the deck holds audio; under ADD A TRACK or RETRY there is nothing to slide.
        role={seekable ? 'slider' : undefined}
        tabIndex={seekable ? 0 : -1}
        aria-label={seekable ? `Deck ${deck.id} waveform and playhead` : undefined}
        aria-valuemin={seekable ? 0 : undefined}
        aria-valuemax={seekable ? Math.round(deck.duration) : undefined}
        aria-valuenow={seekable ? Math.round(deck.position) : undefined}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId)
          seekFromPointer(event)
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) seekFromPointer(event)
        }}
        onKeyDown={onKeyDown}
      />
      {!deck.track && <button className="waveform-empty" onClick={onOpenQueue}><Plus size={16} /> ADD A TRACK</button>}
      {loading && (
        <div className="waveform-progress" aria-hidden="true">
          <span className="waveform-progress-label">{STAGE_LABEL[playback.progress.stage]}</span>
          <span className="waveform-progress-track">
            <span className={`waveform-progress-fill${percent === null ? ' is-indeterminate' : ''}`} style={percent === null ? undefined : { width: `${percent}%` }} />
          </span>
        </div>
      )}
      {failure && (
        <div className="waveform-card" role="status">
          {playback.kind === 'embed' ? <Info size={15} /> : <AlertTriangle size={15} />}
          <p>{playback.kind === 'embed' && playback.playerError ? playback.playerError : failure.message}</p>
          <div className="waveform-card-actions">
            {onRetry && deck.track && <button onClick={onRetry}>RETRY</button>}
            {showRelay && onOpenRelay && <button onClick={onOpenRelay}>RELAY</button>}
          </div>
        </div>
      )}
    </div>
  )
}
