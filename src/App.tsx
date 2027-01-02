import { useEffect, useRef, useState } from 'react'
import { CircleHelp, ListMusic, Pause, Play, Sparkles } from 'lucide-react'
import Deck from '@/components/Deck'
import Mixer from '@/components/Mixer'
import QueuePanel from '@/components/QueuePanel'
import HelpDialog from '@/components/HelpDialog'
import RelayDialog from '@/components/RelayDialog'
import StatusLine from '@/components/StatusLine'
import TrackDragOverlay from '@/components/TrackDragOverlay'
import { headerHeight } from '@/components/dragTarget'
import { downloadPercent } from '@/audio/types'
import { usePartyMixer } from '@/hooks/usePartyMixer'
import { useTrackDrag } from '@/hooks/useTrackDrag'
import './App.css'

export default function App() {
  const mixer = usePartyMixer()
  const [mobileDeck, setMobileDeck] = useState<'A' | 'B'>('A')
  const [queueOpen, setQueueOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [relayOpen, setRelayOpen] = useState(false)
  const mixerRef = useRef(mixer)
  const modalOpenRef = useRef(false)
  const empty = mixer.decks.every((deck) => !deck.track)
  // A dragged queue row lands on the deck of the half of the screen it is released over. The A and B buttons
  // on each row remain the plain path, and the one for the keyboard.
  // Below 1024 pixels one deck is on screen; the other is reached through its tab.
  const narrow = () => window.matchMedia('(max-width: 1023px)').matches
  const drag = useTrackDrag((deck, track) => {
    void mixerRef.current.loadTrack(deck, track)
    setQueueOpen(false)
    if (narrow()) setMobileDeck(deck)
  })
  const openRelay = () => {
    setQueueOpen(false)
    setRelayOpen(true)
  }

  useEffect(() => {
    mixerRef.current = mixer
    modalOpenRef.current = helpOpen || relayOpen || queueOpen
  }, [mixer, helpOpen, relayOpen, queueOpen])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable || target.closest('[role="slider"], [role="tab"]') || modalOpenRef.current) return
      const controls = mixerRef.current
      const key = event.key.toLowerCase()
      if (event.repeat && ['q', 'w', 'z', 'x', 'm'].includes(key)) return
      if (key === 'q') void controls.togglePlay('A')
      else if (key === 'w') void controls.togglePlay('B')
      else if (key === 'z') void controls.syncDeck('A')
      else if (key === 'x') void controls.syncDeck('B')
      else if (key === 'm') controls.mixNow()
      else if (event.key === 'ArrowLeft') { event.preventDefault(); controls.changeCrossfader(controls.settings.crossfader - 0.03) }
      else if (event.key === 'ArrowRight') { event.preventDefault(); controls.changeCrossfader(controls.settings.crossfader + 0.03) }
      else if (event.key === 'Escape') setQueueOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  return (
    <div
      className="app-shell"
      onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'copy' }}
      onDrop={(event) => {
        event.preventDefault()
        const files = Array.from(event.dataTransfer.files)
        if (files.length) mixer.addFiles(files)
        else mixer.addYouTubeLinks(event.dataTransfer.getData('text/uri-list') || event.dataTransfer.getData('text/plain'))
      }}
    >
      <header className="topbar">
        <a className="brand" href="#mixer" aria-label="WWIT, Whose World Is This? mixer home">
          <img className="brand-lockup" src={`${import.meta.env.BASE_URL}brand/logo.svg`} alt="WWIT" width="216" height="36" />
        </a>
        <StatusLine notice={mixer.notice} copy="header" />
        <nav className="top-actions" aria-label="Mixer actions">
          <button className="queue-nav-button" onClick={() => setQueueOpen(true)}><ListMusic size={17} /><span>QUEUE</span><b>{mixer.queue.length}</b></button>
          <button className={`auto-mix-button ${mixer.autoMix ? 'is-active' : ''}`} onClick={mixer.toggleAutoMix}>
            {mixer.autoMix ? <Pause size={16} /> : <Sparkles size={16} />}<span>{mixer.autoMix ? 'AUTO ON' : 'AUTO MIX'}</span>
          </button>
          <button className="help-button" onClick={() => setHelpOpen(true)} aria-label="Open mixer help"><CircleHelp size={19} /></button>
        </nav>
      </header>

      <section className={`start-strip${empty ? '' : ' is-collapsed'}`} aria-hidden={!empty} inert={!empty}>
        <div className="start-strip-inner">
          <div className="start-strip-content">
            <button onClick={() => void mixer.loadDemoSet()}><Play size={15} fill="currentColor" /> TRY DEMO SET</button>
          </div>
        </div>
      </section>

      <div className="mobile-deck-tabs" role="tablist" aria-label="Active deck">
        {(['A', 'B'] as const).map((id) => {
          const deck = mixer.decks.find((candidate) => candidate.id === id)
          const loading = deck?.playback.kind === 'loading'
          const percent = deck?.playback.kind === 'loading' ? downloadPercent(deck.playback.progress) : null
          const needsAttention = deck?.playback.kind === 'failed' || deck?.playback.kind === 'embed'
          return (
            <button
              key={id}
              id={`deck-tab-${id}`}
              role="tab"
              aria-selected={mobileDeck === id}
              aria-controls={`deck-panel-${id}`}
              aria-busy={loading || undefined}
              tabIndex={mobileDeck === id ? 0 : -1}
              className={mobileDeck === id ? 'is-active' : ''}
              onClick={() => setMobileDeck(id)}
              onKeyDown={(event) => {
                const next = event.key === 'Home' ? 'A' : event.key === 'End' ? 'B' : event.key === 'ArrowLeft' || event.key === 'ArrowRight' ? (id === 'A' ? 'B' : 'A') : null
                if (!next) return
                event.preventDefault()
                event.stopPropagation()
                setMobileDeck(next)
                document.getElementById(`deck-tab-${next}`)?.focus()
              }}
            >
              DECK {id}
              {deck?.playing && <span className="playing-dot" />}
              {needsAttention && <span className="attention-dot" />}
              {loading && <span className="tab-loading" aria-hidden="true"><span className={percent === null ? 'is-indeterminate' : ''} style={percent === null ? undefined : { width: `${percent}%` }} /></span>}
              <span className="sr-only">{deck?.playing ? ', playing' : ''}{needsAttention ? ', needs attention' : ''}{loading ? ', loading' : ''}</span>
            </button>
          )
        })}
      </div>

      <main className="app-main" id="mixer">
        <div className="performance-grid">
          <Deck deck={mixer.decks[0]} mixer={mixer} onOpenRelay={openRelay} onOpenQueue={() => setQueueOpen(true)} mobileActive={mobileDeck === 'A'} />
          <Mixer decks={mixer.decks} mixer={mixer} />
          <Deck deck={mixer.decks[1]} mixer={mixer} onOpenRelay={openRelay} onOpenQueue={() => setQueueOpen(true)} mobileActive={mobileDeck === 'B'} />
        </div>
        <div className="mobile-mixer"><Mixer decks={mixer.decks} mixer={mixer} mobileDeck={mobileDeck} compact /></div>
        <div id="queue"><QueuePanel mixer={mixer} mobileOpen={queueOpen} dragging={drag.state.phase === 'dragging'} onDragBegin={drag.begin} onClose={() => setQueueOpen(false)} onDemo={() => { void mixer.loadDemoSet(); setQueueOpen(false) }} onOpenRelay={openRelay} /></div>
      </main>
      {/* From 720 pixels the open queue covers only part of the page, so the rest is dimmed behind it like the page behind a dialog. The scrim takes no focus; a press on it closes the queue. */}
      {queueOpen && <div className="queue-scrim" aria-hidden="true" onClick={() => setQueueOpen(false)} />}

      <footer className="app-footer"><span>LOCAL FILES · YOUTUBE VIA YOUR RELAY · NO AUDIO UPLOADS</span><button onClick={() => setHelpOpen(true)}>SOURCE CAPABILITIES</button></footer>
      {drag.state.phase === 'dragging' && (
        <TrackDragOverlay
          state={drag.state}
          cancelBand={headerHeight()}
          decks={{
            A: { loading: mixer.decks[0].playback.kind === 'loading', playing: mixer.decks[0].playing, hidden: narrow() && mobileDeck !== 'A' },
            B: { loading: mixer.decks[1].playback.kind === 'loading', playing: mixer.decks[1].playing, hidden: narrow() && mobileDeck !== 'B' },
          }}
        />
      )}
      <HelpDialog open={helpOpen} onClose={() => setHelpOpen(false)} />
      <RelayDialog open={relayOpen} onClose={() => setRelayOpen(false)} onSaved={mixer.relayChanged} onSession={mixer.changeYouTubeSession} notify={mixer.notify} />
    </div>
  )
}
