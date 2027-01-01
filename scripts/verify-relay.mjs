import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, writeFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { createRelayMiddleware } from '../server/node.mjs'
import { createRelayHandler, DEFAULT_ALLOWED_HOSTS } from '../server/relay.mjs'
import worker from '../server/worker.mjs'

const target = process.env.TARGET_URL || 'http://127.0.0.1:4173'
const outputDir = process.env.UI_RESULTS_DIR || 'test-results-local'
const report = { pass: false, checks: [] }
const check = (name, condition, details) => {
  report.checks.push({ name, pass: Boolean(condition), ...(details === undefined ? {} : { details }) })
  assert.ok(condition, details === undefined ? name : `${name}: ${JSON.stringify(details)}`)
}

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))
const relayUrl = (base, upstream) => `${base}/ytdlp-proxy?url=${encodeURIComponent(upstream)}`
const proxied = (base, upstream, headers = {}, init = {}) => fetch(relayUrl(base, upstream), { ...init, headers: { 'X-Ytdlp-Key': 'k1', ...headers } })

// A 300 KB body with every byte pattern, so a truncated or reordered stream cannot pass.
const body = Buffer.alloc(300 * 1024)
for (let index = 0; index < body.length; index += 1) body[index] = (index * 7 + (index >> 8)) & 255

const upstream = createServer((request, response) => {
  if (request.url === '/redirect') { response.writeHead(302, { Location: '/file' }); response.end(); return }
  if (request.url === '/echo') {
    const chunks = []
    request.on('data', (chunk) => chunks.push(chunk))
    request.on('end', () => {
      response.writeHead(200, { 'content-type': 'application/json', 'set-cookie': ['a=1', 'b=2'] })
      response.end(JSON.stringify({ method: request.method, body: Buffer.concat(chunks).toString(), headers: request.headers }))
    })
    return
  }
  if (request.url === '/file') { response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(body.length) }); response.end(body); return }
  if (request.url === '/gzip') {
    const compressed = gzipSync('a compressed answer that the runtime decodes before the relay sees it')
    response.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'gzip', 'content-length': String(compressed.length) })
    response.end(compressed)
    return
  }
  response.writeHead(404, { 'content-type': 'text/plain' })
  response.end('missing')
})
const relay = createServer()

try {
  const upstreamPort = await listen(upstream)
  const upstreamBase = `http://127.0.0.1:${upstreamPort}`
  const middleware = createRelayMiddleware({ accessKey: 'k1', allowedHosts: ['127.0.0.1'], allowedOrigins: ['https://party.example'] })
  relay.on('request', (request, response) => void middleware(request, response, (error) => {
    if (response.headersSent) return response.destroy()
    response.statusCode = 500
    response.end(String(error))
  }))
  const relayPort = await listen(relay)
  const relayBase = `http://127.0.0.1:${relayPort}`

  const file = await proxied(relayBase, `${upstreamBase}/file`)
  const streamed = Buffer.from(await file.arrayBuffer())
  check('A large body streams through the Node adapter unchanged', file.status === 200 && streamed.equals(body), { status: file.status, bytes: streamed.length, expected: body.length })
  check('Upstream status travels in X-Ytdlp-Status on an HTTP 200', file.headers.get('x-ytdlp-status') === '200', file.headers.get('x-ytdlp-status'))
  const fileHeaders = JSON.parse(file.headers.get('x-ytdlp-response-headers'))
  check('Upstream response headers reach yt-dlp as JSON pairs', fileHeaders.some(([name, value]) => name === 'content-type' && value === 'application/octet-stream'), fileHeaders)

  const redirect = await proxied(relayBase, `${upstreamBase}/redirect`)
  await redirect.arrayBuffer()
  const redirectHeaders = JSON.parse(redirect.headers.get('x-ytdlp-response-headers'))
  check('A redirect is handed to yt-dlp instead of followed', redirect.headers.get('x-ytdlp-status') === '302' && redirectHeaders.some(([name, value]) => name === 'location' && value === '/file'), { status: redirect.headers.get('x-ytdlp-status'), redirectHeaders })

  const posted = await proxied(relayBase, `${upstreamBase}/echo`, {
    'Content-Type': 'application/json',
    'X-Ytdlp-Headers': JSON.stringify({ 'Content-Type': 'application/json', 'User-Agent': 'yt-dlp', 'Accept-Encoding': 'identity', Cookie: 'visitor=1' }),
  }, { method: 'POST', body: '{"videoId":"dQw4w9WgXcQ"}' })
  const echoed = JSON.parse(await posted.text())
  check('POST bodies and yt-dlp headers are forwarded', posted.status === 200 && echoed.method === 'POST' && echoed.body === '{"videoId":"dQw4w9WgXcQ"}', { status: posted.status, method: echoed.method, body: echoed.body })
  // The runtime that performs the upstream fetch chooses its own Accept-Encoding, exactly as a browser would for yt-dlp.
  check("The client's Accept-Encoding is not forwarded; yt-dlp's other headers are", echoed.headers['accept-encoding'] !== 'identity' && echoed.headers['user-agent'] === 'yt-dlp' && echoed.headers.cookie === 'visitor=1', echoed.headers)
  const echoHeaders = JSON.parse(posted.headers.get('x-ytdlp-response-headers'))
  check('Repeated Set-Cookie headers stay separate', echoHeaders.filter(([name]) => name === 'set-cookie').length === 2, echoHeaders)

  const compressed = await proxied(relayBase, `${upstreamBase}/gzip`)
  const compressedHeaders = JSON.parse(compressed.headers.get('x-ytdlp-response-headers'))
  check('A decoded body arrives without the stale Content-Length and Content-Encoding', (await compressed.text()) === 'a compressed answer that the runtime decodes before the relay sees it' && !compressedHeaders.some(([name]) => name === 'content-length' || name === 'content-encoding'), compressedHeaders)

  const missing = await proxied(relayBase, `${upstreamBase}/nowhere`)
  check('An upstream 404 is reported as data, not as a relay failure', missing.status === 200 && missing.headers.get('x-ytdlp-status') === '404' && (await missing.text()) === 'missing')

  const noKey = await fetch(relayUrl(relayBase, `${upstreamBase}/file`))
  const wrongKey = await proxied(relayBase, `${upstreamBase}/file`, { 'X-Ytdlp-Key': 'nope' })
  check('The access key is required', noKey.status === 403 && wrongKey.status === 403 && noKey.headers.get('x-ytdlp-status') === null)
  const otherHost = await proxied(relayBase, `http://localhost:${upstreamPort}/file`)
  const spoofedHost = await proxied(relayBase, 'https://youtube.com.evil.example/watch')
  check('Hosts outside the allowlist are refused', otherHost.status === 403 && spoofedHost.status === 403)
  const injected = await proxied(relayBase, `${upstreamBase}/file`, { 'X-Ytdlp-Headers': JSON.stringify({ Accept: '*/*', Cookie: 'a=1\r\nX-Injected: yes' }) })
  const malformed = await proxied(relayBase, `${upstreamBase}/file`, { 'X-Ytdlp-Headers': '{not json' })
  check('Header injection and malformed header JSON are refused', injected.status === 400 && malformed.status === 400)
  const noTarget = await fetch(`${relayBase}/ytdlp-proxy`, { headers: { 'X-Ytdlp-Key': 'k1' } })
  check('A request without a target is refused', noTarget.status === 400)

  const preflight = await fetch(relayUrl(relayBase, `${upstreamBase}/file`), { method: 'OPTIONS', headers: { Origin: 'https://party.example', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'x-ytdlp-headers, x-ytdlp-key' } })
  check('Preflight from an allowed origin permits the protocol headers', preflight.status === 204 && preflight.headers.get('access-control-allow-origin') === 'https://party.example' && /x-ytdlp-headers/i.test(preflight.headers.get('access-control-allow-headers')) && /x-ytdlp-key/i.test(preflight.headers.get('access-control-allow-headers')), Object.fromEntries(preflight.headers))
  const fromPage = await proxied(relayBase, `${upstreamBase}/file`, { Origin: 'https://party.example' })
  await fromPage.arrayBuffer()
  check('A proxied response exposes the protocol headers to the page', fromPage.headers.get('access-control-allow-origin') === 'https://party.example' && /^X-Ytdlp-Status, X-Ytdlp-Reason, X-Ytdlp-Response-Headers$/.test(fromPage.headers.get('access-control-expose-headers')), Object.fromEntries(fromPage.headers))
  // A page on a public site that calls a relay on the visitor's own machine sends this preflight.
  const privateNetwork = await fetch(relayUrl(relayBase, `${upstreamBase}/file`), { method: 'OPTIONS', headers: { Origin: 'https://party.example', 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Private-Network': 'true' } })
  check('A preflight that asks for the private network is granted', privateNetwork.status === 204 && privateNetwork.headers.get('access-control-allow-private-network') === 'true', Object.fromEntries(privateNetwork.headers))
  const ordinary = await fetch(relayUrl(relayBase, `${upstreamBase}/file`), { method: 'OPTIONS', headers: { Origin: 'https://party.example', 'Access-Control-Request-Method': 'GET' } })
  check('A preflight without the request does not send the grant', ordinary.headers.get('access-control-allow-private-network') === null)

  const foreign = await fetch(relayUrl(relayBase, `${upstreamBase}/file`), { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } })
  const foreignGet = await proxied(relayBase, `${upstreamBase}/file`, { Origin: 'https://evil.example' })
  await foreignGet.arrayBuffer()
  check('Other origins are refused even with a valid key', foreign.status === 403 && foreignGet.status === 403)

  const fetchUpstream = async (url) => new Response(url.hostname)
  const direct = createRelayHandler({ fetchUpstream })
  for (const host of ['www.youtube.com', 'youtu.be', 'rr12---sn-uxax3vh50nugp5-8pxe7.googlevideo.com', 'manifest.googlevideo.com', 'youtubei.googleapis.com']) {
    const response = await direct(new Request(`http://relay/ytdlp-proxy?url=${encodeURIComponent(`https://${host}/`)}`))
    check(`Default allowlist admits ${host}`, response.status === 200 && await response.text() === host, response.status)
  }
  for (const upstreamUrl of ['https://example.com/', 'https://youtube.com.evil.example/', 'https://notgooglevideo.com/', 'file:///etc/passwd', 'http://169.254.169.254/']) {
    const response = await direct(new Request(`http://relay/ytdlp-proxy?url=${encodeURIComponent(upstreamUrl)}`))
    await response.body?.cancel()
    check(`Default allowlist refuses ${upstreamUrl}`, response.status === 403 || response.status === 400, response.status)
  }
  check('The default allowlist lists only YouTube hosts', DEFAULT_ALLOWED_HOSTS.every((host) => /youtube|youtu\.be|googlevideo|ytimg|googleusercontent|googleapis\.com$/.test(host)), DEFAULT_ALLOWED_HOSTS)

  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = fetchUpstream
    const workerRequest = (host, env) => worker.fetch(new Request(relayUrl('https://relay.example', `https://${host}/`), {
      headers: { Origin: 'https://party.example' },
    }), env)
    const defaultResponse = await workerRequest('www.youtube.com')
    check('Worker defaults allow a YouTube request from the browser', defaultResponse.headers.get('access-control-allow-origin') === '*' && await defaultResponse.text() === 'www.youtube.com')
    const empty = await workerRequest('manifest.googlevideo.com', { ALLOWED_HOSTS: ' , ' })
    check('An empty Worker host list keeps the defaults', await empty.text() === 'manifest.googlevideo.com')
    const narrow = { ALLOWED_HOSTS: ' youtube.com, youtu.be ' }
    check('The Worker accepts a configured host', await (await workerRequest('youtu.be', narrow)).text() === 'youtu.be')
    check('The Worker refuses a host removed by configuration', (await workerRequest('manifest.googlevideo.com', narrow)).status === 403)
  } finally {
    globalThis.fetch = originalFetch
  }

  // The relay as mounted by `vite preview`, which is what the development workflow uses.
  // Vite installs its own CORS middleware ahead of plugin middleware, so it answers the preflight for every
  // route. What matters to a page is that the preflight permits the protocol headers and the reply exposes them.
  const mountedPreflight = await fetch(`${target}/ytdlp-proxy?url=${encodeURIComponent('https://www.youtube.com/')}`, { method: 'OPTIONS', headers: { Origin: 'https://party.example', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'x-ytdlp-headers, x-ytdlp-key' } })
  const mountedHeaders = Object.fromEntries(mountedPreflight.headers)
  check('The preview relay answers preflight', mountedPreflight.status === 204 && /post/i.test(mountedHeaders['access-control-allow-methods']) && /x-ytdlp-headers/i.test(mountedHeaders['access-control-allow-headers']), mountedHeaders)
  const mountedRefused = await fetch(`${target}/ytdlp-proxy?url=${encodeURIComponent('https://example.com/')}`, { headers: { Origin: 'https://party.example' } })
  check('The preview relay refuses hosts outside the allowlist, readably by the page', mountedRefused.status === 403 && mountedRefused.headers.get('x-ytdlp-status') === null && mountedRefused.headers.get('access-control-allow-origin') === '*', Object.fromEntries(mountedRefused.headers))
  await mountedRefused.arrayBuffer()
  const mountedMissing = await fetch(`${target}/ytdlp-proxy`)
  check('The preview relay refuses a request without a target', mountedMissing.status === 400)
  const shell = await fetch(target)
  check('The preview still serves the application shell', shell.status === 200 && /<div id="root">/.test(await shell.text()))

  report.pass = true
} catch (error) {
  report.failure = error.message
  process.exitCode = 1
} finally {
  relay.close()
  upstream.close()
  await mkdir(outputDir, { recursive: true })
  const json = JSON.stringify(report, null, 2)
  await writeFile(`${outputDir}/relay.json`, `${json}\n`)
  console.log(json)
}
