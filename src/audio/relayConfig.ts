export interface RelayConfig { url: string; key?: string }

export type RelayTextValidation = { ok: true; config: RelayConfig } | { ok: false; message: string }
export type RelayProbe = { ok: true } | { ok: false; message: string }

const STORAGE_KEY = 'wwit-youtube-relay'
const PROBE_TIMEOUT_MS = 6000
const PROBE_TARGET = 'https://www.youtube.com/robots.txt'
const LOOPBACK = /^(?:localhost|127\.0\.0\.1|\[::1\]|.+\.localhost)$/i
export const isLoopbackHost = (hostname: string) => LOOPBACK.test(hostname)

// Storage can be unavailable; the relay then stays configured for this page's lifetime.
let memoryConfig: RelayConfig | null | undefined

const withoutTrailingSlash = (value: string) => value.replace(/\/+$/, '') || '/'

export function validateRelayText(url: string, key = ''): RelayTextValidation {
  const trimmed = url.trim()
  if (!trimmed) return { ok: false, message: 'Enter the relay address.' }
  if (/[?#]/.test(trimmed)) return { ok: false, message: 'The address cannot contain a query or a fragment.' }
  const relative = trimmed.startsWith('/') && !trimmed.startsWith('//')
  let parsed: URL
  try {
    parsed = new URL(relative ? `http://relay.invalid${trimmed}` : trimmed)
  } catch {
    return { ok: false, message: 'Use an http(s):// address or a path that starts with /.' }
  }
  if (!relative) {
    if (!/^https?:\/\//i.test(trimmed)) return { ok: false, message: 'Use http:// or https://.' }
    if (parsed.protocol === 'http:' && !isLoopbackHost(parsed.hostname)) return { ok: false, message: 'A relay on another machine needs https://.' }
    if (parsed.username || parsed.password) return { ok: false, message: 'Keep the access key out of the address. Use the key field.' }
  }
  const cleanKey = key.trim()
  if (/[^ -~]/.test(cleanKey)) return { ok: false, message: 'The access key may only use printable ASCII characters.' }
  return { ok: true, config: { url: withoutTrailingSlash(relative ? trimmed : parsed.href), ...(cleanKey ? { key: cleanKey } : {}) } }
}

export function readSavedRelayConfig(): RelayConfig | undefined {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return undefined
    const parsed = JSON.parse(raw) as { url?: unknown; key?: unknown }
    if (typeof parsed?.url !== 'string') return undefined
    const result = validateRelayText(parsed.url, typeof parsed.key === 'string' ? parsed.key : '')
    return result.ok ? result.config : undefined
  } catch {
    return undefined
  }
}

// The relay the project runs for everyone, so a hosted copy of WWIT loads YouTube audio before any setup.
// A visitor who sets another relay under RELAY stops using it. Empty until the worker is deployed;
// `npm run deploy:relay` publishes it and this constant then names its address.
export const DEFAULT_RELAY_URL = ''

function fallbackRelayConfig(): RelayConfig | undefined {
  const result = validateRelayText(import.meta.env.VITE_YTDLP_PROXY_URL ?? '', import.meta.env.VITE_YTDLP_PROXY_KEY ?? '')
  if (result.ok) return result.config
  // `npm run dev` and `npm run preview` mount a relay at this path.
  if (isLoopbackHost(location.hostname)) return { url: '/ytdlp-proxy' }
  const fallback = validateRelayText(DEFAULT_RELAY_URL)
  return fallback.ok ? fallback.config : undefined
}

export function readRelayConfig(): RelayConfig | undefined {
  return (memoryConfig === undefined ? readSavedRelayConfig() : memoryConfig) ?? fallbackRelayConfig()
}

/** Returns false when the relay could only be kept in memory. */
export function saveRelayConfig(config: RelayConfig | null): boolean {
  memoryConfig = config
  try {
    if (config) localStorage.setItem(STORAGE_KEY, JSON.stringify(config))
    else localStorage.removeItem(STORAGE_KEY)
    return true
  } catch {
    return false
  }
}

/** A label for the interface. The key is deliberately not part of it. */
export function relayLabel(config: RelayConfig): string {
  if (config.url.startsWith('/')) return 'THIS MACHINE'
  const host = new URL(config.url).host
  return host === location.host ? 'THIS SITE' : host
}

export async function probeRelay(config: RelayConfig, signal?: AbortSignal): Promise<RelayProbe> {
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  if (signal?.aborted) controller.abort()
  const timer = window.setTimeout(onAbort, PROBE_TIMEOUT_MS)
  try {
    const response = await fetch(`${config.url}?url=${encodeURIComponent(PROBE_TARGET)}`, {
      signal: controller.signal,
      cache: 'no-store',
      headers: config.key ? { 'X-Ytdlp-Key': config.key } : undefined,
    })
    await response.arrayBuffer().catch(() => undefined)
    if (response.status === 403) return { ok: false, message: 'The relay rejected this page or the access key. Check the relay address and key.' }
    if (response.status === 404) return { ok: false, message: 'Nothing is running at this address. Check the relay address.' }
    if (response.status >= 500) return { ok: false, message: 'The relay answered with an error. Check the relay address and key.' }
    if (!response.headers.get('X-Ytdlp-Status')) return { ok: false, message: 'This address does not answer as a relay. Check the relay address.' }
    return { ok: true }
  } catch {
    if (signal?.aborted) return { ok: false, message: 'Cancelled.' }
    return { ok: false, message: controller.signal.aborted ? 'The relay did not answer in time. Check the relay address and key.' : 'The relay could not be reached from this browser. Check the relay address and key.' }
  } finally {
    window.clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}
