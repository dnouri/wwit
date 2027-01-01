export interface YTPlayer {
  playVideo(): void
  pauseVideo(): void
  cueVideoById(videoId: string): void
  seekTo(seconds: number, allowSeekAhead: boolean): void
  setVolume(volume: number): void
  getVolume(): number
  setPlaybackRate(rate: number): void
  getPlaybackRate(): number
  getAvailablePlaybackRates(): number[]
  getCurrentTime(): number
  getDuration(): number
  getVideoData(): { title?: string; author?: string; video_id?: string }
  destroy(): void
}

interface YTNamespace {
  Player: new (
    element: HTMLElement,
    options: {
      videoId?: string
      width?: string | number
      height?: string | number
      host?: string
      playerVars?: Record<string, string | number>
      events?: {
        onReady?: (event: { target: YTPlayer }) => void
        onStateChange?: (event: { data: number; target: YTPlayer }) => void
        onError?: (event: { data: number; target: YTPlayer }) => void
        onPlaybackRateChange?: (event: { data: number; target: YTPlayer }) => void
      }
    },
  ) => YTPlayer
  PlayerState: { PLAYING: number; PAUSED: number; ENDED: number; BUFFERING: number; CUED: number }
}

declare global {
  interface Window {
    YT?: YTNamespace
    onYouTubeIframeAPIReady?: () => void
  }
}

let apiPromise: Promise<YTNamespace> | null = null

export function loadYouTubeApi() {
  if (window.YT) return Promise.resolve(window.YT)
  if (apiPromise) return apiPromise
  apiPromise = new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      apiPromise = null
      reject(new Error('YouTube could not be reached. Check your connection or content blocker.'))
    }, 15000)
    window.onYouTubeIframeAPIReady = () => {
      window.clearTimeout(timeout)
      if (window.YT) resolve(window.YT)
      else reject(new Error('YouTube player failed to initialize.'))
    }
    const script = document.createElement('script')
    script.src = 'https://www.youtube.com/iframe_api'
    script.async = true
    script.onerror = () => {
      window.clearTimeout(timeout)
      apiPromise = null
      reject(new Error('YouTube could not be reached. Check your connection or content blocker.'))
    }
    document.head.appendChild(script)
  })
  return apiPromise
}

export function parseYouTubeUrl(input: string): string | null {
  const value = input.trim()
  if (/^[a-zA-Z0-9_-]{11}$/.test(value)) return value
  try {
    const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`)
    const host = url.hostname.toLowerCase().replace(/^www\./, '')
    if (host === 'youtu.be') {
      const id = url.pathname.split('/').filter(Boolean)[0]
      return /^[a-zA-Z0-9_-]{11}$/.test(id || '') ? id : null
    }
    if (!['youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com'].includes(host)) return null
    const queryId = url.searchParams.get('v')
    if (queryId && /^[a-zA-Z0-9_-]{11}$/.test(queryId)) return queryId
    const parts = url.pathname.split('/').filter(Boolean)
    if (['embed', 'shorts', 'live', 'v'].includes(parts[0])) {
      const id = parts[1]
      return /^[a-zA-Z0-9_-]{11}$/.test(id || '') ? id : null
    }
  } catch {
    return null
  }
  return null
}

export function youtubeError(code: number) {
  const messages: Record<number, string> = {
    2: 'Invalid YouTube video ID.',
    5: 'YouTube could not play this video in the embedded player.',
    100: 'Video unavailable, private, or removed.',
    101: 'The owner does not allow embedded playback.',
    150: 'The owner does not allow embedded playback.',
  }
  return messages[code] || `YouTube playback error (${code}).`
}
