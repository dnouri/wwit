import { LoaderCircle } from 'lucide-react'
import { STAGE_LABEL, downloadPercent, type DeckState, type LoadProgress } from '@/audio/types'

const CIRCUMFERENCE = 2 * Math.PI * 92

function KindNote({ deck }: { deck: DeckState }) {
  if (deck.track?.kind === 'youtube') return <small>YOUTUBE AUDIO</small>
  if (deck.track?.kind === 'local') return <small>LOCAL FILE</small>
  return <small>SYNTHESIZING</small>
}

/** The stage placeholder while a track is prepared: a determinate arc once bytes arrive, a moving one before. */
export default function LoadRing({ deck, progress }: { deck: DeckState; progress: LoadProgress }) {
  const percent = downloadPercent(progress)
  const dash = percent === null ? `${CIRCUMFERENCE * 0.24} ${CIRCUMFERENCE}` : `${(CIRCUMFERENCE * percent) / 100} ${CIRCUMFERENCE}`
  return (
    <div
      className={`load-ring load-${deck.id.toLowerCase()}`}
      role="progressbar"
      aria-label={`Deck ${deck.id} is ${STAGE_LABEL[progress.stage].toLowerCase()}`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent ?? undefined}
    >
      <svg viewBox="0 0 200 200" aria-hidden="true">
        <circle className="load-ring-track" cx="100" cy="100" r="92" />
        <circle className={`load-ring-value${percent === null ? ' is-indeterminate' : ''}`} cx="100" cy="100" r="92" style={{ strokeDasharray: dash }} />
      </svg>
      <div className="load-ring-center">
        {percent === null && <LoaderCircle size={20} className="spin" />}
        <strong>{percent === null ? STAGE_LABEL[progress.stage] : `${percent}%`}</strong>
        <KindNote deck={deck} />
      </div>
    </div>
  )
}
