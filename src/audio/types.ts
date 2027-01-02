export type DeckId = 'A' | 'B'
export type DemoId = 'midnight' | 'chrome'
export type SyncMode = 'master' | 'middle' | 'fixed'
export type AnalysisStatus = 'idle' | 'analyzing' | 'ready' | 'failed'

interface TrackBase {
  id: string
  title: string
  artist: string
  source: string
  bpm?: number
  bpmExact?: number
  beatOffset?: number
  confidence?: number | null
  duration?: number
}

export interface LocalTrack extends TrackBase { kind: 'local'; file: File }
export interface DemoTrack extends TrackBase { kind: 'demo'; demoId: DemoId }
/** `label` names a queued link before YouTube's metadata arrives; `title` starts as the label and is replaced by the real one. */
export interface YouTubeTrack extends TrackBase { kind: 'youtube'; videoId: string; label?: string }
export type LibraryTrack = LocalTrack | DemoTrack | YouTubeTrack

/** Where a session came from: a cookies.txt file the visitor chose, or the WWIT Connector extension. */
export type YouTubeSessionSource = 'file' | 'extension'

/**
 * A signed-in YouTube session as a Netscape `cookies.txt` file. `text` is the file's contents, `name` the file's
 * name, and `addedAt` the moment it was loaded or last refreshed. `addedAt` is part of the engine's identity, so a
 * session that is loaded, replaced, or removed is never applied to an engine that started without it. A `file`
 * session is kept in storage; an `extension` session is kept in memory only and refreshed from the extension
 * before each acquisition, with a new `addedAt`. `stale` marks an extension session whose refresh found the
 * extension unreachable, so the earlier answer is used. Never log `text`.
 */
export interface YouTubeSession { text: string; name: string; addedAt: number; source: YouTubeSessionSource; stale?: boolean }

export type LoadStage = 'checking' | 'starting' | 'extracting' | 'downloading' | 'decoding' | 'preparing'
export type LoadProgress =
  | { stage: Exclude<LoadStage, 'downloading'> }
  | { stage: 'downloading'; loaded?: number; total?: number }

export type UserErrorCode =
  | 'relay-missing' | 'relay-unreachable' | 'unsupported-browser' | 'timeout'
  | 'unavailable' | 'too-long' | 'download-failed' | 'invalid-audio' | 'playback' | 'aborted'

/** A failure explained for the person at the mixer. Never contains a URL, a key, or a stack trace. */
export interface UserError { code: UserErrorCode; message: string }

/**
 * What the deck can do right now. `buffer` is the only state with samples in the engine, so it alone
 * selects every full-DSP path. `track.kind` says where a track came from; this says how it plays.
 */
export type DeckPlayback =
  | { kind: 'empty' }
  | { kind: 'loading'; progress: LoadProgress }
  | { kind: 'buffer' }
  | { kind: 'embed'; reason: UserError; ready: boolean; playerError?: string }
  | { kind: 'failed'; error: UserError }

export interface DeckState {
  id: DeckId
  track: LibraryTrack | null
  playback: DeckPlayback
  analysis: AnalysisStatus
  playing: boolean
  ended: boolean
  position: number
  duration: number
  bpm?: number
  bpmExact?: number
  beatOffset: number
  confidence?: number | null
  rate: number
  keyLock: boolean
  syncEnabled: boolean
  cuePoint: number
  loopBeats: 0 | 4 | 8 | 16
  low: number
  mid: number
  high: number
  filter: number
  trim: number
  level: number
}

export interface MixerSettings {
  crossfader: number
  master: number
  syncMode: SyncMode
  fixedBpm: number
  transitionBars: 4 | 8 | 16 | 32
  instantSync: boolean
}

export interface AnalysisResult {
  bpm: number
  bpmExact: number
  confidence: number | null
  beatOffset: number
}

export interface EngineDeckSnapshot {
  position: number
  level: number
  playing: boolean
}

/** True while a YouTube track still shows its placeholder or the label it was queued under, so real metadata takes over. */
export const youTubeTitleIsProvisional = (track: YouTubeTrack) =>
  track.title === `YouTube · ${track.videoId}` || track.title === 'YouTube video' || (track.label !== undefined && track.title === track.label)

export const initialDeck = (id: DeckId): DeckState => ({
  id,
  track: null,
  playback: { kind: 'empty' },
  analysis: 'idle',
  playing: false,
  ended: false,
  position: 0,
  duration: 0,
  beatOffset: 0,
  rate: 1,
  keyLock: true,
  syncEnabled: false,
  cuePoint: 0,
  loopBeats: 0,
  low: 0,
  mid: 0,
  high: 0,
  filter: 0,
  trim: 0.8,
  level: 0.85,
})

export const otherDeck = (id: DeckId): DeckId => (id === 'A' ? 'B' : 'A')

export const effectiveBpm = (deck: DeckState) =>
  deck.bpmExact ? deck.bpmExact * deck.rate : deck.bpm ? deck.bpm * deck.rate : undefined

export type BufferDeck = DeckState & { playback: Extract<DeckPlayback, { kind: 'buffer' }> }
export type EmbedDeck = DeckState & { playback: Extract<DeckPlayback, { kind: 'embed' }> }

export const isBufferDeck = (deck: DeckState): deck is BufferDeck => deck.playback.kind === 'buffer'
export const isEmbedDeck = (deck: DeckState): deck is EmbedDeck => deck.playback.kind === 'embed'

/** Samples are in the engine, or the official embed is up. Loading, failed, and broken-embed decks are not. */
export const isPlayable = (deck: DeckState): deck is BufferDeck | (EmbedDeck & { playback: { playerError?: undefined } }) =>
  deck.playback.kind === 'buffer' ? deck.duration > 0 : deck.playback.kind === 'embed' && !deck.playback.playerError

export const readyForMix = (deck: DeckState) => !deck.ended && isPlayable(deck) && deck.duration > 0
  && (isEmbedDeck(deck) ? deck.playback.ready : deck.analysis !== 'analyzing')

export const wallSecondsLeft = (deck: DeckState) => Math.max(0, deck.duration - deck.position) / deck.rate

export const STAGE_LABEL: Record<LoadStage, string> = {
  checking: 'CHECKING RELAY',
  starting: 'STARTING ENGINE',
  extracting: 'READING METADATA',
  downloading: 'DOWNLOADING',
  decoding: 'DECODING',
  preparing: 'PREPARING',
}

export const downloadPercent = (progress: LoadProgress) =>
  progress.stage === 'downloading' && progress.total ? Math.min(100, Math.max(0, Math.round(((progress.loaded ?? 0) / progress.total) * 100))) : null

/** The relay settings can fix these; for the rest, retrying or choosing another video is the only remedy. */
export const relayCanFix = (code: UserErrorCode) => code === 'relay-missing' || code === 'relay-unreachable' || code === 'timeout'

export const formatTime = (seconds: number) => {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0
  const mins = Math.floor(seconds / 60)
  const secs = Math.floor(seconds % 60)
  return `${mins}:${secs.toString().padStart(2, '0')}`
}

export const formatRemaining = (deck: Pick<DeckState, 'duration' | 'position' | 'ended'>) => {
  if (deck.ended || deck.duration <= 0) return '0:00'
  const remaining = formatTime(Math.max(0, deck.duration - deck.position))
  return remaining === '0:00' ? remaining : `−${remaining}`
}
