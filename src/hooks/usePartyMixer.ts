import { useEffect, useRef, useState } from 'react'
import { analyzeSamples } from '@/audio/analysis'
import { MixerAudioEngine } from '@/audio/engine'
import { readRelayConfig, relayLabel } from '@/audio/relayConfig'
import { requestConnectorCookies } from '@/audio/youtubeConnector'
import { readYouTubeSession, readSession, saveYouTubeSession, sessionSummary } from '@/audio/youtubeSession'
import { createTrackLoader, isAbort, type TrackLoader } from '@/audio/trackLoader'
import { parseYouTubeUrl } from '@/audio/youtube'
import { createYtDlpRuntimeFactory } from '@/audio/ytDlpRuntime'
import { createYouTubeAcquisition, type AcquisitionDeps } from '@/audio/youtubeAcquisition'
import type { FakeMode } from '@/audio/acquireFake'
import type { YouTubeDeckHandle } from '@/components/YouTubeDeck'
import {
  STAGE_LABEL, downloadPercent, effectiveBpm, initialDeck, isBufferDeck, isEmbedDeck, isPlayable, otherDeck, readyForMix, wallSecondsLeft,
  youTubeTitleIsProvisional, type DeckId, type DeckPlayback, type DeckState, type EngineDeckSnapshot, type LibraryTrack, type LoadProgress, type MixerSettings, type SyncMode, type UserError, type YouTubeSession, type YouTubeSessionSource,
} from '@/audio/types'

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const uid = () => crypto.randomUUID()
// A track title is shortened for the status line, which has room for one sentence and no more.
const shortTitle = (title: string) => title.length > 28 ? `${title.slice(0, 27).trimEnd()}…` : title
const sentence = (start: string, end: string) => (start.length + 1 + end.length <= NOTICE_LENGTH ? `${start} ${end}` : start)
const cleanFilename = (name: string) => name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim()
const youTubeTrack = (videoId: string, label?: string): LibraryTrack => ({
  id: uid(), kind: 'youtube', videoId, title: label ?? `YouTube · ${videoId}`, ...(label ? { label } : {}), artist: 'Title loads with the audio', source: `https://www.youtube.com/watch?v=${videoId}`,
})
// The one track a fresh queue starts with. The label names it until YouTube's metadata replaces the title.
const SEEDED_TRACK = { videoId: 'e5PnuIRnJW8', label: 'The World Is Yours' }

// `?acquire=<mode>` replaces the yt-dlp engine with the lazy fake in acquireFake.ts, for browser checks.
const FAKE_MODES: readonly FakeMode[] = ['ok', 'slow', 'timeout', 'fail:unavailable', 'fail:download', 'fail:relay', 'fail:relay-missing', 'fail:decode']
function fakeAcquisitionFor(search: string) {
  const mode = FAKE_MODES.find((candidate) => candidate === new URLSearchParams(search).get('acquire'))
  if (!mode) return undefined
  // The stand-in engine notes what the acquisition handed it: whether a session arrived and whether it holds a
  // YouTube login. The cookie text and the file name are left out, as they are everywhere outside the engine.
  const deps: AcquisitionDeps = {
    runtimeFactory: (_relay, _signal, session) => {
      const info = session ? sessionSummary(session) : null
      window.__wwitFakeSessions = [...(window.__wwitFakeSessions ?? []), session ? { received: true, addedAt: session.addedAt, source: session.source, signedIn: info?.signedIn, count: info?.count, names: readSession(session.text).names } : { received: false }]
      return import('@/audio/acquireFake').then((fake) => fake.createFakeRuntime(mode))
    },
    probe: async () => ({ ok: true }),
    ...(mode === 'timeout' ? { timeouts: { stallMs: 800 } } : {}),
  }
  return { mode, deps }
}

function acquisitionFor(search: string): AcquisitionDeps {
  const params = new URLSearchParams(search)
  const fake = fakeAcquisitionFor(search)
  if (fake) return fake.deps
  // With ?verify=1, yt-dlp's own output is mirrored to the console for the browser checks.
  return params.get('verify') === '1' ? { runtimeFactory: createYtDlpRuntimeFactory({ log: (line, stream) => console.debug(`[yt-dlp ${stream}] ${line}`) }) } : {}
}

/** One line in the status line. A new notice replaces the one before it. */
export type Notice = { id: number; text: string; kind: 'info' | 'warning' }

type PlayOrigin = 'manual' | 'auto'
interface PlayRequest { origin: PlayOrigin; load: number; sentAt?: number }
interface Transition { from: DeckId; to: DeckId; startedIncoming: boolean; fading: boolean }
const side = (id: DeckId) => id === 'A' ? 0 : 1
const PLAY_CONFIRMATION_MS = 4000
/** A notice leaves the status line this long after the last one arrived. */
const NOTICE_MS = 6000
/** The status line holds about this many characters on its two lines; a notice with more drops its second part. */
const NOTICE_LENGTH = 64
const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms))

interface DeckReading extends EngineDeckSnapshot, Pick<DeckState, 'analysis' | 'bpm' | 'bpmExact' | 'confidence' | 'duration' | 'ended' | 'loopBeats' | 'keyLock' | 'syncEnabled' | 'rate'> {
  playback: DeckPlayback['kind']
  playerReady: boolean
  enginePlaying: boolean
  progress: LoadProgress | null
  title: string | null
  source: LibraryTrack['kind'] | null
  playerError: string | null
  peaksMax: number
}

interface MixerReading {
  a: DeckReading
  b: DeckReading
  crossfader: number
  transitioning: boolean
  autoMix: boolean
  autoStatus: string
  /** The text of the notice in the status line, or null when none is shown. */
  notice: string | null
  relay: string | null
  /** Whether a YouTube session is loaded, where it came from, and whether it holds a YouTube login. Never the cookies themselves. */
  session: { loaded: boolean; signedIn: boolean; count: number; source: YouTubeSessionSource | null }
}

/** What a stand-in engine was handed, for the checks of the session import: facts and cookie names, never a value. */
interface FakeSessionReading { received: boolean; signedIn?: boolean; count?: number; addedAt?: number; source?: YouTubeSessionSource; names?: string[] }

declare global {
  interface Window {
    __wwitTest?: () => MixerReading
    /** Stand-in engine only: one entry per engine the acquisition started. */
    __wwitFakeSessions?: FakeSessionReading[]
    /** Verify mode only: the live AudioContext, so checks can observe the audio thread itself. */
    __wwitAudioContext?: () => AudioContext | Promise<AudioContext>
  }
}

export function usePartyMixer() {
  const [fake] = useState(() => fakeAcquisitionFor(location.search))
  // Every reader of the relay goes through here, so the interface and the loader always agree.
  function currentRelay() {
    return fake?.mode === 'fail:relay-missing' ? undefined : readRelayConfig()
  }

  const [engine] = useState(() => new MixerAudioEngine())
  const [loader] = useState<TrackLoader>(() => createTrackLoader({ engine, acquisition: createYouTubeAcquisition(acquisitionFor(location.search)) }))
  const [decks, setDecks] = useState<DeckState[]>([initialDeck('A'), initialDeck('B')])
  const decksRef = useRef(decks)
  // Seeks the engine has not applied yet. Until it has, the position sampler must not pull the deck back.
  const pendingSeeks = useRef<Record<DeckId, number>>({ A: 0, B: 0 })
  // The fake engine of a `?acquire=` check could only invent metadata for the seeded video, so those pages start empty.
  const [queue, setQueue] = useState<LibraryTrack[]>(() => fake ? [] : [youTubeTrack(SEEDED_TRACK.videoId, SEEDED_TRACK.label)])
  const queueRef = useRef(queue)
  const [settings, setSettings] = useState<MixerSettings>(() => {
    const defaults: MixerSettings = { crossfader: 0.5, master: 0.9, syncMode: 'master', fixedBpm: 120, transitionBars: 8, instantSync: false }
    try {
      const saved = JSON.parse(localStorage.getItem('wwit-settings') || '{}') as Partial<MixerSettings>
      return {
        ...defaults,
        syncMode: saved.syncMode === 'middle' || saved.syncMode === 'fixed' ? saved.syncMode : 'master',
        fixedBpm: typeof saved.fixedBpm === 'number' ? clamp(saved.fixedBpm, 60, 200) : 120,
        transitionBars: saved.transitionBars === 4 || saved.transitionBars === 16 || saved.transitionBars === 32 ? saved.transitionBars : 8,
        instantSync: typeof saved.instantSync === 'boolean' ? saved.instantSync : false,
      }
    } catch {
      return defaults
    }
  })
  const settingsRef = useRef(settings)
  const [relay, setRelay] = useState(() => currentRelay())
  const relayRef = useRef(relay)
  // The session a job starts with is the one it keeps. A change while a job runs applies to the next job and to
  // the engine it boots, which is why the acquisition keys its engine on the session's `addedAt`.
  const [session, setSession] = useState<YouTubeSession | null>(() => readYouTubeSession())
  const sessionRef = useRef(session)
  const sessionInfoRef = useRef(sessionSummary(session))
  // REMOVE clears the extension session for this page; it is not asked for again until the page is reloaded.
  const extensionDeclined = useRef(false)
  const adoptSession = useRef<(next: YouTubeSession | null) => void>(() => {})
  const [autoMix, setAutoMix] = useState(false)
  const autoMixRef = useRef(autoMix)
  const [autoStatus, setAutoStatus] = useState('Ready when you are')
  const autoStatusRef = useRef(autoStatus)
  const [notice, setNotice] = useState<Notice | null>(null)
  const noticeRef = useRef<Notice | null>(null)
  const noticeTimer = useRef<number | null>(null)
  const noticeId = useRef(0)
  const ytRefs = useRef<Record<DeckId, YouTubeDeckHandle | null>>({ A: null, B: null })
  const peaksRef = useRef(new Map<DeckId, Float32Array>())
  const loadTokens = useRef<Record<DeckId, number>>({ A: 0, B: 0 })
  const loadAborts = useRef<Record<DeckId, AbortController | null>>({ A: null, B: null })
  const pendingPlay = useRef<Record<DeckId, PlayRequest | null>>({ A: null, B: null })
  const tapTimes = useRef<Record<DeckId, number[]>>({ A: [], B: [] })
  const transition = useRef<Transition | null>(null)
  const autoTickRef = useRef<() => void>(() => undefined)

  const commitDecks = (updater: (current: DeckState[]) => DeckState[]) => {
    const next = updater(decksRef.current)
    decksRef.current = next
    setDecks(next)
  }
  const commitQueue = (updater: (current: LibraryTrack[]) => LibraryTrack[]) => {
    const next = updater(queueRef.current)
    queueRef.current = next
    setQueue(next)
  }
  const commitSettings = (patch: Partial<MixerSettings>) => {
    const next = { ...settingsRef.current, ...patch }
    settingsRef.current = next
    setSettings(next)
  }
  const updateDeck = (id: DeckId, patch: Partial<DeckState>) => commitDecks((current) => current.map((deck) => deck.id === id ? { ...deck, ...patch } : deck))
  const getDeck = (id: DeckId) => decksRef.current.find((deck) => deck.id === id)!

  useEffect(() => {
    relayRef.current = relay
    autoStatusRef.current = autoStatus
  }, [relay, autoStatus])

  useEffect(() => () => { if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current) }, [])

  // An installed connector is the default on browsers that keep one: its session is taken at page start,
  // without opening the dialog. A stored file session stays; a page reload asks again.
  useEffect(() => {
    if (sessionRef.current) return
    let cancelled = false
    void requestConnectorCookies().then((result) => {
      if (cancelled || !result.ok || sessionRef.current || extensionDeclined.current) return
      adoptSession.current(result.session)
    })
    return () => { cancelled = true }
  }, [])
  adoptSession.current = changeYouTubeSession

  /** Puts one line in the status line. A new notice replaces the old one, and the line empties six seconds after the last. */
  function notify(text: string, kind: 'info' | 'warning' = 'info') {
    const next: Notice = { id: ++noticeId.current, text, kind }
    noticeRef.current = next
    setNotice(next)
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current)
    noticeTimer.current = window.setTimeout(() => {
      noticeTimer.current = null
      if (noticeRef.current?.id === next.id) {
        noticeRef.current = null
        setNotice(null)
      }
    }, NOTICE_MS)
  }

  function registerYouTubeDeck(id: DeckId, instance: YouTubeDeckHandle | null) {
    ytRefs.current[id] = instance
  }

  function addFiles(files: File[]) {
    const supported = files.filter((file) => file.type.startsWith('audio/') || /\.(mp3|wav|ogg|oga|m4a|aac|flac|opus)$/i.test(file.name))
    if (!supported.length) {
      notify('No playable audio files. Use MP3, WAV, M4A, OGG, FLAC, AAC or Opus.', 'warning')
      return
    }
    const tracks = supported.map((file): LibraryTrack => ({ id: uid(), kind: 'local', title: cleanFilename(file.name) || 'Untitled track', artist: 'Your file', source: file.name, file }))
    commitQueue((current) => [...current, ...tracks])
    notify(`${tracks.length} ${tracks.length === 1 ? 'track added' : 'tracks added'}. Load a deck or turn on Auto mix.`)
  }

  function addYouTubeLinks(text: string) {
    const tokens = text.split(/\s+/).map((token) => token.trim()).filter(Boolean)
    const tracks: LibraryTrack[] = []
    let rejected = 0
    for (const token of tokens) {
      const videoId = parseYouTubeUrl(token)
      if (!videoId) { rejected += 1; continue }
      tracks.push(youTubeTrack(videoId))
    }
    if (tracks.length) {
      commitQueue((current) => [...current, ...tracks])
      notify(`${tracks.length} YouTube ${tracks.length === 1 ? 'link added' : 'links added'}.`)
      // Starting the engine now saves its boot time when the first link reaches a deck.
      void loader.warm(currentRelay(), sessionRef.current)
    }
    if (rejected) notify(`${rejected} ${rejected === 1 ? 'link skipped' : 'links skipped'}. Use single YouTube video links.`, 'warning')
  }

  function removeFromQueue(id: string) { commitQueue((current) => current.filter((track) => track.id !== id)) }
  function clearQueue() { commitQueue(() => []) }

  async function stopDeck(id: DeckId) {
    pendingPlay.current[id] = null
    ytRefs.current[id]?.pause()
    await engine.pause(id)
  }

  async function pauseDeck(id: DeckId) {
    const token = loadTokens.current[id]
    await stopDeck(id)
    if (token === loadTokens.current[id] && !pendingPlay.current[id]) updateDeck(id, { playing: false })
  }

  // Loading a deck hands the buffer's samples to the audio engine, so analysis copies its slice up front.
  function sliceForAnalysis(buffer: AudioBuffer) {
    const sampleCount = Math.min(buffer.length, Math.floor(buffer.sampleRate * 120))
    return { samples: buffer.getChannelData(0).slice(0, sampleCount), sampleRate: buffer.sampleRate }
  }

  async function analyze(id: DeckId, track: LibraryTrack, input: { samples: Float32Array; sampleRate: number }) {
    const token = loadTokens.current[id]
    try {
      const result = await analyzeSamples(input.samples, input.sampleRate)
      if (token !== loadTokens.current[id]) return
      updateDeck(id, { analysis: 'ready', ...result })
      commitQueue((current) => current.map((item) => item.id === track.id ? { ...item, ...result } : item))
    } catch {
      if (token !== loadTokens.current[id]) return
      updateDeck(id, { analysis: 'failed' })
      notify(`${shortTitle(track.title)}: BPM needs a hand. Tap the tempo.`, 'warning')
    }
  }

  async function loadTrack(id: DeckId, track: LibraryTrack, autoplay: PlayOrigin | false = false, consume = true) {
    if (transition.current) {
      cancelTransition(id)
      setAutoStatus(`Transition cancelled · loading deck ${id}`)
    }
    const token = ++loadTokens.current[id]
    loadAborts.current[id]?.abort()
    const controller = new AbortController()
    loadAborts.current[id] = controller
    const previous = getDeck(id)
    const isCurrent = () => token === loadTokens.current[id]
    peaksRef.current.delete(id)
    const stopped = stopDeck(id)
    const request = autoplay ? { origin: autoplay, load: token } : null
    pendingPlay.current[id] = request
    // Set before the first await, so Auto mix sees the deck as loading and never starts a second load.
    updateDeck(id, {
      ...initialDeck(id), track,
      playback: { kind: 'loading', progress: { stage: track.kind === 'local' ? 'decoding' : track.kind === 'demo' ? 'preparing' : 'checking' } },
      duration: track.duration || 0, bpm: track.bpm, bpmExact: track.bpmExact,
      beatOffset: track.beatOffset || 0, confidence: track.confidence,
      analysis: track.kind === 'youtube' ? 'idle' : track.bpm ? 'ready' : 'analyzing',
      rate: 1, keyLock: previous.keyLock, low: previous.low, mid: previous.mid, high: previous.high,
      filter: previous.filter, trim: previous.trim, level: previous.level,
    })
    if (consume) commitQueue((current) => current.filter((item) => item.id !== track.id))
    try {
      await stopped
      if (!isCurrent()) return
      // An extension session is read again from the browser before each acquisition.
      const session = track.kind === 'youtube' ? await sessionForAcquisition(controller.signal) : null
      if (!isCurrent()) return
      const prepared = await loader.prepare(track, {
        relay: track.kind === 'youtube' ? currentRelay() : undefined,
        session,
        signal: controller.signal,
        onProgress: (progress) => { if (isCurrent()) updateDeck(id, { playback: { kind: 'loading', progress } }) },
        onMetadata: (metadata) => {
          if (isCurrent()) updateDeck(id, { track: { ...track, title: metadata.title, artist: metadata.artist, duration: metadata.duration } })
        },
      })
      if (!isCurrent()) return
      if (prepared.kind === 'embed') {
        updateDeck(id, { track: prepared.track, playback: { kind: 'embed', ready: false, reason: prepared.reason }, analysis: 'idle', duration: prepared.track.duration || 0 })
        return
      }
      const analysis = track.bpm ? null : sliceForAnalysis(prepared.audio)
      await engine.loadBuffer(id, prepared.audio, 1, getDeck(id).keyLock)
      if (!isCurrent()) return
      peaksRef.current.set(id, prepared.peaks)
      const deck = getDeck(id)
      updateDeck(id, { track: prepared.track, playback: { kind: 'buffer' }, duration: prepared.audio.duration, position: 0, analysis: track.bpm ? 'ready' : 'analyzing' })
      engine.setEq(id, 'low', deck.low)
      engine.setEq(id, 'mid', deck.mid)
      engine.setEq(id, 'high', deck.high)
      engine.setFilter(id, deck.filter)
      engine.setTrim(id, deck.trim)
      engine.setLevel(id, deck.level)
      engine.setCrossfader(settingsRef.current.crossfader)
      if (request && pendingPlay.current[id] === request) await playDeck(id, request.origin)
      if (isCurrent() && analysis) await analyze(id, track, analysis)
    } catch (error) {
      if (!isCurrent() || isAbort(error)) return
      if (track.kind === 'youtube') {
        // Acquisition succeeded but the engine could not take the samples; the embed still plays.
        const reason: UserError = { code: 'playback', message: 'The audio engine could not play this track. The embed takes over.' }
        updateDeck(id, { playback: { kind: 'embed', ready: false, reason }, analysis: 'idle' })
        return
      }
      pendingPlay.current[id] = null
      const message = error instanceof Error ? error.message : 'The audio format is not supported by this browser.'
      updateDeck(id, { playback: { kind: 'failed', error: { code: 'invalid-audio', message } }, analysis: 'failed', playing: false })
      notify(sentence(`${shortTitle(track.title)} could not be loaded.`, message), 'warning')
    } finally {
      if (isCurrent()) loadAborts.current[id] = null
    }
  }

  function makeDemoTrack(demoId: 'midnight' | 'chrome'): LibraryTrack {
    const midnight = demoId === 'midnight'
    return { id: uid(), kind: 'demo', demoId, title: midnight ? 'Neon District' : 'Glass Transit', artist: 'Demo loop', source: 'Generated on this device', bpm: midnight ? 120 : 126, bpmExact: midnight ? 120 : 126, beatOffset: 0, confidence: 1, duration: midnight ? 32 : (64 * 60) / 126 }
  }

  async function loadDemoSet() {
    const first = makeDemoTrack('midnight')
    const second = makeDemoTrack('chrome')
    commitQueue((current) => [...current, makeDemoTrack('midnight'), makeDemoTrack('chrome')])
    await Promise.all([loadTrack('A', first, false, false), loadTrack('B', second, false, false)])
    notify('Demo set loaded. Press play on A, then Sync on B.')
  }

  async function playDeck(id: DeckId, origin: PlayOrigin = 'manual') {
    const deck = getDeck(id)
    if (deck.playback.kind === 'empty') {
      const next = queueRef.current[0]
      if (next) await loadTrack(id, next, origin)
      return
    }
    if (!isPlayable(deck)) return
    const request: PlayRequest = { origin, load: loadTokens.current[id] }
    pendingPlay.current[id] = request
    if (deck.ended) {
      await seekDeck(id, 0)
      if (pendingPlay.current[id] !== request) return
    }
    if (isEmbedDeck(deck)) {
      if (deck.playback.ready) {
        request.sentAt = performance.now()
        ytRefs.current[id]?.play()
      }
      return
    }
    try {
      const entry = syncedEntry(deck, getDeck(otherDeck(id)))
      if (entry) {
        await engine.seek(id, entry.position)
        if (pendingPlay.current[id] !== request) return
      }
      await engine.play(id, deck.rate, deck.keyLock, entry?.delay)
      if (request.load !== loadTokens.current[id]) { await engine.pause(id); return }
      if (pendingPlay.current[id] === request) updateDeck(id, { playing: true, ended: false, position: entry?.position ?? getDeck(id).position })
    } finally {
      if (pendingPlay.current[id] === request) pendingPlay.current[id] = null
    }
  }

  async function togglePlay(id: DeckId) {
    if (getDeck(id).playing || pendingPlay.current[id]) await pauseDeck(id)
    else await playDeck(id)
  }

  function desiredTempoRates(targetId: DeckId) {
    const target = getDeck(targetId)
    const source = getDeck(otherDeck(targetId))
    const sourceBase = source.bpmExact || source.bpm
    const targetBase = target.bpmExact || target.bpm
    if (!sourceBase || !targetBase) return null
    const sourceEffective = sourceBase * source.rate
    const targetEffective = targetBase * target.rate
    const mode = settingsRef.current.syncMode
    const desired = mode === 'fixed' ? settingsRef.current.fixedBpm : mode === 'middle' ? (sourceEffective + targetEffective) / 2 : sourceEffective
    const rates: Partial<Record<DeckId, number>> = { [targetId]: desired / targetBase }
    if (mode !== 'master') rates[source.id] = desired / sourceBase
    return rates
  }

  async function applyTempoTargets(targetId: DeckId, glideOverride?: number) {
    const rates = desiredTempoRates(targetId)
    if (!rates) return false
    const glide = glideOverride ?? (settingsRef.current.instantSync ? 0 : 1.5)
    const { A, B } = loadTokens.current
    for (const [id, requestedRate] of Object.entries(rates) as Array<[DeckId, number]>) {
      const deck = getDeck(id)
      if (!isPlayable(deck)) continue
      const rate = clamp(requestedRate, 0.65, 1.5)
      if (Math.abs(rate - requestedRate) > 0.001) notify('Tempo change is too large. The deck stays in its safe range.', 'warning')
      if (isEmbedDeck(deck)) ytRefs.current[id]?.setRate(rate)
      else await engine.setRate(id, rate, deck.keyLock, glide)
      if (loadTokens.current.A !== A || loadTokens.current.B !== B) return false
      updateDeck(id, { rate })
    }
    return true
  }

  function beatPhase(deck: DeckState) {
    const base = deck.bpmExact || deck.bpm
    if (!base) return 0
    return (((deck.position - deck.beatOffset) / (60 / base)) % 1 + 1) % 1
  }

  async function alignPhase(id: DeckId) {
    const target = getDeck(id)
    const source = getDeck(otherDeck(id))
    const targetBase = target.bpmExact || target.bpm
    if (!isBufferDeck(target) || !isBufferDeck(source) || !targetBase) return
    const targetBeat = 60 / targetBase
    const phase = beatPhase({ ...source, position: engine.getSnapshot(source.id).position })
    const position = engine.getSnapshot(id).position
    const currentBeat = Math.floor((position - target.beatOffset) / targetBeat)
    let aligned = target.beatOffset + (currentBeat + phase) * targetBeat
    if (aligned - position > targetBeat / 2) aligned -= targetBeat
    if (position - aligned > targetBeat / 2) aligned += targetBeat
    await seekDeck(id, aligned)
  }

  function syncedEntry(target: DeckState, source: DeckState) {
    if (!target.syncEnabled || !source.playing || !isBufferDeck(source)) return
    const targetBase = target.bpmExact || target.bpm
    const sourceBase = source.bpmExact || source.bpm
    if (!targetBase || !sourceBase) return
    const sourcePhase = beatPhase({ ...source, position: engine.getSnapshot(source.id).position })
    const delay = Math.max(0.025, (1 - sourcePhase) * (60 / sourceBase) / source.rate)
    const targetBeat = 60 / targetBase
    const position = engine.getSnapshot(target.id).position
    const nextBeat = Math.max(0, Math.ceil((position - target.beatOffset) / targetBeat))
    return { position: target.beatOffset + nextBeat * targetBeat, delay }
  }

  async function syncDeck(id: DeckId) {
    const target = getDeck(id)
    const source = getDeck(otherDeck(id))
    if (!target.track || !source.track || !isPlayable(target) || !isPlayable(source)) { notify('Load both decks to sync.'); return }
    if (!await applyTempoTargets(id)) {
      notify('Both decks need a BPM. Wait, tap the tempo, or edit it.', 'warning')
      return
    }
    const bufferPair = isBufferDeck(target) && isBufferDeck(source)
    updateDeck(id, { syncEnabled: bufferPair })
    if (bufferPair) {
      if (target.playing && source.playing) await alignPhase(id)
      notify(`Deck ${id} synced. ${target.playing ? 'Tempo and beat phase aligned.' : 'Play will enter on the next beat.'}`)
    } else notify('Tempo assistance only. No beat grid, so align the phase by ear.', 'warning')
  }

  async function nudge(id: DeckId, direction: -1 | 1) {
    const deck = getDeck(id)
    if (!isPlayable(deck)) return
    const base = deck.bpmExact || deck.bpm
    const amount = direction * (base ? 60 / base / 16 : 0.04)
    await seekDeck(id, getVisualSnapshot(id).position + amount)
  }

  async function changeRate(id: DeckId, rate: number) {
    const deck = getDeck(id)
    if (!isPlayable(deck)) return
    const token = loadTokens.current[id]
    if (isEmbedDeck(deck)) ytRefs.current[id]?.setRate(rate)
    else await engine.setRate(id, rate, deck.keyLock)
    if (token !== loadTokens.current[id]) return
    updateDeck(id, { rate })
    if (getDeck(otherDeck(id)).syncEnabled) void applyTempoTargets(otherDeck(id), 0)
  }

  async function toggleKeyLock(id: DeckId) {
    const deck = getDeck(id)
    if (!isBufferDeck(deck)) return
    const keyLock = !deck.keyLock
    updateDeck(id, { keyLock })
    await engine.setRate(id, deck.rate, keyLock)
  }

  function updateYouTubeVolumes() {
    for (const id of ['A', 'B'] as DeckId[]) {
      const deck = getDeck(id)
      if (!isEmbedDeck(deck)) continue
      const cross = id === 'A' ? Math.cos(settingsRef.current.crossfader * Math.PI * 0.5) : Math.sin(settingsRef.current.crossfader * Math.PI * 0.5)
      ytRefs.current[id]?.setVolume(clamp(deck.trim * deck.level * cross * settingsRef.current.master, 0, 1))
    }
  }

  function changeDeckValue(id: DeckId, key: 'low' | 'mid' | 'high' | 'filter' | 'trim' | 'level', value: number) {
    updateDeck(id, { [key]: value })
    if (key === 'low' || key === 'mid' || key === 'high') engine.setEq(id, key, value)
    else if (key === 'filter') engine.setFilter(id, value)
    else if (key === 'trim') engine.setTrim(id, value)
    else engine.setLevel(id, value)
    updateYouTubeVolumes()
  }

  function changeCrossfader(value: number) { commitSettings({ crossfader: clamp(value, 0, 1) }); engine.setCrossfader(value); updateYouTubeVolumes() }
  function changeMaster(value: number) { commitSettings({ master: clamp(value, 0, 1) }); engine.setMaster(value); updateYouTubeVolumes() }
  function changeSyncMode(syncMode: SyncMode) { commitSettings({ syncMode }) }
  function changeFixedBpm(fixedBpm: number) { commitSettings({ fixedBpm: clamp(fixedBpm, 60, 200) }) }
  function changeTransitionBars(transitionBars: 4 | 8 | 16 | 32) { commitSettings({ transitionBars }) }
  function toggleInstantSync() { commitSettings({ instantSync: !settingsRef.current.instantSync }) }

  function setManualBpm(id: DeckId, bpm: number) {
    bpm = clamp(bpm, 40, 240)
    updateDeck(id, { bpm: Math.round(bpm * 100) / 100, bpmExact: bpm, analysis: 'ready', confidence: null })
  }

  function tapTempo(id: DeckId) {
    const now = performance.now()
    const previous = tapTimes.current[id]
    const recent = previous.filter((time) => now - time < 2400)
    if (previous.length && now - previous[previous.length - 1] > 2400) recent.length = 0
    recent.push(now)
    tapTimes.current[id] = recent.slice(-6)
    if (recent.length >= 2) {
      const intervals = recent.slice(1).map((time, index) => time - recent[index])
      const average = intervals.reduce((sum, value) => sum + value, 0) / intervals.length
      setManualBpm(id, 60000 / average)
    }
  }

  function setCue(id: DeckId) {
    const deck = getDeck(id)
    const position = isEmbedDeck(deck) ? ytRefs.current[id]?.getPosition() || 0 : engine.getSnapshot(id).position
    updateDeck(id, { cuePoint: position })
    notify(`Cue set on deck ${id}.`)
  }

  async function returnToCue(id: DeckId) {
    const deck = getDeck(id)
    if (!isPlayable(deck)) return
    const token = loadTokens.current[id]
    await pauseDeck(id)
    if (token === loadTokens.current[id]) await seekDeck(id, deck.cuePoint)
  }

  async function setLoop(id: DeckId, beats: 0 | 4 | 8 | 16) {
    const deck = getDeck(id)
    if (!isBufferDeck(deck)) return
    const loopBeats = deck.loopBeats === beats ? 0 : beats
    updateDeck(id, { loopBeats })
    const base = deck.bpmExact || deck.bpm
    if (!loopBeats || !base) { await engine.setLoop(id, 0, 0); return }
    const beatDuration = 60 / base
    const position = engine.getSnapshot(id).position
    const start = deck.beatOffset + Math.floor((position - deck.beatOffset) / beatDuration) * beatDuration
    await engine.setLoop(id, Math.max(0, start), Math.max(0, start) + loopBeats * beatDuration)
  }

  function onYouTubeReady(id: DeckId, title: string, artist: string, duration: number) {
    const deck = getDeck(id)
    const track = deck.track
    if (!isEmbedDeck(deck) || deck.playback.playerError || track?.kind !== 'youtube') return
    // The player's own data is the fallback when acquisition never reached the video's metadata.
    const untitled = youTubeTitleIsProvisional(track)
    const named = { ...track, title: untitled && title ? title : track.title, artist: untitled ? artist || track.artist : track.artist, duration: duration || track.duration }
    updateDeck(id, { track: named, duration: named.duration || 0, playback: { ...deck.playback, ready: true } })
    updateYouTubeVolumes()
    const request = pendingPlay.current[id]
    if (request?.load !== loadTokens.current[id]) return
    if (request.origin === 'manual' || (autoMixRef.current && readyForMix(getDeck(id)))) {
      request.sentAt = performance.now()
      ytRefs.current[id]?.play()
    } else pendingPlay.current[id] = null
  }

  function onYouTubeState(id: DeckId, playing: boolean, ended = false) {
    const deck = getDeck(id)
    if (!isEmbedDeck(deck) || !deck.playback.ready) return
    if (playing || ended) pendingPlay.current[id] = null
    updateDeck(id, { playing, ended: ended || (deck.ended && !playing) })
    if (ended) window.setTimeout(() => autoTickRef.current(), 30)
  }

  function onYouTubeError(id: DeckId, message: string) {
    const deck = getDeck(id)
    if (!isEmbedDeck(deck)) return
    pendingPlay.current[id] = null
    updateDeck(id, { playing: false, playback: { ...deck.playback, ready: false, playerError: message } })
    notify(sentence(`Deck ${id} could not fall back to the YouTube player.`, message), 'warning')
    if (autoMixRef.current) window.setTimeout(() => autoTickRef.current(), 60)
  }

  function onYouTubeRate(id: DeckId, rate: number) {
    const deck = getDeck(id)
    if (isEmbedDeck(deck) && Math.abs(deck.rate - rate) > 0.001) updateDeck(id, { rate })
  }

  function transitionDuration(from: DeckState) {
    const bpm = effectiveBpm(from) || 120
    return (settingsRef.current.transitionBars * 4 * 60) / bpm
  }

  const loadOutcome = (deck: DeckState) => deck.playback.kind === 'embed' ? ` · ${deck.playback.reason.message}` : ''

  function loadingLabel(deck: DeckState) {
    if (deck.playback.kind !== 'loading') return ''
    const { progress } = deck.playback
    return ` · ${progress.stage === 'downloading' && progress.total ? `${STAGE_LABEL.downloading} ${downloadPercent(progress)}%` : STAGE_LABEL[progress.stage]}`
  }

  function cancelTransition(replacing?: DeckId) {
    const active = transition.current
    if (!active) return
    transition.current = null
    const live = active.from !== replacing && getDeck(active.from).playing ? active.from : active.to
    if (active.fading && live !== replacing && getDeck(live).playing) changeCrossfader(side(live))
    if (active.startedIncoming && active.to !== replacing && live !== active.to) {
      void pauseDeck(active.to).catch(() => notify(`Could not pause deck ${active.to}.`, 'warning'))
    }
  }

  async function runTransition(fromId: DeckId, toId: DeckId, origin: PlayOrigin = 'manual') {
    const from = getDeck(fromId)
    const incoming = getDeck(toId)
    if (transition.current || !from.playing || !readyForMix(incoming)) return
    const active: Transition = { from: fromId, to: toId, startedIncoming: false, fading: false }
    transition.current = active
    const current = () => transition.current === active
    const fadeSeconds = () => Math.min(transitionDuration(getDeck(fromId)), wallSecondsLeft(getDeck(fromId)))
    try {
      const bufferPair = isBufferDeck(from) && isBufferDeck(incoming)
      const matched = await applyTempoTargets(toId, settingsRef.current.instantSync ? 0 : fadeSeconds())
      if (!current()) return
      if (matched) updateDeck(toId, { syncEnabled: bufferPair })
      else if (!bufferPair) notify('Timed YouTube transition. Tap BPM on both decks; phase is manual.', 'warning')

      if (!getDeck(toId).playing) {
        active.startedIncoming = true
        await playDeck(toId, origin)
      }
      if (!current()) return
      if (isEmbedDeck(incoming)) {
        setAutoStatus(`Waiting for playback on deck ${toId}`)
        const deadline = performance.now() + PLAY_CONFIRMATION_MS
        while (current() && readyForMix(getDeck(toId)) && !getDeck(toId).playing && performance.now() < deadline) await wait(50)
      }
      if (!current()) return
      if (!getDeck(toId).playing) {
        if (origin === 'auto' && readyForMix(getDeck(toId))) toggleAutoMix()
        setAutoStatus(`Deck ${toId} did not start · press Play to retry`)
        return
      }

      active.fading = true
      setAutoStatus(`Blending ${fromId} → ${toId} · ${settingsRef.current.transitionBars} bars`)
      const startCross = settingsRef.current.crossfader
      const duration = fadeSeconds() * 1000
      const startTime = performance.now()
      while (current() && getDeck(toId).playing) {
        const progress = duration ? Math.min(1, (performance.now() - startTime) / duration) : 1
        const eased = progress * progress * (3 - 2 * progress)
        changeCrossfader(startCross + (side(toId) - startCross) * eased)
        if (progress === 1) break
        await wait(50)
      }
      if (!current() || !getDeck(toId).playing) return
      await pauseDeck(fromId)
      if (!current()) return
      if (origin === 'auto') updateDeck(fromId, { ended: true })
      transition.current = null
      setAutoStatus(`Deck ${toId} is live · ${queueRef.current.length ? 'watching the outro' : 'add another track'}`)
      if (autoMixRef.current) loadNextOnto(fromId)
    } catch {
      if (current()) notify(`Could not mix into deck ${toId}.`, 'warning')
    } finally {
      if (current()) {
        cancelTransition()
        if (active.fading) setAutoStatus('Transition cancelled')
      }
    }
  }

  function loadNextOnto(id: DeckId, autoplay: PlayOrigin | false = false) {
    const next = queueRef.current[0]
    if (next) void loadTrack(id, next, autoplay)
    return Boolean(next)
  }

  function autoTick() {
    if (!autoMixRef.current || transition.current) return
    const decks = decksRef.current
    const playing = decks.filter((deck) => deck.playing)
    if (!playing.length) {
      const ready = decks.find(readyForMix)
      if (ready) {
        const request = pendingPlay.current[ready.id]
        if (!request) {
          changeCrossfader(side(ready.id))
          void playDeck(ready.id, 'auto')
        } else if (request.origin === 'auto' && isEmbedDeck(ready) && request.sentAt && performance.now() - request.sentAt >= PLAY_CONFIRMATION_MS) {
          toggleAutoMix()
          setAutoStatus(`Deck ${ready.id} did not start · press Play to retry`)
        }
        return
      }
      const waiting = decks.find((deck) => deck.playback.kind === 'loading' || (!deck.ended && isPlayable(deck)))
      if (waiting) {
        setAutoStatus(isEmbedDeck(waiting) ? `Waiting for the player on deck ${waiting.id}` : `Waiting for ${waiting.track?.title} on deck ${waiting.id}${loadingLabel(waiting)}`)
        return
      }
      if (queueRef.current.length) {
        changeCrossfader(side('A'))
        loadNextOnto('A', 'auto')
      } else setAutoStatus('Queue is empty · add tracks to continue')
      return
    }
    if (playing.length > 1) return
    const from = playing[0]
    const to = getDeck(otherDeck(from.id))
    const unusable = to.playback.kind === 'failed' || (to.playback.kind === 'embed' && to.playback.playerError)
    if (unusable) {
      if (loadNextOnto(to.id)) return
      setAutoStatus(`Deck ${from.id} is live · deck ${to.id} could not load${loadOutcome(to)}`)
      return
    }
    if (to.playback.kind === 'loading') { setAutoStatus(`Preloading ${to.track?.title} on deck ${to.id}${loadingLabel(to)}`); return }
    if (to.playback.kind === 'empty' || to.ended) {
      if (loadNextOnto(to.id)) return
      setAutoStatus(`Deck ${from.id} is live · queue is empty`)
      return
    }
    if (!readyForMix(to)) {
      setAutoStatus(to.playback.kind === 'embed' ? `Waiting for the player on deck ${to.id}` : `Analyzing ${to.track?.title} on deck ${to.id}`)
      return
    }
    if (wallSecondsLeft(from) <= transitionDuration(from)) void runTransition(from.id, to.id, 'auto')
    else setAutoStatus(`Deck ${from.id} is live · next up ${to.track?.title}`)
  }

  function toggleAutoMix() {
    const enabled = !autoMixRef.current
    autoMixRef.current = enabled
    setAutoMix(enabled)
    if (!enabled) {
      cancelTransition()
      for (const id of ['A', 'B'] as const) {
        if (pendingPlay.current[id]?.origin === 'auto') void pauseDeck(id)
      }
      setAutoStatus('Manual control')
      return
    }
    setAutoStatus('Auto mix is watching the decks')
    notify('Auto mix enabled. The idle deck preloads. Take over at any time.')
    window.setTimeout(() => autoTickRef.current(), 20)
  }

  function mixNow() {
    const from = decksRef.current.find((deck) => deck.playing)
    if (!from) {
      notify('Start one deck first, then mix into the other.')
      return
    }
    const to = getDeck(otherDeck(from.id))
    if (to.playback.kind === 'loading') {
      setAutoStatus(`Deck ${to.id} is still loading ${to.track?.title}${loadingLabel(to)}`)
      notify('The other deck is still loading. Mix now waits for it.')
      return
    }
    if (to.ended || !isPlayable(to)) {
      if (!loadNextOnto(to.id)) notify('Load the other deck or add a track to the queue.')
      else notify('Loading the next track. Press Mix now again once it is ready.')
      return
    }
    if (!readyForMix(to)) {
      notify(isEmbedDeck(to) ? `Waiting for the player on deck ${to.id}` : `Waiting for analysis on deck ${to.id}`)
      return
    }
    void runTransition(from.id, to.id)
  }

  async function seekDeck(id: DeckId, seconds: number) {
    const deck = getDeck(id)
    if (!isPlayable(deck)) return
    seconds = clamp(seconds, 0, deck.duration || seconds)
    // Recorded before the engine await, so repeated key presses step from the intended position instead of the rendered one.
    updateDeck(id, { position: seconds, ended: false })
    if (isEmbedDeck(deck)) ytRefs.current[id]?.seek(seconds)
    else {
      pendingSeeks.current[id] += 1
      try { await engine.seek(id, seconds) } finally { pendingSeeks.current[id] -= 1 }
    }
  }

  // Steps from the recorded position, so key repeat advances by one second per press even when frames draw slower than keys arrive.
  function seekDeckBy(id: DeckId, seconds: number) {
    return seekDeck(id, getDeck(id).position + seconds)
  }

  async function dropOnDeck(id: DeckId, files: File[], text: string) {
    if (files.length) {
      const file = files[0]
      await loadTrack(id, { id: uid(), kind: 'local', title: cleanFilename(file.name), artist: 'Your file', source: file.name, file }, false, false)
      if (files.length > 1) addFiles(files.slice(1))
      return
    }
    const tokens = text.split(/\s+/).filter(Boolean)
    const firstId = tokens.length ? parseYouTubeUrl(tokens[0]) : null
    if (firstId) {
      void loader.warm(currentRelay(), sessionRef.current)
      await loadTrack(id, youTubeTrack(firstId), false, false)
      if (tokens.length > 1) addYouTubeLinks(tokens.slice(1).join(' '))
      return
    }
    notify('Drop an audio file or a YouTube video link.', 'warning')
  }

  function getVisualSnapshot(id: DeckId): EngineDeckSnapshot {
    const deck = getDeck(id)
    if (isBufferDeck(deck)) return engine.getSnapshot(id)
    if (isEmbedDeck(deck)) return { position: ytRefs.current[id]?.getPosition() || deck.position, level: 0, playing: deck.playing }
    return { position: deck.position, level: 0, playing: false }
  }

  function getPeaks(id: DeckId) {
    return peaksRef.current.get(id) || null
  }

  /** Re-reads the relay after the settings dialog changed it, and starts the engine for the new one. */
  function relayChanged() {
    const next = currentRelay()
    setRelay(next)
    void loader.warm(next, sessionRef.current)
  }

  /**
   * The session a YouTube job is to use. A loaded file wins. A session earlier read from the connector is read
   * again before the job so a cookie YouTube rotated in the browser never reaches YouTube stale; a new answer
   * is a new session with a new `addedAt`, and so a fresh engine. When the connector cannot be reached, the
   * last answer is kept, marked `stale` for the dialog to say so. With no session at all and the connector
   * installed, the connector is asked here too, so an installed extension is the default without a click.
   */
  async function sessionForAcquisition(signal?: AbortSignal): Promise<YouTubeSession | null> {
    const current = sessionRef.current
    if (current?.source === 'file') return current
    if (!current && extensionDeclined.current) return null
    const result = await requestConnectorCookies()
    // The job was cancelled while asking, or the visitor replaced the session meanwhile: leave what is current.
    if (signal?.aborted || sessionRef.current !== current) return sessionRef.current
    if (result.ok) {
      changeYouTubeSession(result.session)
    } else if (current?.source === 'extension' && !current.stale) {
      changeYouTubeSession({ ...current, stale: true })
    }
    return sessionRef.current
  }

  /** Stores a session, or removes it with `null`, and starts the engine that will use it. A running job keeps the one it started with. */
  function changeYouTubeSession(next: YouTubeSession | null) {
    extensionDeclined.current = next === null
    const persisted = saveYouTubeSession(next)
    sessionRef.current = next
    sessionInfoRef.current = sessionSummary(next)
    setSession(next)
    if (next && !persisted) notify('YouTube session kept for this session only.', 'warning')
    void loader.warm(currentRelay(), next)
  }

  useEffect(() => {
    if (new URLSearchParams(location.search).get('verify') !== '1') return
    const readDeck = (id: DeckId): DeckReading => {
      const deck = decksRef.current.find((candidate) => candidate.id === id)!
      const { analysis, bpm, bpmExact, confidence, duration, loopBeats, keyLock, syncEnabled, rate, playback } = deck
      const snapshot = engine.getSnapshot(id)
      const peaks = peaksRef.current.get(id)
      let peaksMax = 0
      if (peaks) for (let index = 0; index < peaks.length; index += 1) peaksMax = Math.max(peaksMax, peaks[index])
      return {
        ...snapshot, analysis, bpm, bpmExact, confidence, duration, loopBeats, keyLock, syncEnabled, rate,
        position: isBufferDeck(deck) ? snapshot.position : deck.position,
        ended: deck.ended,
        playback: playback.kind,
        playing: isBufferDeck(deck) ? snapshot.playing : deck.playing,
        enginePlaying: snapshot.playing,
        playerReady: isEmbedDeck(deck) && deck.playback.ready,
        progress: playback.kind === 'loading' ? playback.progress : null,
        title: deck.track?.title ?? null,
        source: deck.track?.kind ?? null,
        playerError: playback.kind === 'embed' ? playback.playerError ?? null : null,
        peaksMax,
      }
    }
    window.__wwitTest = () => ({
      a: readDeck('A'),
      b: readDeck('B'),
      crossfader: settingsRef.current.crossfader,
      transitioning: transition.current !== null,
      autoMix: autoMixRef.current,
      autoStatus: autoStatusRef.current,
      relay: relayRef.current ? relayLabel(relayRef.current) : null,
      session: sessionInfoRef.current,
      notice: noticeRef.current?.text ?? null,
    })
    window.__wwitAudioContext = () => engine.audioContext || engine.ensureContext()
    return () => {
      delete window.__wwitTest
      delete window.__wwitAudioContext
    }
  }, [engine])

  useEffect(() => {
    autoTickRef.current = autoTick
  })

  useEffect(() => {
    const positionTimer = window.setInterval(() => {
      for (const id of ['A', 'B'] as DeckId[]) {
        const deck = getDeck(id)
        if (!deck.track || deck.ended) continue
        if (isEmbedDeck(deck)) {
          if (deck.playback.ready && !deck.duration) {
            const duration = ytRefs.current[id]?.getDuration()
            if (duration) updateDeck(id, { duration })
          }
          const position = ytRefs.current[id]?.getPosition() || 0
          if (Math.abs(position - deck.position) > 0.08) updateDeck(id, { position })
          continue
        }
        if (!isBufferDeck(deck)) continue
        const snapshot = engine.getSnapshot(id)
        if (deck.playing && snapshot.position >= deck.duration - 0.045) {
          updateDeck(id, { ended: true, playing: false, position: deck.duration })
          void pauseDeck(id).then(() => autoTickRef.current())
        } else if (pendingSeeks.current[id] === 0 && Math.abs(snapshot.position - deck.position) > 0.04) updateDeck(id, { position: snapshot.position })
      }
    }, 100)
    const autoTimer = window.setInterval(() => autoTickRef.current(), 300)
    return () => {
      window.clearInterval(positionTimer)
      window.clearInterval(autoTimer)
      transition.current = null
    }
    // Polling is installed once; current state and operations are reached through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    try {
      localStorage.setItem('wwit-settings', JSON.stringify({
        syncMode: settings.syncMode,
        fixedBpm: settings.fixedBpm,
        transitionBars: settings.transitionBars,
        instantSync: settings.instantSync,
      }))
    } catch {
      // Browser-local preferences are optional; playback does not depend on them.
    }
  }, [settings.syncMode, settings.fixedBpm, settings.transitionBars, settings.instantSync])

  return {
    decks,
    queue,
    settings,
    autoMix,
    autoStatus,
    relay,
    session,
    notice,
    notify,
    engine,
    registerYouTubeDeck,
    addFiles,
    addYouTubeLinks,
    removeFromQueue,
    clearQueue,
    loadTrack,
    loadDemoSet,
    togglePlay,
    playDeck,
    pauseDeck,
    syncDeck,
    nudge,
    changeRate,
    toggleKeyLock,
    changeDeckValue,
    changeCrossfader,
    changeMaster,
    changeSyncMode,
    changeFixedBpm,
    changeTransitionBars,
    toggleInstantSync,
    setManualBpm,
    tapTempo,
    setCue,
    returnToCue,
    setLoop,
    onYouTubeReady,
    onYouTubeState,
    onYouTubeError,
    onYouTubeRate,
    toggleAutoMix,
    mixNow,
    seekDeck,
    seekDeckBy,
    dropOnDeck,
    getVisualSnapshot,
    getPeaks,
    relayChanged,
    changeYouTubeSession,
  }
}

export type PartyMixer = ReturnType<typeof usePartyMixer>
