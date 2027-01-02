import { createDemoBuffer, makeWaveformPeaks } from './demo'
import type { MixerAudioEngine } from './engine'
import type { RelayConfig } from './relayConfig'
import type { LibraryTrack, LoadProgress, UserError, YouTubeSession, YouTubeTrack } from './types'
import type { YouTubeAcquisition } from './youtubeAcquisition'
import type { YouTubeMetadata } from './ytDlpRuntime'

export interface TrackLoaderDeps {
  engine: Pick<MixerAudioEngine, 'ensureContext' | 'decode'>
  acquisition: YouTubeAcquisition
}

export interface PrepareOptions {
  relay?: RelayConfig
  session?: YouTubeSession | null
  signal?: AbortSignal
  onProgress?: (progress: LoadProgress) => void
  onMetadata?: (metadata: YouTubeMetadata) => void
}

export type PreparedTrack =
  | { kind: 'buffer'; track: LibraryTrack; audio: AudioBuffer; peaks: Float32Array }
  | { kind: 'embed'; track: YouTubeTrack; reason: UserError }

export const isAbort = (error: unknown) => error instanceof Error && error.name === 'AbortError'
const abortError = () => new DOMException('The track load was cancelled.', 'AbortError')

const withMetadata = (track: YouTubeTrack, metadata: YouTubeMetadata): YouTubeTrack => ({
  ...track,
  title: metadata.title,
  artist: metadata.artist,
  duration: metadata.duration,
})

/** One preparation path for every source. Rejects with an AbortError when `signal` aborts. */
export function createTrackLoader({ engine, acquisition }: TrackLoaderDeps) {
  async function prepare(track: LibraryTrack, options: PrepareOptions = {}): Promise<PreparedTrack> {
    const { signal } = options
    signal?.throwIfAborted()

    if (track.kind === 'demo') {
      options.onProgress?.({ stage: 'preparing' })
      const audio = createDemoBuffer(await engine.ensureContext(), track.demoId)
      signal?.throwIfAborted()
      return { kind: 'buffer', track, audio, peaks: makeWaveformPeaks(audio) }
    }

    if (track.kind === 'local') {
      options.onProgress?.({ stage: 'decoding' })
      const audio = await engine.decode(track.file)
      signal?.throwIfAborted()
      return { kind: 'buffer', track, audio, peaks: makeWaveformPeaks(audio) }
    }

    let metadata: YouTubeMetadata | null = null
    const outcome = await acquisition.acquire(track.videoId, {
      relay: options.relay,
      session: options.session,
      signal,
      onProgress: options.onProgress,
      onMetadata: (found) => {
        metadata = found
        options.onMetadata?.(found)
      },
    })
    signal?.throwIfAborted()
    // Metadata that arrived before a failure still names the video in the embed fallback.
    const titled = metadata ? withMetadata(track, metadata) : track
    if (outcome.kind === 'failure') {
      if (outcome.error.code === 'aborted') throw abortError()
      return { kind: 'embed', track: titled, reason: outcome.error }
    }

    options.onProgress?.({ stage: 'decoding' })
    let audio: AudioBuffer
    try {
      audio = await engine.decode(outcome.audio.blob)
    } catch {
      signal?.throwIfAborted()
      return { kind: 'embed', track: titled, reason: { code: 'invalid-audio', message: 'This browser could not decode the audio stream.' } }
    }
    signal?.throwIfAborted()
    options.onProgress?.({ stage: 'preparing' })
    return { kind: 'buffer', track: { ...titled, duration: audio.duration }, audio, peaks: makeWaveformPeaks(audio) }
  }

  return {
    prepare,
    warm: (relay?: RelayConfig, session?: YouTubeSession | null) => acquisition.warm(relay, session),
    dispose: () => acquisition.dispose(),
  }
}

export type TrackLoader = ReturnType<typeof createTrackLoader>
