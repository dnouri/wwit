import { useRef, useState } from 'react'
import { FileAudio, ListMusic, Music2, Plus, RadioTower, Trash2, X, Youtube } from 'lucide-react'
import { relayLabel } from '@/audio/relayConfig'
import { formatTime } from '@/audio/types'
import type { LibraryTrack } from '@/audio/types'
import type { usePartyMixer } from '@/hooks/usePartyMixer'
import type { useTrackDrag } from '@/hooks/useTrackDrag'
import { useDialogFocus } from './useDialogFocus'

interface Props {
  mixer: ReturnType<typeof usePartyMixer>
  mobileOpen: boolean
  /** A row is being dragged: the panel moves off the screen but stays mounted, so it keeps the pressed row. */
  dragging: boolean
  onDragBegin: (track: LibraryTrack, event: Parameters<ReturnType<typeof useTrackDrag>['begin']>[1]) => void
  onClose: () => void
  onDemo: () => void
  onOpenRelay: () => void
}

export default function QueuePanel({ mixer, mobileOpen, dragging, onDragBegin, onClose, onDemo, onOpenRelay }: Props) {
  const [links, setLinks] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)
  const panel = useRef<HTMLElement>(null)
  useDialogFocus(mobileOpen, onClose, panel)

  return (
    <aside ref={panel} className={`queue-panel ${mobileOpen ? 'mobile-open' : ''} ${dragging ? 'is-dragging' : ''}`} aria-label="Track queue" aria-hidden={!mobileOpen} inert={!mobileOpen} aria-modal={mobileOpen || undefined} role={mobileOpen ? 'dialog' : undefined}>
      <div className="queue-heading">
        <div><ListMusic size={17} /><h2>QUEUE</h2><span>{mixer.queue.length.toString().padStart(2, '0')}</span></div>
        <div>
          <button className="queue-close" onClick={onClose} aria-label="Close queue"><X size={20} /></button>
        </div>
      </div>

      <div className="queue-inputs">
        <input ref={fileInput} type="file" accept="audio/*,.mp3,.wav,.m4a,.ogg,.flac,.aac,.opus" multiple hidden onChange={(event) => { mixer.addFiles(Array.from(event.target.files || [])); event.target.value = '' }} />
        <button className="add-audio-button" onClick={() => fileInput.current?.click()}><FileAudio size={17} /> ADD FILES <Plus size={15} /></button>
        <form onSubmit={(event) => { event.preventDefault(); if (links.trim()) { mixer.addYouTubeLinks(links); setLinks('') } }}>
          <label htmlFor="youtube-links">YOUTUBE LINKS · ONE PER LINE</label>
          <textarea id="youtube-links" value={links} onChange={(event) => setLinks(event.target.value)} placeholder="https://youtube.com/watch?v=…" rows={2} />
          <button type="submit" className="add-links-button" disabled={!links.trim()}><Youtube size={16} /> ADD TO QUEUE</button>
        </form>
        <div className="relay-strip">
          <RadioTower size={15} />
          <span>RELAY · {mixer.relay ? relayLabel(mixer.relay) : 'NOT SET'}</span>
          {mixer.session && <span className="relay-session-flag" title="A YouTube session is loaded. Manage it under RELAY.">SESSION · {mixer.session.source === 'extension' ? 'EXTENSION' : 'FILE'}</span>}
          <button onClick={onOpenRelay} aria-label="Relay settings">{mixer.relay ? 'RELAY' : 'SET UP'}</button>
        </div>
      </div>

      <div className="queue-list" aria-live="polite">
        {!mixer.queue.length && (
          <div className="queue-empty">
            <Music2 size={25} strokeWidth={1.4} />
            <strong>Your next tracks land here.</strong>
            <p>Drop files or links anywhere, or start with two original loops.</p>
            <button onClick={onDemo}>TRY THE DEMO SET</button>
          </div>
        )}
        {mixer.queue.map((track, index) => (
          <article className="queue-track" key={track.id}>
            <div className="queue-drag-handle" tabIndex={-1} data-drag-handle onPointerDown={(event) => onDragBegin(track, event)} onDragStart={(event) => event.preventDefault()}>
              <div className="queue-index">{(index + 1).toString().padStart(2, '0')}</div>
              <div className="queue-track-icon">{track.kind === 'youtube' ? <Youtube size={16} /> : <Music2 size={16} />}</div>
              <div className="queue-track-copy">
                <h3>{track.title}</h3>
                <p>{track.artist}{track.bpm ? ` · ${track.bpm.toFixed(1)} BPM` : ''}{track.duration ? ` · ${formatTime(track.duration)}` : ''}</p>
              </div>
            </div>
            <div className="queue-load-buttons">
              <button onClick={() => { void mixer.loadTrack('A', track); onClose() }} aria-label={`Load ${track.title} on deck A`}>A</button>
              <button onClick={() => { void mixer.loadTrack('B', track); onClose() }} aria-label={`Load ${track.title} on deck B`}>B</button>
              <button className="queue-remove" onClick={() => mixer.removeFromQueue(track.id)} aria-label={`Remove ${track.title} from queue`}><Trash2 size={16} /></button>
            </div>
          </article>
        ))}
      </div>
      <div className="queue-footer">
        <span>FILES STAY ON THIS DEVICE · YOUTUBE VIA RELAY</span>
      </div>
      {/* CLEAR wipes the queue, so it has a row of its own under the note, neither beside that note nor beside the close button. */}
      {mixer.queue.length > 0 && <div className="queue-actions"><button className="icon-text-button" onClick={mixer.clearQueue}>CLEAR</button></div>}
    </aside>
  )
}
