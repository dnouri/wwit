import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { pipeline, Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { createRelayHandler } from './relay.mjs'

// Bridges Node's IncomingMessage/ServerResponse to the web-standard relay handler.
async function toRequest(req) {
  const headers = new Headers()
  for (const [name, value] of Object.entries(req.headers)) {
    if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value)
  }
  const method = req.method || 'GET'
  const chunks = []
  if (method !== 'GET' && method !== 'HEAD') {
    for await (const chunk of req) chunks.push(chunk)
  }
  return new Request(`http://relay.invalid${req.url || '/'}`, {
    method,
    headers,
    body: chunks.length ? Buffer.concat(chunks) : null,
  })
}

async function send(res, response) {
  const headers = {}
  for (const [name, value] of response.headers) headers[name] = name in headers ? `${headers[name]}, ${value}` : value
  res.writeHead(response.status, headers)
  if (!response.body) {
    res.end()
    return
  }
  // The callback form is the one that accepts an HTTP response as the destination on every Node release.
  await new Promise((resolve, reject) => {
    pipeline(Readable.fromWeb(response.body), res, (error) => (error ? reject(error) : resolve()))
  })
}

export function createRelayMiddleware(options) {
  const relay = createRelayHandler(options)
  return async (req, res, next) => {
    try {
      await send(res, await relay(await toRequest(req)))
    } catch (error) {
      if (!res.headersSent) return next(error)
      // A stream that failed part-way, or a client that hung up, can only be closed.
      res.destroy()
    }
  }
}

const list = (value) => (value || '').split(',').map((entry) => entry.trim()).filter(Boolean)

// Vite imports this file for its middleware; only `node server/node.mjs` starts a listener.
if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const host = process.env.HOST || '127.0.0.1'
  const port = Number(process.env.PORT || 8787)
  const origins = list(process.env.ALLOWED_ORIGINS)
  const middleware = createRelayMiddleware({
    allowedOrigins: origins.length ? origins : ['*'],
    accessKey: process.env.ACCESS_KEY || undefined,
    allowedHosts: list(process.env.ALLOWED_HOSTS).length ? list(process.env.ALLOWED_HOSTS) : undefined,
  })
  createServer((req, res) => void middleware(req, res, () => {
    res.statusCode = 500
    res.end('Relay failed')
  })).listen(port, host, () => {
    console.log(`WWIT relay listening on http://${host}:${port}/ (forward as /ytdlp-proxy)`)
  })
}
