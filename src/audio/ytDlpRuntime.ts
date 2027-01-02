import type { RelayConfig } from './relayConfig'
import type { YouTubeSession } from './types'

export interface YouTubeMetadata {
  title: string
  artist: string
  duration: number
  isLive: boolean
}

export interface YouTubeRuntime {
  extractInfo(videoId: string): Promise<{ handle: unknown; metadata: YouTubeMetadata }>
  download(handle: unknown, onProgress: (loaded: number | null, total: number | null) => void): Promise<{ bytes: Uint8Array<ArrayBuffer>; mimeType: string }>
  terminate(): void
}

/** `signal` ends a start that has not finished; see `RuntimeAssets.startMs` for starts nobody is waiting on. `session` is the cookies.txt the engine signs its calls with. */
export type YouTubeRuntimeFactory = (relay: RelayConfig, signal?: AbortSignal, session?: YouTubeSession | null) => Promise<YouTubeRuntime>

// Pyodide boots faster from the package's snapshot than from a wheel, and single-file audio needs no ffmpeg.
const OPTIONS = { format: 'bestaudio[ext=m4a]/bestaudio', noplaylist: true, ffmpeg_location: '/no-ffmpeg', socket_timeout: 15 }
// Longer than the acquisition's start watchdog (60 s), which stops the worker through `signal` first. This
// bound is for a start nobody is waiting on, such as `warm()`, and it outlasts that watchdog so the notice a
// person sees at the mixer stays the acquisition's own.
const DEFAULT_START_MS = 65_000
// yt-dlp-wasm's entry constructs `new Worker(new URL('./worker.mjs', import.meta.url))`, which a bundler
// turns into `worker-<hash>.js`; WWIT's analysis worker is `analysis.worker-<hash>.js` and must not match.
const YT_DLP_WORKER = /\/worker(?:-[\w-]+)?\.m?js$/

export const supportsJspi = () => {
  const wasm = WebAssembly as unknown as { Suspending?: unknown; promising?: unknown }
  return typeof wasm.Suspending === 'function' && typeof wasm.promising === 'function'
}

export function parseYouTubeMetadata(info: Record<string, unknown>): YouTubeMetadata {
  const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
  const duration = Number(info.duration)
  return {
    title: text(info.title) || 'YouTube video',
    artist: text(info.artist) || text(info.uploader) || text(info.channel) || 'YouTube',
    duration: Number.isFinite(duration) ? duration : 0,
    isLive: info.is_live === true || info.live_status === 'is_live' || info.live_status === 'is_upcoming',
  }
}

export interface RuntimeAssets {
  pyodideIndexURL?: string
  /** Receives each line yt-dlp writes. Intended for diagnostics; never on by default. */
  log?: (line: string, stream: 'stdout' | 'stderr') => void
  /**
   * How long a cold start may take before its worker is terminated when nobody holds `signal`. A job that waits
   * on the start stops it earlier through the signal, so this bound only matters to a start nobody is waiting
   * on, such as `warm()`. Keep it above the acquisition's `startMs`.
   */
  startMs?: number
}

// createYtDlp() creates its worker before it awaits the boot reply, and hands the worker back only in the object
// it resolves with. A start whose boot never answers therefore leaves a live worker with no handle to it. While
// the call is in flight, the global constructor records the worker it made, so the start can be ended from here.
function captureYtDlpWorker(): { current: () => Worker | undefined; restore: () => void } {
  const Native = globalThis.Worker
  const captured: Worker[] = []
  const Recording = class extends Native {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options)
      if (YT_DLP_WORKER.test(String(url))) captured.push(this)
    }
  }
  globalThis.Worker = Recording as typeof Worker
  return {
    current: () => captured.at(-1),
    restore: () => { if (globalThis.Worker === Recording) globalThis.Worker = Native },
  }
}

export function createYtDlpRuntimeFactory(assets: RuntimeAssets = {}): YouTubeRuntimeFactory {
  const startMs = assets.startMs ?? DEFAULT_START_MS
  return async (relay, signal, session) => {
    const { createYtDlp } = await import('@project516/yt-dlp-wasm')
    const captured = captureYtDlpWorker()
    // Ends the start from outside: the worker is stopped, and the error event rejects the boot request the
    // package is still awaiting, so createYtDlp() settles instead of staying pending for the life of the page.
    const abandon = (message: string) => {
      const worker = captured.current()
      if (!worker) return false
      worker.terminate()
      worker.dispatchEvent(new ErrorEvent('error', { message }))
      return true
    }
    let detach: () => void = () => {}
    let timer: number | undefined
    try {
      const pending = createYtDlp({
        // A same-origin relay is configured as a path; yt-dlp only accepts an absolute http(s) URL.
        corsProxy: new URL(relay.url, document.baseURI).href,
        corsProxyKey: relay.key,
        // The file stays in the engine's memory and rides on every request as the Cookie header.
        cookies: session?.text,
        // Relative URLs would resolve against the worker's location, so make it absolute here.
        pyodideIndexURL: assets.pyodideIndexURL ?? new URL('pyodide/', document.baseURI).href,
        onLog: assets.log,
      })
      const ytdlp = await Promise.race([
        pending,
        new Promise<never>((_, reject) => {
          const onAbort = () => { abandon('The yt-dlp worker was abandoned before it finished starting.'); reject(signal?.reason) }
          if (signal?.aborted) return onAbort()
          signal?.addEventListener('abort', onAbort, { once: true })
          detach = () => signal?.removeEventListener('abort', onAbort)
          timer = window.setTimeout(() => {
            detach()
            const stopped = abandon(`The yt-dlp worker did not start within ${startMs} ms.`)
            reject(new Error(stopped ? `The yt-dlp worker did not start within ${startMs} ms.` : 'The yt-dlp worker did not start in time, and no worker of its own could be found to stop.'))
          }, startMs)
        }),
      ])
      return {
        async extractInfo(videoId) {
          const info = await ytdlp.extractInfo(`https://www.youtube.com/watch?v=${videoId}`, { ...OPTIONS }) as Record<string, unknown>
          return { handle: info, metadata: parseYouTubeMetadata(info) }
        },
        async download(handle, onProgress) {
          const files = await ytdlp.download(handle as Record<string, unknown>, { ...OPTIONS }, {
            onProgress: (event) => {
              if (event.type === 'download' && event.status === 'downloading') onProgress(event.downloadedBytes, event.totalBytes)
            },
          })
          const file = files.find((candidate) => 'data' in candidate && candidate.data.byteLength > 0)
          if (!file || !('data' in file)) throw new Error('yt-dlp returned no audio file.')
          // The worker posts the file as a transferable ArrayBuffer, never a shared one.
          return { bytes: file.data as Uint8Array<ArrayBuffer>, mimeType: file.mimeType }
        },
        terminate() { ytdlp.terminate() },
      }
    } finally {
      window.clearTimeout(timer)
      detach()
      captured.restore()
    }
  }
}
