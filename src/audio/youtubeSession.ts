import type { YouTubeSession } from './types'

/** Reads a cookies.txt text without keeping any cookie value. */
export interface SessionReading { count: number; signedIn: boolean; hasYouTube: boolean; hasHeader: boolean }
export type SessionParseResult = { ok: true; session: YouTubeSession; count: number; signedIn: boolean } | { ok: false; message: string }

const STORAGE_KEY = 'wwit-youtube-session'
// The first line yt-dlp insists on before it reads the rest of a cookie file.
const NETSCAPE_HEADER = '# Netscape HTTP Cookie File'
// Names yt-dlp's YouTube extractor treats as a signed-in account. yt-dlp calls a session signed in only when
// `LOGIN_INFO` is present next to one of the others.
const LOGIN_COOKIE = 'LOGIN_INFO'
const SAPISID_COOKIES = ['SAPISID', '__Secure-3PAPISID', '__Secure-1PAPISID']
// Well above any export of youtube.com cookies and below what a browser keeps for one site.
const MAX_TEXT_LENGTH = 2_000_000
const MAX_NAME_LENGTH = 80

// Storage can be unavailable; the session then lasts for this page's lifetime.
let memorySession: YouTubeSession | null | undefined

interface CookieLine { domain: string; name: string }

/** The domain and the name of every well-formed cookie line. Values are dropped here and never read again. */
function cookieLines(text: string): CookieLine[] {
  const lines: CookieLine[] = []
  for (const raw of text.split('\n')) {
    let line = raw.replace(/\r$/, '')
    if (!line) continue
    // curl marks an HttpOnly cookie with a prefix on the otherwise comment-like line.
    const httpOnly = line.startsWith('#HttpOnly_')
    if (httpOnly) line = line.slice('#HttpOnly_'.length)
    else if (line.startsWith('#')) continue
    const fields = line.split('\t')
    if (fields.length < 7) continue
    lines.push({ domain: fields[0].toLowerCase(), name: fields[5] })
  }
  return lines
}

const isYouTubeDomain = (domain: string) => {
  const bare = domain.replace(/\.+$/, '')
  return bare === 'youtube.com' || bare.endsWith('.youtube.com')
}

const sessionName = (name: string) => (name.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH) || 'cookies.txt')

/** Reads a cookies.txt text the way the engine will. The header and the domains are the only things looked at. */
export function readSession(text: string): SessionReading {
  const firstLine = text.split('\n', 1)[0].replace(/\r$/, '')
  const hasHeader = firstLine.trim() === NETSCAPE_HEADER
  const lines = cookieLines(text)
  const names = new Set(lines.filter((line) => isYouTubeDomain(line.domain)).map((line) => line.name))
  return {
    count: lines.length,
    hasHeader,
    hasYouTube: names.size > 0,
    signedIn: names.has(LOGIN_COOKIE) && SAPISID_COOKIES.some((name) => names.has(name)),
  }
}

/** Accepts a Netscape cookies.txt for youtube.com. A file without a signed-in YouTube login is accepted with `signedIn: false`. */
export function parseYouTubeSession(text: string, name: string): SessionParseResult {
  if (typeof text !== 'string' || text.length > MAX_TEXT_LENGTH) return { ok: false, message: 'This cookies.txt file is too large. Export the cookies of youtube.com only.' }
  const reading = readSession(text)
  if (!reading.hasHeader) return { ok: false, message: 'This is not a cookies.txt file: it does not start with the Netscape cookie header.' }
  if (!reading.hasYouTube) return { ok: false, message: 'This cookies.txt file has no cookies for youtube.com. Export it from a window that is signed in to YouTube.' }
  return { ok: true, session: { text, name: sessionName(name), addedAt: Date.now() }, count: reading.count, signedIn: reading.signedIn }
}

export function readYouTubeSession(): YouTubeSession | null {
  if (memorySession !== undefined) return memorySession
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null') as { text?: unknown; name?: unknown; addedAt?: unknown } | null
    if (typeof parsed?.text === 'string' && typeof parsed.name === 'string' && typeof parsed.addedAt === 'number') return { text: parsed.text, name: parsed.name, addedAt: parsed.addedAt }
  } catch {
    // A stored session that cannot be read is treated as none.
  }
  return null
}

/** A reading for the interface and the checks: whether a session is loaded, and whether it holds a YouTube login. */
export function sessionSummary(session: YouTubeSession | null): { loaded: boolean; signedIn: boolean; count: number } {
  if (!session) return { loaded: false, signedIn: false, count: 0 }
  const reading = readSession(session.text)
  return { loaded: true, signedIn: reading.signedIn, count: reading.count }
}

/** Returns false when the session could only be kept in memory. */
export function saveYouTubeSession(session: YouTubeSession | null): boolean {
  memorySession = session
  try {
    if (session) localStorage.setItem(STORAGE_KEY, JSON.stringify(session))
    else localStorage.removeItem(STORAGE_KEY)
    return true
  } catch {
    return false
  }
}
