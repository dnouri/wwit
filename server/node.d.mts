import type { IncomingMessage, ServerResponse } from 'node:http'

export interface RelayOptions {
  /** Origins allowed to use the relay. `['*']` allows every origin. An entry ending in `:*` allows any port. */
  allowedOrigins?: string[]
  /** When set, requests must carry this value in X-Ytdlp-Key. */
  accessKey?: string
  /** Target host suffixes the relay forwards to. Defaults to YouTube hosts. */
  allowedHosts?: string[]
}

/** Connect-style middleware mounting the relay on any path; the target travels in the `url` query parameter. */
export function createRelayMiddleware(options?: RelayOptions): (req: IncomingMessage, res: ServerResponse, next: (error?: unknown) => void) => void
