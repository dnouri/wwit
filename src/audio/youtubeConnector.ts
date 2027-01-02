import type { YouTubeSession } from './types'
import { parseYouTubeSession } from './youtubeSession'

/**
 * The WWIT Connector, a browser extension that hands the YouTube cookies of this browser to the page. The page
 * cannot read them itself: they belong to another origin, and the ones that matter are HttpOnly. The page asks
 * the extension by its ID; the browser delivers the message only from the origins the extension lists, and the
 * extension checks the caller again. Nothing is sent anywhere until the visitor chooses the extension.
 */

export const CONNECTOR_MESSAGE_TYPE = 'wwit-youtube-cookies'
export const CONNECTOR_PROTOCOL_VERSION = 1
// The name a session from the extension carries, where a file carries its own name.
export const CONNECTOR_SESSION_NAME = 'Browser extension'

/**
 * The extension's ID in each browser. Chromium derives it from the public key in the extension's manifest, so
 * every install has the same one. Firefox pins its own with `browser_specific_settings.gecko.id`; that support
 * is not verified, so the place is empty until it is, and an empty ID is skipped.
 */
export const CONNECTOR_IDS: Readonly<Record<'chromium' | 'firefox', string>> = {
  chromium: 'lhfelmdphhnkccdngmoloagcmpndiool',
  firefox: '',
}

export type ConnectorFailure = 'unreachable' | 'bad-request' | 'no-cookies' | 'denied' | 'unsupported-version' | 'internal' | 'invalid-answer'
export type ConnectorResult = { ok: true; session: YouTubeSession } | { ok: false; code: ConnectorFailure; message: string }

/** An answer to the request: the cookies on success, or a `code` on failure. */
interface ConnectorAnswer extends Record<string, unknown> { version: number; ok: boolean; cookies?: unknown; code?: unknown }

/** One cookie as the extension reports it: exactly what a Netscape line needs. */
interface ConnectorCookie { name: string; value: string; domain: string; path: string; secure: boolean; httpOnly: boolean; expirationDate?: number }

const FAILURE_MESSAGES: Record<ConnectorFailure, string> = {
  unreachable: 'The WWIT Connector could not be reached. If it is installed, reload this page.',
  'bad-request': 'The WWIT Connector did not understand the request. Update it.',
  'no-cookies': 'This browser holds no cookies for youtube.com. Visit youtube.com, sign in, and try again.',
  denied: 'The WWIT Connector does not allow this page to ask for the cookies.',
  'unsupported-version': 'This page and the WWIT Connector speak different versions of the request. Update the extension.',
  internal: 'The WWIT Connector could not read the cookies. Try again.',
  'invalid-answer': 'The WWIT Connector answered in a shape this page does not read. Update it.',
}

const DAY_SECONDS = 86_400_00
// The first line yt-dlp insists on before it reads the rest of a cookie file.
const NETSCAPE_HEADER = '# Netscape HTTP Cookie File'

// The smallest part of `chrome.runtime` the page uses. A page sees `chrome.runtime` only when an extension lists
// its origin as externally connectable, and nothing else of the extension is reachable from here.
interface ConnectorRuntime {
  sendMessage(id: string, message: unknown, callback?: (answer: unknown) => void): Promise<unknown> | void
  lastError?: { message?: string }
}
declare global {
  interface Window { chrome?: { runtime?: ConnectorRuntime } }
}

const runtime = () => window.chrome?.runtime
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Sends one message to one extension ID and settles with its answer, or rejects when nobody answers: an
 * unknown ID, a refused origin, or a timeout. The callback and the promise form are both accepted, so the
 * call works on a `chrome.runtime` that answers either way.
 */
function send(id: string, message: unknown, timeoutMs: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = window.setTimeout(() => settle(undefined, new Error('The connector did not answer in time.')), timeoutMs)
    const settle = (answer: unknown, error: unknown) => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      if (error) reject(error)
      else resolve(answer)
    }
    const connector = runtime()
    if (!connector?.sendMessage) return settle(undefined, new Error('No extension is reachable from this page.'))
    try {
      const returned = connector.sendMessage(id, message, (answer: unknown) => settle(answer, connector.lastError?.message))
      if (returned && typeof (returned as Promise<unknown>).then === 'function') (returned as Promise<unknown>).then((answer) => settle(answer, undefined), (error: unknown) => settle(undefined, error))
    } catch (error) {
      settle(undefined, error)
    }
  })
}

/** Asks each known ID in turn and settles with the first answer, or with null when none answered. */
async function ask(timeoutMs: number): Promise<ConnectorAnswer | null> {
  for (const id of Object.values(CONNECTOR_IDS)) {
    if (!id) continue
    try {
      const answer = await send(id, { type: CONNECTOR_MESSAGE_TYPE, version: CONNECTOR_PROTOCOL_VERSION }, timeoutMs)
      if (isAnswer(answer)) return answer as ConnectorAnswer
    } catch {
      // This ID is not installed here, or it did not answer; the next one is asked.
    }
  }
  return null
}

const isAnswer = (answer: unknown): answer is ConnectorAnswer => isRecord(answer) && answer.version === CONNECTOR_PROTOCOL_VERSION && typeof answer.ok === 'boolean'

/**
 * Whether the connector is installed in this browser. Any answer, even a refusal, proves that it is. The
 * browser keeps the connector asleep between messages and takes a moment to wake it, so a slow first answer is
 * asked for once more before the connector counts as absent.
 */
export async function connectorAvailable(timeoutMs = 1500): Promise<boolean> {
  if ((await ask(timeoutMs)) !== null) return true
  return (await ask(timeoutMs * 3)) !== null
}

const isYoutubeDomain = (domain: string) => domain.replace(/^\.+/, '').toLowerCase().endsWith('youtube.com')
const clean = (text: unknown): text is string => typeof text === 'string' && text.length > 0 && !/[\t\r\n]/.test(text)

function cookieOf(entry: unknown): ConnectorCookie | null {
  if (!isRecord(entry)) return null
  const { name, value, domain, path, secure, httpOnly, expirationDate } = entry
  if (!clean(name) || typeof value !== 'string' || /[\t\r\n]/.test(value)) return null
  if (typeof domain !== 'string' || !isYoutubeDomain(domain) || typeof path !== 'string' || !path.startsWith('/')) return null
  if (typeof secure !== 'boolean' || typeof httpOnly !== 'boolean') return null
  if (expirationDate !== undefined && !(typeof expirationDate === 'number' && Number.isFinite(expirationDate))) return null
  return { name, value, domain, path, secure, httpOnly, ...(expirationDate !== undefined ? { expirationDate } : {}) }
}

/**
 * Writes the cookies the way yt-dlp reads them: domain, subdomains, path, secure, expiry, name, value. A
 * domain that starts with a dot is sent to subdomains too. A session cookie gets a day ahead, because the
 * format has no column for "no expiry" and yt-dlp insists on digits. curl marks an HttpOnly cookie with a
 * prefix on the line, the one form yt-dlp reads back.
 */
function toNetscapeText(cookies: ConnectorCookie[]): string {
  const lines = [NETSCAPE_HEADER]
  for (const cookie of cookies) {
    const expires = cookie.expirationDate && cookie.expirationDate > 0 ? Math.floor(cookie.expirationDate) : Math.floor(Date.now() / 1000) + DAY_SECONDS
    lines.push([
      cookie.httpOnly ? `#HttpOnly_${cookie.domain}` : cookie.domain,
      cookie.domain.startsWith('.') ? 'TRUE' : 'FALSE',
      cookie.path,
      cookie.secure ? 'TRUE' : 'FALSE',
      String(expires),
      cookie.name,
      cookie.value,
    ].join('\t'))
  }
  lines.push('')
  return lines.join('\n')
}

const failure = (code: ConnectorFailure): ConnectorResult => ({ ok: false, code, message: FAILURE_MESSAGES[code] })

/**
 * Asks the connector for the cookies of youtube.com and turns the answer into the session the engine reads.
 * One session per answer, with its own `addedAt`.
 */
export async function requestConnectorCookies(timeoutMs = 3000): Promise<ConnectorResult> {
  const answer = await ask(timeoutMs)
  if (!answer) return failure('unreachable')
  if (!answer.ok) {
    const code = typeof answer.code === 'string' && Object.prototype.hasOwnProperty.call(FAILURE_MESSAGES, answer.code) ? answer.code as ConnectorFailure : 'internal'
    return failure(code)
  }
  const entries: unknown[] = Array.isArray(answer.cookies) ? answer.cookies : []
  const cookies = entries.map(cookieOf)
  if (!cookies.length || cookies.some((cookie) => cookie === null)) return failure('invalid-answer')
  const parsed = parseYouTubeSession(toNetscapeText(cookies as ConnectorCookie[]), CONNECTOR_SESSION_NAME, 'extension')
  if (!parsed.ok) return failure('invalid-answer')
  return { ok: true, session: parsed.session }
}
