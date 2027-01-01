import type { YouTubeRuntime } from './ytDlpRuntime'

export type FakeMode =
  | 'ok' | 'slow' | 'timeout'
  | 'fail:unavailable' | 'fail:download' | 'fail:relay' | 'fail:relay-missing' | 'fail:decode'

const METADATA = { title: 'Acquired test track', artist: 'Test source', duration: 12, isLive: false }
const SECONDS = 12
const SAMPLE_RATE = 44100
const BYTES = SECONDS * SAMPLE_RATE * 2

// The same 120 BPM pulse train scripts/verify-playback.mjs feeds through the file queue, as a mono WAV.
let fixture: Uint8Array<ArrayBuffer> | null = null
// A second of audio at a time, with a pause between, so the page keeps drawing frames while the fixture is made.
async function pulseWav(): Promise<Uint8Array<ArrayBuffer>> {
  if (fixture) return fixture
  const view = new DataView(new ArrayBuffer(44 + BYTES))
  const text = (offset: number, value: string) => { for (let i = 0; i < value.length; i += 1) view.setUint8(offset + i, value.charCodeAt(i)) }
  text(0, 'RIFF')
  view.setUint32(4, 36 + BYTES, true)
  text(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, SAMPLE_RATE, true)
  view.setUint32(28, SAMPLE_RATE * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  text(36, 'data')
  view.setUint32(40, BYTES, true)
  for (let start = 0; start < BYTES / 2; start += SAMPLE_RATE) {
    for (let i = start; i < Math.min(BYTES / 2, start + SAMPLE_RATE); i += 1) {
      const time = i / SAMPLE_RATE
      const pulse = 0.8 * Math.exp(-65 * (time % 0.5)) * Math.sin(2 * Math.PI * 80 * time)
      const pilot = 0.08 * Math.sin(2 * Math.PI * 440 * time)
      view.setInt16(44 + i * 2, Math.round(32767 * (pulse + pilot)), true)
    }
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0))
  }
  fixture = new Uint8Array(view.buffer)
  return fixture
}

const ytdlpError = (message: string) => Object.assign(new Error(message), { name: 'YtDlpError' })

export function createFakeRuntime(mode: FakeMode): YouTubeRuntime {
  // The real engine never contacts the relay while starting, so a relay fault is reported by its first call.
  if (mode === 'fail:relay') throw ytdlpError('CORS proxy error 502: Upstream request failed')
  const timers = new Set<number>()
  const pending = new Set<() => void>()
  let alive = true
  const pause = (ms: number) => new Promise<void>((resolve, reject) => {
    if (!alive) return reject(new Error('This yt-dlp instance was terminated'))
    const cancel = () => reject(new Error('This yt-dlp instance was terminated'))
    const timer = window.setTimeout(() => { timers.delete(timer); pending.delete(cancel); resolve() }, ms)
    timers.add(timer)
    pending.add(cancel)
  })

  return {
    async extractInfo(videoId) {
      await pause(150)
      if (mode === 'fail:unavailable') {
        throw ytdlpError(`ERROR: [youtube] ${videoId}: Video unavailable. This video may have been deleted, or the uploader has made it private.`)
      }
      return { handle: { id: videoId }, metadata: { ...METADATA } }
    },
    async download(_handle, onProgress) {
      if (mode === 'fail:download') {
        await pause(200)
        throw ytdlpError('ERROR: unable to download video data: HTTP Error 403: Forbidden')
      }
      if (mode === 'timeout') await pause(1e9)
      const span = mode === 'slow' ? 2500 : 600
      for (const step of [1, 2, 3, 4]) {
        await pause(span / 4)
        onProgress(Math.round((BYTES * step) / 5), BYTES)
      }
      await pause(span / 4)
      if (mode === 'fail:decode') return { bytes: new Uint8Array(2048), mimeType: 'audio/mp4' }
      return { bytes: await pulseWav(), mimeType: 'audio/wav' }
    },
    terminate() {
      alive = false
      for (const timer of timers) window.clearTimeout(timer)
      timers.clear()
      for (const cancel of pending) cancel()
      pending.clear()
    },
  }
}
