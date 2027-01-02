import { useRef, type KeyboardEvent, type PointerEvent } from 'react'
import StatusLine from './StatusLine'
import type { Notice } from '@/hooks/usePartyMixer'

interface KnobProps {
  label: string
  value: number
  min: number
  max: number
  step?: number
  defaultValue?: number
  display: string
  onChange: (value: number) => void
  disabled?: boolean
  accent?: 'lime' | 'cyan'
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

export function Knob({ label, value, min, max, step = 0.01, defaultValue = 0, display, onChange, disabled, accent = 'lime' }: KnobProps) {
  const drag = useRef<{ y: number; value: number } | null>(null)
  const norm = (value - min) / (max - min)
  const angle = -135 + norm * 270

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (disabled) return
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { y: event.clientY, value }
  }
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current || disabled) return
    const sensitivity = event.shiftKey ? 600 : 180
    const delta = ((drag.current.y - event.clientY) / sensitivity) * (max - min)
    onChange(clamp(drag.current.value + delta, min, max))
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return
    const direction = event.key === 'ArrowUp' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowDown' || event.key === 'ArrowLeft' ? -1 : 0
    if (direction) {
      event.preventDefault()
      onChange(clamp(value + direction * step * (event.shiftKey ? 0.1 : 1), min, max))
    } else if (event.key === 'Home') onChange(defaultValue)
  }

  return (
    <div className={`knob-control ${disabled ? 'is-disabled' : ''}`}>
      <div
        className={`knob knob-${accent}`}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={Number(value.toFixed(2))}
        aria-valuetext={display}
        aria-disabled={disabled}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={() => { drag.current = null }}
        onPointerCancel={() => { drag.current = null }}
        onKeyDown={onKeyDown}
        onDoubleClick={() => !disabled && onChange(defaultValue)}
      >
        <span className="knob-indicator" style={{ transform: `rotate(${angle}deg)` }} />
      </div>
      <span className="control-label">{label}</span>
      <span className="control-value">{display}</span>
    </div>
  )
}

interface FaderProps {
  label: string
  value: number
  min: number
  max: number
  step?: number
  defaultValue?: number
  display: string
  onChange: (value: number) => void
  disabled?: boolean
  accent?: 'lime' | 'cyan'
  compact?: boolean
}

export function VerticalFader({ label, value, min, max, step = 0.001, defaultValue = 1, display, onChange, disabled, accent = 'lime', compact }: FaderProps) {
  const track = useRef<HTMLDivElement>(null)
  const norm = (value - min) / (max - min)
  const updateFromPointer = (event: PointerEvent<HTMLDivElement>) => {
    const rect = track.current?.getBoundingClientRect()
    if (!rect) return
    const next = 1 - clamp((event.clientY - rect.top) / rect.height, 0, 1)
    onChange(min + next * (max - min))
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const direction = event.key === 'ArrowUp' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowDown' || event.key === 'ArrowLeft' ? -1 : 0
    if (direction) {
      event.preventDefault()
      onChange(clamp(value + direction * step * (event.shiftKey ? 0.1 : 1), min, max))
    } else if (event.key === 'Home') onChange(defaultValue)
  }

  return (
    <div className={`vertical-fader-control ${compact ? 'is-compact' : ''} ${disabled ? 'is-disabled' : ''}`}>
      <span className="control-value">{display}</span>
      <div
        ref={track}
        className={`vertical-fader-track fader-${accent}`}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={Number(value.toFixed(3))}
        aria-valuetext={display}
        aria-disabled={disabled}
        onPointerDown={(event) => {
          if (disabled) return
          event.currentTarget.setPointerCapture(event.pointerId)
          updateFromPointer(event)
        }}
        onPointerMove={(event) => {
          if (!disabled && event.currentTarget.hasPointerCapture(event.pointerId)) updateFromPointer(event)
        }}
        onKeyDown={onKeyDown}
        onDoubleClick={() => !disabled && onChange(defaultValue)}
      >
        <span className="fader-center" />
        <span className="fader-handle" style={{ bottom: `calc(${norm * 100}% - 13px)` }} />
      </div>
      <span className="control-label">{label}</span>
    </div>
  )
}

interface CrossfaderProps {
  value: number
  onChange: (value: number) => void
  /** On the compact mixer the bar is fixed and carries the status line above the fader. */
  notice?: Notice | null
}

export function Crossfader({ value, onChange, notice }: CrossfaderProps) {
  return (
    <div className="crossfader-control">
      {notice !== undefined && <StatusLine notice={notice} copy="bar" />}
      <span className="cross-deck-label lime-text">A</span>
      <div className="crossfader-track-wrap">
        <input
          type="range"
          min="0"
          max="1"
          step="0.001"
          value={value}
          aria-label="Crossfader"
          onChange={(event) => onChange(Number(event.target.value))}
          className="crossfader-input"
        />
        <div className="crossfader-marks"><span>CUT</span><span>BLEND</span><span>CUT</span></div>
      </div>
      <span className="cross-deck-label cyan-text">B</span>
    </div>
  )
}
