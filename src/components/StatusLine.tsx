import type { Notice } from '@/hooks/usePartyMixer'

interface Props {
  notice: Notice | null
  /** `header` is the copy in the header's centre slot; `bar` is the top line of the fixed crossfader bar. One is shown at a time, by width. */
  copy: 'header' | 'bar'
}

/**
 * The one place a notice appears. The element is always present, so a screen reader learns of each notice as it
 * arrives; its space is reserved, so a notice never moves the layout. The stylesheets decide which copy is visible.
 */
export default function StatusLine({ notice, copy }: Props) {
  return (
    <div className={`status-line status-line-${copy}`}>
      <p role="status" aria-live="polite" data-kind={notice?.kind ?? 'info'}>{notice?.text ?? ''}</p>
    </div>
  )
}
