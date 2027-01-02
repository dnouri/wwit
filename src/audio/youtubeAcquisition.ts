import { probeRelay, type RelayConfig, type RelayProbe } from './relayConfig'
import { createYtDlpRuntimeFactory, supportsJspi, type YouTubeMetadata, type YouTubeRuntime, type YouTubeRuntimeFactory } from './ytDlpRuntime'
import type { LoadProgress, UserError, UserErrorCode, YouTubeSession } from './types'
import { readSession } from './youtubeSession'

export interface AcquireOptions {
  relay?: RelayConfig
  session?: YouTubeSession | null
  signal?: AbortSignal
  onProgress?: (progress: LoadProgress) => void
  onMetadata?: (metadata: YouTubeMetadata) => void
}

export interface AcquiredYouTubeAudio { blob: Blob; metadata: YouTubeMetadata }
export type AcquireOutcome = { kind: 'audio'; audio: AcquiredYouTubeAudio } | { kind: 'failure'; error: UserError }

export interface AcquisitionTimeouts { probeMs: number; startMs: number; metadataMs: number; stallMs: number }

export interface AcquisitionDeps {
  runtimeFactory?: YouTubeRuntimeFactory
  probe?: (relay: RelayConfig, signal?: AbortSignal) => Promise<RelayProbe>
  maxDurationSeconds?: number
  timeouts?: Partial<AcquisitionTimeouts>
}

export interface YouTubeAcquisition {
  acquire(videoId: string, options?: AcquireOptions): Promise<AcquireOutcome>
  warm(relay?: RelayConfig, session?: YouTubeSession | null): Promise<void>
  dispose(): void
}

type WatchdogPhase = 'probe' | 'start' | 'metadata' | 'stall'
type CallPhase = 'start' | 'metadata' | 'download'

const DEFAULT_TIMEOUTS: AcquisitionTimeouts = { probeMs: 6000, startMs: 60000, metadataMs: 30000, stallMs: 20000 }
const PROGRESS_INTERVAL_MS = 150
const TIMEOUT_MESSAGES: Record<WatchdogPhase, string> = {
  probe: 'The relay did not answer in time.',
  start: 'The audio engine took too long to start.',
  metadata: 'YouTube took too long to answer.',
  stall: 'The download stopped making progress.',
}

class Watchdog extends Error {
  readonly phase: WatchdogPhase
  constructor(phase: WatchdogPhase) {
    super(phase)
    this.phase = phase
  }
}

const ABORTED: AcquireOutcome = { kind: 'failure', error: { code: 'aborted', message: 'Cancelled.' } }
const failure = (code: UserErrorCode, message: string): AcquireOutcome => ({ kind: 'failure', error: { code, message } })
const relayKey = (relay: RelayConfig) => `${relay.url}\n${relay.key ?? ''}`
// One engine per relay and per session. A session that is loaded, replaced, or removed starts a fresh engine,
// because the cookie file is written when the engine boots.
const runtimeKey = (relay: RelayConfig, session: YouTubeSession | null | undefined) => `${relayKey(relay)}\n${session?.addedAt ?? ''}`
const cleanYtDlpError = (error: unknown) => error instanceof Error && error.name === 'YtDlpError'

function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
    work.then(
      (value) => { signal.removeEventListener('abort', onAbort); resolve(value) },
      (error) => { signal.removeEventListener('abort', onAbort); reject(error) },
    )
  })
}

// yt-dlp's explanation for a person at the mixer, or '' when it was talking to an operator instead.
function detailOf(error: unknown) {
  const raw = (error instanceof Error ? error.message : String(error))
    .replace(/^ERROR:\s*/i, '')
    .replace(/^\[[^\]\s]+\] \S+:\s*/, '')
    .replace(/^\w*(?:Error|Exception):\s*/, '')
  if (/https?:\/\/|--|YTDLP_/.test(raw)) return ''
  const sentence = raw.replace(/\s*\(caused by.*$/i, '').replace(/\s+/g, ' ').trim()
  if (!sentence) return ''
  const titled = sentence.charAt(0).toUpperCase() + sentence.slice(1)
  return titled.length > 110 ? `${titled.slice(0, 109)}…` : titled
}

// yt-dlp reaches the network only through the relay, so it reports every relay fault in one of two shapes.
function relayProblem(message: string): UserError | null {
  if (/CORS proxy error 403/i.test(message)) return { code: 'relay-unreachable', message: 'The relay rejected this page or the access key. Check the relay address and key.' }
  if (/CORS proxy error/i.test(message)) return { code: 'relay-unreachable', message: 'The relay answered with an error. Check the relay address and key.' }
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(message)) return { code: 'relay-unreachable', message: 'The relay could not be reached. Check the relay address and key.' }
  return null
}

type SessionState = 'none' | 'anonymous' | 'signed-in'

function sessionStateOf(session: YouTubeSession | null | undefined): SessionState {
  if (!session?.text) return 'none'
  return readSession(session.text).signedIn ? 'signed-in' : 'anonymous'
}

function describe(error: unknown, phase: CallPhase, sessionState: SessionState): UserError {
  const message = error instanceof Error ? error.message : String(error)
  if (phase === 'start') return { code: 'unavailable', message: 'The audio engine could not start. Check the connection and reload.' }
  // YouTube bounces a network it distrusts to a sign-in page on a host the relay does not forward to. While the
  // metadata is read, that refusal is YouTube's; the relay only reports where the request was headed.
  if (phase === 'metadata' && /CORS proxy error 403[^]*Target host is not allowed/i.test(message)) {
    return { code: 'unavailable', message: sessionState === 'signed-in'
      ? 'YouTube is still asking this network to sign in. Try again later or from another network.'
      : 'YouTube wants this network to sign in. Sign in to YouTube in this browser or load a signed-in cookies.txt under RELAY, then try again.' }
  }
  const relay = relayProblem(message)
  if (relay) return relay
  if (/sign in to confirm/i.test(message)) {
    return { code: 'unavailable', message: sessionState === 'signed-in'
      ? 'YouTube is refusing this network even with the loaded session. Try again later or from another network.'
      : sessionState === 'anonymous'
        ? 'YouTube is still refusing this network with the session loaded. Sign in to YouTube in this browser, or load a signed-in cookies.txt under RELAY, then try again.'
        : 'YouTube is refusing anonymous requests from this network. Load a YouTube session under RELAY, or try later or from another network.' }
  }
  const detail = detailOf(error)
  if (phase === 'metadata') {
    return { code: 'unavailable', message: detail || 'YouTube has no audio for this video, or it is private, removed, or blocked.' }
  }
  return { code: 'download-failed', message: detail || 'The audio stream could not be downloaded.' }
}

export function createYouTubeAcquisition(deps: AcquisitionDeps = {}): YouTubeAcquisition {
  const factory = deps.runtimeFactory ?? createYtDlpRuntimeFactory()
  const probe = deps.probe ?? probeRelay
  const maxDuration = deps.maxDurationSeconds ?? 900
  const timeouts = { ...DEFAULT_TIMEOUTS, ...deps.timeouts }

  interface Job {
    videoId: string
    relay?: RelayConfig
    session?: YouTubeSession | null
    signal?: AbortSignal
    onProgress?: AcquireOptions['onProgress']
    onMetadata?: AcquireOptions['onMetadata']
    resolve: (outcome: AcquireOutcome) => void
    done: boolean
    runtime: YouTubeRuntime | null
    detach: () => void
  }
  // The controller ends a start that has not finished; the adapter stops the worker it made when it fires.
  interface Slot { key: string; promise: Promise<YouTubeRuntime>; runtime: YouTubeRuntime | null; controller: AbortController }

  // One runtime per relay configuration; it is replaced, never reconfigured, when the relay changes.
  let slot: Slot | null = null
  let active: Job | null = null
  // Stops the active job the way a caller's abort does; used by dispose() as well.
  let interrupt: (() => void) | null = null
  let disposed = false
  const waiting: Job[] = []

  function settle(job: Job, outcome: AcquireOutcome) {
    if (job.done) return
    job.done = true
    job.detach()
    job.resolve(outcome)
  }

  function discard(runtime: YouTubeRuntime) {
    if (slot?.runtime === runtime) slot = null
    runtime.terminate()
  }

  function runtimeFor(relay: RelayConfig, session: YouTubeSession | null | undefined): Slot {
    const key = runtimeKey(relay, session)
    if (slot?.key === key) return slot
    const previous = slot
    slot = null
    previous?.controller.abort(new Error('This runtime finished starting after it was no longer needed.'))
    previous?.runtime?.terminate()
    const entry: Slot = { key, runtime: null, controller: new AbortController(), promise: Promise.resolve(null as never) }
    entry.promise = factory(relay, entry.controller.signal, session).then((runtime) => {
      if (slot !== entry) {
        runtime.terminate()
        throw new Error('This runtime finished starting after it was no longer needed.')
      }
      entry.runtime = runtime
      return runtime
    }, (error) => {
      if (slot === entry) slot = null
      throw error
    })
    slot = entry
    return entry
  }

  async function run(job: Job): Promise<void> {
    const controller = new AbortController()
    let timer: number | undefined
    let phase: CallPhase = 'start'
    let pending: Slot | null = null
    const arm = (ms: number, watchdog: WatchdogPhase) => {
      if (timer !== undefined) window.clearTimeout(timer)
      timer = window.setTimeout(() => controller.abort(new Watchdog(watchdog)), ms)
    }
    const disarm = () => {
      if (timer !== undefined) window.clearTimeout(timer)
      timer = undefined
    }
    const emit = (progress: LoadProgress) => { if (!job.done) job.onProgress?.(progress) }
    const onAbort = () => {
      controller.abort()
      if (job.runtime) discard(job.runtime)
      settle(job, ABORTED)
    }
    job.detach()
    job.detach = () => { disarm(); job.signal?.removeEventListener('abort', onAbort) }
    job.signal?.addEventListener('abort', onAbort, { once: true })
    if (job.done) { job.detach(); return }
    interrupt = onAbort

    try {
      const relay = job.relay
      const session = job.session
      if (!relay) return settle(job, failure('relay-missing', 'Set up a relay to fetch YouTube audio in this browser.'))
      if (!supportsJspi()) return settle(job, failure('unsupported-browser', 'This browser cannot run the YouTube audio engine. Use a current Chrome, Firefox, or Safari.'))

      // A live runtime proves the relay answers, so only a cold start pays for the probe.
      if (slot?.key !== runtimeKey(relay, session) || !slot.runtime) {
        emit({ stage: 'checking' })
        arm(timeouts.probeMs, 'probe')
        const verdict = await probe(relay, controller.signal)
        disarm()
        if (job.done) return
        if (!verdict.ok) return settle(job, failure('relay-unreachable', verdict.message))
        emit({ stage: 'starting' })
      }

      arm(timeouts.startMs, 'start')
      pending = runtimeFor(relay, session)
      const runtime = await abortable(pending.promise, controller.signal)
      disarm()
      if (job.done) return
      job.runtime = runtime

      phase = 'metadata'
      emit({ stage: 'extracting' })
      arm(timeouts.metadataMs, 'metadata')
      const { handle, metadata } = await abortable(runtime.extractInfo(job.videoId), controller.signal)
      disarm()
      if (job.done) return
      if (metadata.isLive) return settle(job, failure('unavailable', 'Live and upcoming streams cannot be loaded.'))
      if (!(metadata.duration > 0)) return settle(job, failure('unavailable', 'YouTube did not report a duration for this video.'))
      if (metadata.duration > maxDuration) {
        const limit = maxDuration >= 60 ? `${Math.round(maxDuration / 60)} minutes` : `${maxDuration} seconds`
        return settle(job, failure('too-long', `Videos longer than ${limit} are not loaded.`))
      }
      job.onMetadata?.(metadata)

      phase = 'download'
      emit({ stage: 'downloading' })
      arm(timeouts.stallMs, 'stall')
      // An object holds the latest reading, because control-flow analysis cannot follow writes made in a callback.
      const progress: { shown: string; latest?: [number | null, number | null]; at: number } = { shown: '', at: -Infinity }
      const report = (loaded: number | null, total: number | null) => {
        const stamp = `${loaded}/${total}`
        if (stamp === progress.shown) return
        progress.shown = stamp
        emit({ stage: 'downloading', loaded: loaded ?? undefined, total: total ?? undefined })
      }
      const audio = await abortable(runtime.download(handle, (loaded, total) => {
        arm(timeouts.stallMs, 'stall')
        progress.latest = [loaded, total]
        const now = performance.now()
        if (now - progress.at >= PROGRESS_INTERVAL_MS) {
          progress.at = now
          report(loaded, total)
        }
      }), controller.signal)
      disarm()
      if (job.done) return
      if (progress.latest) report(...progress.latest)
      if (!audio.bytes.byteLength) return settle(job, failure('download-failed', 'YouTube returned an empty audio stream.'))
      const blob = new Blob([audio.bytes], { type: audio.mimeType || 'application/octet-stream' })
      return settle(job, { kind: 'audio', audio: { blob, metadata } })
    } catch (error) {
      if (job.done) return
      const reason: unknown = controller.signal.reason
      if (controller.signal.aborted && !job.signal?.aborted) {
        const watchdog = reason instanceof Watchdog ? reason.phase : 'probe'
        // Python cannot cancel a call, so a hung runtime is torn down and the next job rebuilds it.
        if (watchdog === 'start') {
          slot = null
          // The worker exists already, although no runtime handle does yet; the adapter stops it on this signal.
          pending?.controller.abort(reason)
        } else if (job.runtime) discard(job.runtime)
        return settle(job, failure('timeout', TIMEOUT_MESSAGES[watchdog]))
      }
      // A clean yt-dlp error leaves the interpreter idle; any other failure leaves the worker unusable.
      if (job.runtime && !cleanYtDlpError(error)) discard(job.runtime)
      settle(job, { kind: 'failure', error: describe(error, phase, sessionStateOf(job.session)) })
    } finally {
      job.detach()
      if (interrupt === onAbort) interrupt = null
    }
  }

  function pump() {
    if (active || !waiting.length) return
    const job = waiting.shift()!
    active = job
    void run(job)
      .catch(() => settle(job, failure('download-failed', 'The audio engine failed unexpectedly.')))
      .finally(() => {
        if (active === job) active = null
        pump()
      })
  }

  return {
    acquire(videoId, options = {}) {
      return new Promise<AcquireOutcome>((resolve) => {
        const job: Job = { videoId, relay: options.relay, session: options.session, signal: options.signal, onProgress: options.onProgress, onMetadata: options.onMetadata, resolve, done: false, runtime: null, detach: () => {} }
        if (disposed || job.signal?.aborted) return settle(job, ABORTED)
        const leaveQueue = () => {
          const index = waiting.indexOf(job)
          if (index >= 0) waiting.splice(index, 1)
          settle(job, ABORTED)
        }
        job.detach = () => job.signal?.removeEventListener('abort', leaveQueue)
        job.signal?.addEventListener('abort', leaveQueue, { once: true })
        waiting.push(job)
        pump()
      })
    },

    warm(relay, session) {
      if (!relay || disposed || active || waiting.length || !supportsJspi()) return Promise.resolve()
      return runtimeFor(relay, session).promise.then(() => undefined, () => undefined)
    },

    dispose() {
      disposed = true
      for (const job of waiting.splice(0)) settle(job, ABORTED)
      interrupt?.()
      // A runtime that is still starting is stopped where it runs; one that arrives later is terminated.
      const leftover = slot
      slot = null
      leftover?.controller.abort(new Error('This runtime finished starting after it was no longer needed.'))
      leftover?.runtime?.terminate()
    },
  }
}
