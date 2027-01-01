import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { loadYouTubeApi, youtubeError, type YTPlayer } from '@/audio/youtube'

export interface YouTubeDeckHandle {
  play: () => void
  pause: () => void
  seek: (seconds: number) => void
  setVolume: (volume: number) => void
  setRate: (rate: number) => number[]
  getPosition: () => number
  getDuration: () => number
  getRate: () => number
}

interface Props {
  deckId: 'A' | 'B'
  videoId: string
  onReady: (deckId: 'A' | 'B', title: string, artist: string, duration: number) => void
  onState: (deckId: 'A' | 'B', playing: boolean, ended?: boolean) => void
  onError: (deckId: 'A' | 'B', message: string) => void
  onRate: (deckId: 'A' | 'B', rate: number) => void
}

const YouTubeDeck = forwardRef<YouTubeDeckHandle, Props>(function YouTubeDeck(
  { deckId, videoId, onReady, onState, onError, onRate },
  ref,
) {
  const container = useRef<HTMLDivElement>(null)
  const mount = useRef<HTMLDivElement>(null)
  const player = useRef<YTPlayer | null>(null)
  const ready = useRef(false)
  const callbacks = useRef({ onReady, onState, onError, onRate })

  useEffect(() => {
    callbacks.current = { onReady, onState, onError, onRate }
  }, [onReady, onState, onError, onRate])

  useImperativeHandle(ref, () => ({
    play: () => { if (ready.current) player.current?.playVideo() },
    pause: () => { if (ready.current) player.current?.pauseVideo() },
    seek: (seconds) => { if (ready.current) player.current?.seekTo(Math.max(0, seconds), true) },
    setVolume: (volume) => { if (ready.current) player.current?.setVolume(Math.round(Math.min(1, Math.max(0, volume)) * 100)) },
    setRate: (rate) => {
      if (!ready.current || !player.current) return [1]
      player.current.setPlaybackRate(rate)
      return player.current.getAvailablePlaybackRates()
    },
    getPosition: () => ready.current ? player.current?.getCurrentTime() || 0 : 0,
    getDuration: () => ready.current ? player.current?.getDuration() || 0 : 0,
    getRate: () => ready.current ? player.current?.getPlaybackRate() || 1 : 1,
  }), [])

  useEffect(() => {
    let cancelled = false
    ready.current = false
    loadYouTubeApi().then((YT) => {
      if (cancelled || !mount.current) return
      if (player.current && typeof player.current.destroy === 'function') player.current.destroy()
      player.current = new YT.Player(mount.current, {
        videoId,
        width: '100%',
        height: '100%',
        host: 'https://www.youtube-nocookie.com',
        playerVars: { playsinline: 1, rel: 0, controls: 1, origin: window.location.origin },
        events: {
          onReady: (event) => {
            if (cancelled) return
            ready.current = true
            const data = event.target.getVideoData()
            callbacks.current.onReady(deckId, data.title || 'YouTube video', data.author || 'YouTube', event.target.getDuration())
          },
          onStateChange: (event) => {
            if (!cancelled && ready.current) callbacks.current.onState(deckId, event.data === YT.PlayerState.PLAYING, event.data === YT.PlayerState.ENDED)
          },
          onError: (event) => {
            if (cancelled) return
            ready.current = false
            callbacks.current.onError(deckId, youtubeError(event.data))
          },
          onPlaybackRateChange: (event) => { if (!cancelled && ready.current) callbacks.current.onRate(deckId, event.data) },
        },
      })
    }).catch((error: Error) => { if (!cancelled) callbacks.current.onError(deckId, error.message) })

    return () => {
      cancelled = true
      ready.current = false
      if (player.current && typeof player.current.destroy === 'function') player.current.destroy()
      player.current = null
    }
  }, [deckId, videoId])

  return (
    <div className="youtube-stage" ref={container} aria-label={`YouTube player for deck ${deckId}`}>
      <div ref={mount} className="youtube-mount" />
      <span className="youtube-source-label">YOUTUBE · OFFICIAL EMBED</span>
    </div>
  )
})

export default YouTubeDeck
