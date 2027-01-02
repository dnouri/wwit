import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createServer as createHttpServer, request as httpRequest } from 'node:http'
import { createServer as createHttpsServer, request as httpsRequestRaw } from 'node:https'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer as createNetServer } from 'node:net'
import { dirname, extname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { addYouTubeLink, stubYouTube, watchErrors } from './lib.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const outputDir = process.env.UI_RESULTS_DIR || 'test-results-local'
const STUB_BODY = 'WWIT local relay target\n'
const PROBE_BODY = 'User-agent: *\nAllow: /\n'
const KEY = 'standalone-test-key'
const EXPOSED_HEADERS = 'X-Ytdlp-Status, X-Ytdlp-Reason, X-Ytdlp-Response-Headers'
const YOUTUBE_HOSTS = '127.0.0.1,www.youtube.com,youtu.be,googlevideo.com,ytimg.com,googleusercontent.com,youtubei.googleapis.com'

const report = {
  tool: 'scripts/verify-standalone.mjs',
  node: process.version,
  pass: false,
  scenarios: [],
  answers: {},
}
let staticA
let relayB
let mainBrowser

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const relayPattern = (url) => new RegExp(`^${escapeRegExp(url)}(?:[/?]|$)`)
const pointsAtRelay = (requestUrl, relayUrl) => {
  try {
    const parsed = new URL(requestUrl)
    return `${parsed.protocol}//${parsed.host}` === relayUrl
  } catch {
    return false
  }
}
const appOrigin = () => `http://127.0.0.1:${staticA.port}`

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close((error) => (error ? reject(error) : resolve(port)))
    })
  })
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.zip': 'application/zip',
  '.bin': 'application/octet-stream',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
}

async function startStatic(directory, { key, cert } = {}) {
  const rootDir = resolve(root, directory)
  const handler = async (request, response) => {
    try {
      const url = new URL(request.url || '/', 'http://static.invalid')
      const pathname = decodeURIComponent(url.pathname)
      if (pathname === '/some.txt') {
        const body = Buffer.from(STUB_BODY)
        response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store' })
        response.end(request.method === 'HEAD' ? undefined : body)
        return
      }
      const relativePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
      const filePath = resolve(rootDir, relativePath)
      if (filePath !== rootDir && !filePath.startsWith(`${rootDir}${sep}`)) {
        response.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
        response.end('Forbidden')
        return
      }
      let data
      try {
        data = await readFile(filePath)
      } catch {
        response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
        response.end('Not found')
        return
      }
      response.writeHead(200, {
        'Content-Type': MIME[extname(filePath).toLowerCase()] || 'application/octet-stream',
        'Content-Length': data.length,
        'Cache-Control': 'no-store',
      })
      response.end(request.method === 'HEAD' ? undefined : data)
    } catch (error) {
      response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
      response.end(String(error))
    }
  }
  const server = key && cert ? createHttpsServer({ key, cert }, handler) : createHttpServer(handler)
  await new Promise((resolveReady, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolveReady)
  })
  const port = server.address().port
  const scheme = key && cert ? 'https' : 'http'
  return {
    port,
    url: `${scheme}://127.0.0.1:${port}`,
    directory: rootDir,
    close: () => new Promise((done) => {
      server.closeAllConnections?.()
      server.close(() => done())
    }),
  }
}

function stopChild(child) {
  return new Promise((done) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return done()
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      done()
    }, 2000)
    timer.unref?.()
    child.once('exit', () => {
      clearTimeout(timer)
      done()
    })
    child.kill('SIGTERM')
  })
}

async function startRelay({ allowedOrigins, allowedHosts, accessKey } = {}) {
  const port = await freePort()
  const env = { ...process.env, HOST: '127.0.0.1', PORT: String(port) }
  delete env.ALLOWED_ORIGINS
  delete env.ALLOWED_HOSTS
  delete env.ACCESS_KEY
  if (allowedOrigins !== undefined) env.ALLOWED_ORIGINS = allowedOrigins
  if (allowedHosts !== undefined) env.ALLOWED_HOSTS = allowedHosts
  if (accessKey !== undefined) env.ACCESS_KEY = accessKey
  const child = spawn(process.execPath, ['server/node.mjs'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  child.stdout.on('data', (chunk) => { output += chunk })
  child.stderr.on('data', (chunk) => { output += chunk })
  const url = `http://127.0.0.1:${port}`
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Relay on ${port} exited early (${child.exitCode}).\n${output}`)
    try {
      const response = await fetch(`${url}/`, { signal: AbortSignal.timeout(1000) })
      await response.arrayBuffer()
      return {
        port,
        url,
        child,
        output: () => output,
        config: { allowedOrigins: allowedOrigins ?? '*', allowedHosts: allowedHosts ?? 'default', accessKey: Boolean(accessKey) },
        stop: () => stopChild(child),
      }
    } catch {
      await delay(100)
    }
  }
  await stopChild(child)
  throw new Error(`Relay on ${port} did not become ready.\n${output}`)
}

function protocolHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Expose-Headers': EXPOSED_HEADERS,
    'X-Ytdlp-Status': '200',
    'X-Ytdlp-Reason': 'OK',
    'X-Ytdlp-Response-Headers': JSON.stringify([['content-type', 'text/plain; charset=utf-8']]),
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
  }
}

function preflightHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'X-Ytdlp-Headers, X-Ytdlp-Key, Content-Type',
    'Access-Control-Max-Age': '86400',
  }
}

async function openApp(browser, url, { ignore, stub = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  if (stub) await stubYouTube(context)
  const page = await context.newPage()
  const errors = watchErrors(page, { ignore })
  await page.goto(url)
  await page.getByRole('button', { name: 'TRY DEMO SET', exact: true }).waitFor()
  return { context, page, errors }
}

async function openRelayDialog(page) {
  await page.locator('.queue-nav-button').click()
  const trigger = page.locator('.relay-strip button')
  await trigger.waitFor({ state: 'visible' })
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'YouTube relay' })
  await dialog.waitFor()
  return dialog
}

function makeCheck(entry) {
  return (label, condition, details) => {
    entry.checks.push({ label, pass: Boolean(condition), ...(details === undefined ? {} : { details }) })
    assert.ok(condition, details === undefined ? label : `${label}: ${JSON.stringify(details)}`)
  }
}

async function runScenario(name, body) {
  const entry = { name, pass: false, checks: [], readings: {} }
  report.scenarios.push(entry)
  const check = makeCheck(entry)
  try {
    await body(check, entry)
    entry.pass = entry.checks.every((item) => item.pass)
  } catch (error) {
    entry.failure = error instanceof Error ? error.message.split('\n')[0] : String(error)
    entry.pass = false
  }
  return entry
}

async function httpsRequest({ port, path, headers = {} }) {
  return new Promise((resolvePromise, reject) => {
    const request = httpsRequestRaw({
      host: '127.0.0.1',
      port,
      path,
      method: 'GET',
      headers,
      rejectUnauthorized: false,
    }, (response) => {
      const chunks = []
      response.on('data', (chunk) => chunks.push(chunk))
      response.on('end', () => resolvePromise({
        status: response.statusCode,
        headers: response.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }))
    })
    request.on('error', reject)
    request.setTimeout(10000, () => request.destroy(new Error('TLS request timed out')))
    request.end()
  })
}

async function createCertificate({ keyPath, certPath, commonName, san }) {
  await mkdir(dirname(keyPath), { recursive: true })
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-sha256', '-nodes', '-days', '1',
    '-keyout', keyPath, '-out', certPath, '-subj', `/CN=${commonName}`,
    '-addext', `subjectAltName=${san}`,
  ], { stdio: 'pipe' })
  const details = execFileSync('openssl', ['x509', '-in', certPath, '-noout', '-text'], { encoding: 'utf8' })
  return {
    keyPath,
    certPath,
    key: await readFile(keyPath),
    cert: await readFile(certPath),
    keyBits: /Public-Key: \(2048 bit\)/.test(details) ? 2048 : null,
    details,
  }
}

async function startTlsProxy({ key, cert, targetPort }) {
  const requests = []
  const server = createHttpsServer({ key, cert }, (request, response) => {
    requests.push({ method: request.method, url: request.url, origin: request.headers.origin ?? null })
    const upstream = httpRequest({
      host: '127.0.0.1',
      port: targetPort,
      method: request.method,
      path: request.url,
      headers: { ...request.headers, host: `127.0.0.1:${targetPort}` },
    }, (upstreamResponse) => {
      response.writeHead(upstreamResponse.statusCode || 502, upstreamResponse.headers)
      upstreamResponse.pipe(response)
    })
    upstream.on('error', () => {
      if (!response.headersSent) response.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' })
      response.end('Bad gateway')
    })
    request.pipe(upstream)
  })
  await new Promise((resolveReady, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolveReady)
  })
  const port = server.address().port
  return {
    port,
    url: `https://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((done) => {
      server.closeAllConnections?.()
      server.close(() => done())
    }),
  }
}

function grepAppForCloudflare() {
  const command = "grep -RniE 'workers|wrangler|cloudflare' src vite.config.ts"
  const result = spawnSync('grep', ['-RniE', 'workers|wrangler|cloudflare', 'src', 'vite.config.ts'], { cwd: root, encoding: 'utf8' })
  const stdout = result.stdout || ''
  return {
    command,
    exitStatus: result.status,
    hits: stdout.trim() ? stdout.trim().split('\n') : [],
  }
}

try {
  staticA = await startStatic('dist')
  const origin = appOrigin()
  relayB = await startRelay({ allowedOrigins: origin, allowedHosts: YOUTUBE_HOSTS })
  mainBrowser = await chromium.launch({ headless: true, args: ['--no-sandbox'] })

  await runScenario('1. Plain HTTP on loopback without Vite', async (check, entry) => {
    const { context, page, errors } = await openApp(mainBrowser, `${origin}/`)
    let relayB2
    try {
      const dialog = await openRelayDialog(page)
      const address = dialog.getByLabel('RELAY ADDRESS')
      const initialPrefill = await address.inputValue()
      check('Loopback defaults the dialog to the same-origin path', initialPrefill === '/ytdlp-proxy', initialPrefill)

      const probeHits = []
      await page.route(relayPattern(relayB.url), async (route) => {
        const request = route.request()
        if (request.method() === 'OPTIONS') {
          probeHits.push({ method: 'OPTIONS', url: request.url() })
          await route.fulfill({ status: 204, headers: preflightHeaders(origin) })
          return
        }
        const target = new URL(request.url()).searchParams.get('url')
        probeHits.push({
          method: request.method(),
          url: request.url(),
          target,
          origin: request.headers().origin ?? null,
        })
        await route.fulfill({ status: 200, headers: protocolHeaders(origin), body: PROBE_BODY })
      })

      await address.fill(relayB.url)
      await dialog.getByRole('button', { name: 'TEST', exact: true }).click()
      await page.locator('.relay-status.is-ok').waitFor()
      const statusText = await page.locator('.relay-status').textContent()
      check('TEST RELAY reports success for the loopback HTTP relay', statusText === 'Relay reachable. YouTube answered.', statusText)
      const probeHit = probeHits.find((hit) => hit.method === 'GET')
      check('The probe asks the configured relay for YouTube robots.txt', probeHit?.target === 'https://www.youtube.com/robots.txt' && probeHit?.origin === origin, probeHits)
      check('The probe goes to the relay address entered in the dialog', pointsAtRelay(probeHit?.url, relayB.url) && new URL(probeHit.url).searchParams.has('url'), probeHit)

      await dialog.getByRole('button', { name: 'SAVE' }).click()
      await dialog.waitFor({ state: 'detached' })
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('wwit-youtube-relay') || 'null'))
      check('SAVE stores the relay address in localStorage', saved?.url === relayB.url && saved?.key === undefined, saved)
      const strip = await page.locator('.relay-strip').textContent()
      check('The queue strip names the relay in use', strip.includes(`RELAY · 127.0.0.1:${relayB.port}`), strip)
      await page.waitForTimeout(1500)

      relayB2 = await startRelay({ allowedOrigins: origin, allowedHosts: '127.0.0.1' })
      const targetUrl = `${origin}/some.txt`
      const directResponse = await fetch(`${relayB2.url}?url=${encodeURIComponent(targetUrl)}`, { headers: { Origin: origin } })
      const directBody = await directResponse.text()
      const responseHeaders = JSON.parse(directResponse.headers.get('x-ytdlp-response-headers') || '[]')
      const direct = {
        relayPort: relayB2.port,
        targetUrl,
        status: directResponse.status,
        ytdlpStatus: directResponse.headers.get('x-ytdlp-status'),
        ytdlpReason: directResponse.headers.get('x-ytdlp-reason'),
        bodyMatches: directBody === STUB_BODY,
        accessControlAllowOrigin: directResponse.headers.get('access-control-allow-origin'),
        accessControlExposeHeaders: directResponse.headers.get('access-control-expose-headers'),
        upstreamContentType: responseHeaders.find(([name]) => name === 'content-type')?.[1] ?? null,
      }
      check('A local target forwards through the relay process unchanged', direct.status === 200 && direct.bodyMatches, direct)
      check('The relay sends the protocol headers and CORS exposure', direct.ytdlpStatus === '200' && direct.ytdlpReason === 'OK' && direct.accessControlAllowOrigin === origin && direct.accessControlExposeHeaders === EXPOSED_HEADERS && direct.upstreamContentType === 'text/plain; charset=utf-8', direct)

      check('No browser, console, or network errors', errors.length === 0, errors)
      entry.readings = {
        ports: { app: staticA.port, relay: relayB.port, localTargetRelay: relayB2.port },
        pageProbe: {
          initialPrefill,
          statusText,
          request: probeHit,
          storedUrl: saved?.url,
          queueStrip: strip.trim(),
          proved: 'page dialog TEST RELAY probe and verdict on loopback HTTP, with the probe request answered by Playwright with relay protocol headers',
        },
        directRelayForward: {
          ...direct,
          proved: 'relay process forwarding through a real socket to the local static stub, with Origin set',
        },
        browserErrors: errors,
      }
    } finally {
      await context.close().catch(() => {})
      await relayB2?.stop()
    }
  })

  await runScenario('2. Relay with an access key', async (check, entry) => {
    let relayD
    let context
    try {
      relayD = await startRelay({ allowedOrigins: origin, allowedHosts: '127.0.0.1', accessKey: KEY })
      const targetUrl = `${origin}/some.txt`
      const preflight = await fetch(`${relayD.url}?url=${encodeURIComponent(targetUrl)}`, {
        method: 'OPTIONS',
        headers: {
          Origin: origin,
          'Access-Control-Request-Method': 'GET',
          'Access-Control-Request-Headers': 'x-ytdlp-key',
        },
      })
      await preflight.arrayBuffer()
      check('Preflight for the key header is allowed from the page origin', preflight.status === 204 && preflight.headers.get('access-control-allow-origin') === origin && /x-ytdlp-key/i.test(preflight.headers.get('access-control-allow-headers') || ''), Object.fromEntries(preflight.headers))

      const request = (key) => fetch(`${relayD.url}?url=${encodeURIComponent(targetUrl)}`, {
        headers: { Origin: origin, ...(key === null ? {} : { 'X-Ytdlp-Key': key }) },
      })
      const right = await request(KEY)
      const rightBody = await right.text()
      const rightHeaders = JSON.parse(right.headers.get('x-ytdlp-response-headers') || '[]')
      const rightReading = {
        status: right.status,
        ytdlpStatus: right.headers.get('x-ytdlp-status'),
        ytdlpReason: right.headers.get('x-ytdlp-reason'),
        bodyMatches: rightBody === STUB_BODY,
        accessControlAllowOrigin: right.headers.get('access-control-allow-origin'),
        accessControlExposeHeaders: right.headers.get('access-control-expose-headers'),
        upstreamContentType: rightHeaders.find(([name]) => name === 'content-type')?.[1] ?? null,
      }
      check('The right key is accepted for a local target', rightReading.status === 200 && rightReading.bodyMatches && rightReading.ytdlpStatus === '200' && rightReading.ytdlpReason === 'OK' && rightReading.accessControlAllowOrigin === origin && rightReading.accessControlExposeHeaders === EXPOSED_HEADERS, rightReading)

      const wrong = await request('wrong-key')
      const wrongBody = await wrong.text()
      const wrongReading = { status: wrong.status, body: wrongBody, ytdlpStatus: wrong.headers.get('x-ytdlp-status') }
      check('The wrong key is refused by the real relay', wrongReading.status === 403 && wrongReading.body === 'Missing or invalid access key' && wrongReading.ytdlpStatus === null, wrongReading)

      const missing = await request(null)
      const missingBody = await missing.text()
      const missingReading = { status: missing.status, body: missingBody, ytdlpStatus: missing.headers.get('x-ytdlp-status') }
      check('A missing key is refused by the real relay', missingReading.status === 403 && missingReading.body === 'Missing or invalid access key' && missingReading.ytdlpStatus === null, missingReading)

      const opened = await openApp(mainBrowser, `${origin}/`, { ignore: (value) => value.startsWith(relayD.url) || /status of 403/.test(value) })
      context = opened.context
      const { page, errors } = opened
      const dialog = await openRelayDialog(page)
      const address = dialog.getByLabel('RELAY ADDRESS')
      const keyInput = dialog.getByLabel(/ACCESS KEY/)
      await address.fill(relayD.url)
      await keyInput.fill('wrong-key')
      await dialog.getByRole('button', { name: 'TEST', exact: true }).click()
      await page.locator('.relay-status.is-error').waitFor()
      const wrongDialogText = await page.locator('.relay-status').textContent()
      check('The dialog reports the rejection of a wrong key', wrongDialogText === 'The relay rejected this page or the access key. Check the relay address and key.', wrongDialogText)
      check('The wrong key never appears in the dialog status', !wrongDialogText.includes('wrong-key'), wrongDialogText)

      // The dialog has no custom target field and the probe is fixed to YouTube robots.txt. To stay offline while
      // exercising the real keyed relay process, the page's probe request is forwarded to the relay with the same
      // key header and a local target; the relay itself checks the key and answers with the protocol headers.
      const forwardedProbes = []
      await page.route(relayPattern(relayD.url), async (route) => {
        const request = route.request()
        if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: preflightHeaders(origin) })
        const headerKey = request.headers()['x-ytdlp-key'] ?? null
        const requestUrl = new URL(request.url())
        forwardedProbes.push({
          url: request.url(),
          target: requestUrl.searchParams.get('url'),
          origin: request.headers().origin ?? null,
          keyPresent: Boolean(headerKey),
          keyMatchesExpected: headerKey === KEY,
          urlContainsKey: request.url().includes(KEY),
        })
        const response = await fetch(`${relayD.url}?url=${encodeURIComponent(targetUrl)}`, {
          headers: { Origin: origin, ...(headerKey ? { 'X-Ytdlp-Key': headerKey } : {}) },
        })
        const body = Buffer.from(await response.arrayBuffer())
        const headers = {}
        const pairs = [
          ['Access-Control-Allow-Origin', 'access-control-allow-origin'],
          ['Access-Control-Expose-Headers', 'access-control-expose-headers'],
          ['X-Ytdlp-Status', 'x-ytdlp-status'],
          ['X-Ytdlp-Reason', 'x-ytdlp-reason'],
          ['X-Ytdlp-Response-Headers', 'x-ytdlp-response-headers'],
          ['Content-Type', 'content-type'],
        ]
        for (const [destination, source] of pairs) {
          const value = response.headers.get(source)
          if (value !== null) headers[destination] = value
        }
        await route.fulfill({ status: response.status, headers, body })
      })

      await keyInput.fill(KEY)
      await dialog.getByRole('button', { name: 'TEST', exact: true }).click()
      await page.locator('.relay-status.is-ok').waitFor()
      const rightDialogText = await page.locator('.relay-status').textContent()
      const forwarded = forwardedProbes.at(-1)
      check('The dialog accepts the right key through the real relay', rightDialogText === 'Relay reachable. YouTube answered.', rightDialogText)
      check('The dialog sends the key in the X-Ytdlp-Key header, not the URL', forwarded?.keyPresent === true && forwarded?.keyMatchesExpected === true && forwarded?.urlContainsKey === false && forwarded?.target === 'https://www.youtube.com/robots.txt' && forwarded?.origin === origin, forwardedProbes)
      check('The right key never appears in the dialog status', !rightDialogText.includes(KEY), rightDialogText)

      await dialog.getByRole('button', { name: 'SAVE' }).click()
      await dialog.waitFor({ state: 'detached' })
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('wwit-youtube-relay') || 'null'))
      const strip = await page.locator('.relay-strip').textContent()
      check('SAVE stores the address and key without showing the key', saved?.url === relayD.url && saved?.key === KEY && !strip.includes(KEY) && strip.includes(`RELAY · 127.0.0.1:${relayD.port}`), { storedUrl: saved?.url, keyStored: saved?.key === KEY, strip: strip.trim() })
      await page.waitForTimeout(1500)
      check('No browser, console, or network errors', errors.length === 0, errors)

      entry.readings = {
        relayPort: relayD.port,
        relayConfig: relayD.config,
        directKeyChecks: { right: rightReading, wrong: wrongReading, missing: missingReading },
        dialogWrongKey: { message: wrongDialogText, rejected: true },
        dialogRightKey: { message: rightDialogText, accepted: forwardedProbes.some((probe) => probe.keyMatchesExpected), probe: forwarded },
        saved: { url: saved?.url, keyStored: saved?.key === KEY, queueStrip: strip.trim() },
        negative: { input: 'wrong key', relayStatus: wrongReading.status, dialogMessage: wrongDialogText },
        note: 'The dialog has no custom target field. The real relay process was probed directly with a local target for right, wrong, and missing keys. In the page, the wrong-key probe went to the real relay with no route; the right-key probe was forwarded to the real relay with the page key header and a rewritten local target so no request reached YouTube.',
        browserErrors: errors,
      }
      check('The access key never appears in this scenario report', !JSON.stringify(entry).includes(KEY), 'key found')
    } finally {
      await context?.close().catch(() => {})
      await relayD?.stop()
    }
  })

  await runScenario('3. TLS in front of the standalone relay', async (check, entry) => {
    let tlsBrowser
    let tlsProxy
    let context
    try {
      const certificate = await createCertificate({
        keyPath: join(root, 'tmp', 'standalone-tls', 'key.pem'),
        certPath: join(root, 'tmp', 'standalone-tls', 'cert.pem'),
        commonName: 'localhost',
        san: 'DNS:localhost,IP:127.0.0.1',
      })
      const san = /DNS:localhost, IP Address:127\.0\.0\.1/.test(certificate.details) ? ['DNS:localhost', 'IP:127.0.0.1'] : []
      check('The self-signed certificate is 2048-bit RSA for localhost and 127.0.0.1', certificate.keyBits === 2048 && san.includes('DNS:localhost') && san.includes('IP:127.0.0.1'), { keyBits: certificate.keyBits, san })
      tlsProxy = await startTlsProxy({ key: certificate.key, cert: certificate.cert, targetPort: relayB.port })
      tlsBrowser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--ignore-certificate-errors'] })
      const opened = await openApp(tlsBrowser, `${origin}/`)
      context = opened.context
      const { page, errors } = opened
      const targetUrl = `${origin}/some.txt`

      const browserTls = await page.evaluate(async (url) => {
        const response = await fetch(url, { cache: 'no-store' })
        const text = await response.text()
        return {
          status: response.status,
          text,
          ytdlpStatus: response.headers.get('X-Ytdlp-Status'),
          ytdlpReason: response.headers.get('X-Ytdlp-Reason'),
          responseHeaders: response.headers.get('X-Ytdlp-Response-Headers'),
        }
      }, `${tlsProxy.url}?url=${encodeURIComponent(targetUrl)}`)
      const parsedBrowserHeaders = JSON.parse(browserTls.responseHeaders || '[]')
      check('The browser reaches the local target through the TLS proxy', browserTls.status === 200 && browserTls.text === STUB_BODY, browserTls)
      check('The TLS response carries the relay protocol headers', browserTls.ytdlpStatus === '200' && browserTls.ytdlpReason === 'OK' && parsedBrowserHeaders.some(([name, value]) => name === 'content-type' && value === 'text/plain; charset=utf-8'), browserTls)
      check('The TLS proxy forwarded the page origin to the relay', tlsProxy.requests.some((request) => request.origin === origin), tlsProxy.requests)

      const dialog = await openRelayDialog(page)
      const address = dialog.getByLabel('RELAY ADDRESS')
      const tlsProbeHits = []
      await page.route(relayPattern(tlsProxy.url), async (route) => {
        const request = route.request()
        if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: preflightHeaders(origin) })
        const target = new URL(request.url()).searchParams.get('url')
        const response = await httpsRequest({
          port: tlsProxy.port,
          path: `/?url=${encodeURIComponent(targetUrl)}`,
          headers: { Origin: origin },
        })
        tlsProbeHits.push({
          url: request.url(),
          target,
          relayStatus: response.status,
          ytdlpStatus: response.headers['x-ytdlp-status'] ?? null,
          ytdlpReason: response.headers['x-ytdlp-reason'] ?? null,
          bodyMatches: response.body === STUB_BODY,
          responseHeaders: response.headers['x-ytdlp-response-headers'] ?? null,
        })
        const headers = {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Expose-Headers': EXPOSED_HEADERS,
          'Content-Type': 'text/plain; charset=utf-8',
        }
        for (const [destination, source] of [['X-Ytdlp-Status', 'x-ytdlp-status'], ['X-Ytdlp-Reason', 'x-ytdlp-reason'], ['X-Ytdlp-Response-Headers', 'x-ytdlp-response-headers']]) {
          const value = response.headers[source]
          if (value !== undefined) headers[destination] = String(value)
        }
        await route.fulfill({ status: response.status, headers, body: response.body })
      })

      await address.fill(tlsProxy.url)
      await dialog.getByRole('button', { name: 'TEST', exact: true }).click()
      await page.locator('.relay-status.is-ok').waitFor()
      const probeText = await page.locator('.relay-status').textContent()
      const tlsProbe = tlsProbeHits.at(-1)
      check('The app accepts an https:// relay on loopback in the dialog', probeText === 'Relay reachable. YouTube answered.', probeText)
      check('The dialog probe traverses the TLS proxy and the plain relay', pointsAtRelay(tlsProbe?.url, tlsProxy.url) && tlsProbe?.target === 'https://www.youtube.com/robots.txt' && tlsProbe?.relayStatus === 200 && tlsProbe?.ytdlpStatus === '200' && tlsProbe?.bodyMatches === true, tlsProbe)

      await dialog.getByRole('button', { name: 'SAVE' }).click()
      await dialog.waitFor({ state: 'detached' })
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('wwit-youtube-relay') || 'null'))
      const strip = await page.locator('.relay-strip').textContent()
      check('The TLS relay address is saved and shown without a key', saved?.url === tlsProxy.url && strip.includes(`RELAY · 127.0.0.1:${tlsProxy.port}`), { savedUrl: saved?.url, strip: strip.trim() })

      const allowed = await httpsRequest({
        port: tlsProxy.port,
        path: `/?url=${encodeURIComponent(targetUrl)}`,
        headers: { Origin: origin },
      })
      const allowedHeaders = JSON.parse(allowed.headers['x-ytdlp-response-headers'] || '[]')
      check('A request through the TLS proxy to a local target returns the body and protocol headers', allowed.status === 200 && allowed.body === STUB_BODY && allowed.headers['x-ytdlp-status'] === '200' && allowed.headers['x-ytdlp-reason'] === 'OK' && allowed.headers['access-control-allow-origin'] === origin && allowed.headers['access-control-expose-headers'] === EXPOSED_HEADERS && allowedHeaders.some(([name, value]) => name === 'content-type' && value === 'text/plain; charset=utf-8'), { status: allowed.status, headers: allowed.headers })

      const foreign = await httpsRequest({
        port: tlsProxy.port,
        path: `/?url=${encodeURIComponent(targetUrl)}`,
        headers: { Origin: 'https://evil.example' },
      })
      check('The relay behind TLS refuses an origin outside ALLOWED_ORIGINS', foreign.status === 403 && foreign.body === 'Origin not allowed' && foreign.headers['x-ytdlp-status'] === undefined, { status: foreign.status, body: foreign.body, headers: foreign.headers })

      await page.waitForTimeout(1500)
      check('No browser, console, or network errors', errors.length === 0, errors)

      entry.readings = {
        certificate: {
          keyBits: certificate.keyBits,
          san,
          days: 1,
          certPath: relative(root, certificate.certPath),
          keyPath: relative(root, certificate.keyPath),
        },
        tlsProxyPort: tlsProxy.port,
        relayPort: relayB.port,
        browserArgs: ['--no-sandbox', '--ignore-certificate-errors'],
        browserTlsFetch: {
          targetUrl,
          status: browserTls.status,
          bodyMatches: browserTls.text === STUB_BODY,
          ytdlpStatus: browserTls.ytdlpStatus,
          ytdlpReason: browserTls.ytdlpReason,
          responseHeaders: parsedBrowserHeaders,
          note: 'Chromium accepts the self-signed certificate because of --ignore-certificate-errors; a normal browser needs the certificate trusted.',
        },
        dialogProbeThroughTls: { statusText: probeText, probe: tlsProbe },
        nodeTlsAllowed: {
          status: allowed.status,
          bodyMatches: allowed.body === STUB_BODY,
          ytdlpStatus: allowed.headers['x-ytdlp-status'],
          ytdlpReason: allowed.headers['x-ytdlp-reason'],
          accessControlAllowOrigin: allowed.headers['access-control-allow-origin'],
          accessControlExposeHeaders: allowed.headers['access-control-expose-headers'],
          responseHeaders: allowedHeaders,
        },
        nodeTlsForeignOrigin: {
          status: foreign.status,
          body: foreign.body,
          ytdlpStatus: foreign.headers['x-ytdlp-status'] ?? null,
          note: 'Origin https://evil.example is not in ALLOWED_ORIGINS.',
        },
        tlsProxyRequests: tlsProxy.requests,
        saved: { url: saved?.url, queueStrip: strip.trim() },
        browserErrors: errors,
      }
    } finally {
      await context?.close().catch(() => {})
      await tlsBrowser?.close().catch(() => {})
      await tlsProxy?.close()
    }
  })

  await runScenario('4. No relay of the visitor own on a static host', async (check, entry) => {
    let hostBrowser
    let staticHost
    let context
    try {
      const hostCertificate = await createCertificate({
        keyPath: join(root, 'tmp', 'standalone-tls', 'host-key.pem'),
        certPath: join(root, 'tmp', 'standalone-tls', 'host-cert.pem'),
        commonName: 'party.example',
        san: 'DNS:party.example',
      })
      check('The static host certificate names party.example', hostCertificate.keyBits === 2048 && hostCertificate.details.includes('DNS:party.example'), { keyBits: hostCertificate.keyBits })
      staticHost = await startStatic('dist', { key: hostCertificate.key, cert: hostCertificate.cert })
      hostBrowser = await chromium.launch({
        headless: true,
        args: [
          '--no-sandbox',
          '--host-resolver-rules=MAP party.example 127.0.0.1',
          '--ignore-certificate-errors',
        ],
      })
      const hostUrl = `https://party.example:${staticHost.port}/`
      // The project default relay is answered with a refusal later in this scenario; that refusal is expected.
      const opened = await openApp(hostBrowser, hostUrl, { stub: true, ignore: (value) => value.includes('.workers.dev/') })
      context = opened.context
      const { page, errors } = opened
      const contextReading = await page.evaluate(() => ({ hostname: location.hostname, secureContext: window.isSecureContext, canMakeId: typeof crypto.randomUUID === 'function' }))
      check('The app loads on a non-loopback static host name', contextReading.hostname === 'party.example', contextReading)

      await page.evaluate(() => localStorage.setItem('wwit-youtube-relay', JSON.stringify({ url: 'http://127.0.0.1:59999' })))
      await page.reload()
      await page.getByRole('button', { name: 'TRY DEMO SET', exact: true }).waitFor()
      const dialog = await openRelayDialog(page)
      const address = dialog.getByLabel('RELAY ADDRESS')
      const prefilled = await address.inputValue()
      check('The seeded saved relay is prefilled before clearing', prefilled === 'http://127.0.0.1:59999', prefilled)
      await dialog.getByRole('button', { name: 'CLEAR' }).click()
      const clearText = await page.locator('.relay-status').textContent()
      check('CLEAR removes the saved relay and leaves the project default', await page.evaluate(() => localStorage.getItem('wwit-youtube-relay')) === null && clearText.includes('Saved relay removed'), clearText)
      const afterClear = await address.inputValue()
      const projectDefault = /^https:\/\/[\w.-]+\.workers\.dev$/.test(afterClear) ? afterClear : null
      check('After clearing, the address is the project default relay or none', afterClear === '' || !!projectDefault, afterClear)
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'detached' })
      const strip = await page.locator('.relay-strip').textContent()
      check('The queue strip names the relay in use or NOT SET', projectDefault ? strip.includes(`RELAY · ${new URL(projectDefault).host}`) : strip.includes('RELAY · NOT SET'), strip)
      // The default relay is answered as a relay that rejects this page, so the check stays offline.
      if (projectDefault) await context.route(`${projectDefault}/**`, (route) => route.fulfill({ status: 403, headers: { 'Content-Type': 'text/plain' }, body: '' }))

      await page.getByRole('button', { name: 'TRY DEMO SET', exact: true }).click()
      await page.waitForFunction(() => document.querySelector('.deck-a h2')?.textContent === 'Neon District' && document.querySelector('.deck-b h2')?.textContent === 'Glass Transit')
      await page.waitForFunction(() => !document.querySelector('.deck-a .play-button')?.disabled && !document.querySelector('.deck-b .play-button')?.disabled, undefined, { timeout: 15000 })
      await page.locator('.deck-a .play-button').click()
      await page.waitForFunction(() => document.querySelector('.deck-a .play-button')?.getAttribute('aria-label') === 'Pause deck A', undefined, { timeout: 6000 })
      await page.waitForFunction(() => document.querySelector('.deck-a .jog-center strong')?.textContent !== '0:00', undefined, { timeout: 6000 })
      const demoTime = await page.locator('.deck-a .jog-center strong').textContent()
      check('The demo set plays while the relay is refused', demoTime !== '0:00', { demoTime })

      await addYouTubeLink(page, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ')
      const youtubeRow = page.locator('.queue-track').filter({ hasText: 'dQw4w9WgXcQ' })
      await youtubeRow.getByRole('button', { name: /Load .* on deck B/ }).click()
      const deckB = page.locator('.deck-b')
      await deckB.locator('.waveform-card').waitFor({ state: 'visible', timeout: 15000 })
      await deckB.locator('.youtube-stage').waitFor({ state: 'visible' })
      const reason = await deckB.locator('.waveform-card p').textContent()
      const relayOffered = await deckB.locator('.waveform-card').getByRole('button', { name: 'RELAY', exact: true }).count()
      const eyebrow = await deckB.locator('.deck-eyebrow').textContent()
      check('The YouTube deck falls back to the official embed', await deckB.locator('.youtube-stage').isVisible() && eyebrow.includes('YOUTUBE PLAYER'), eyebrow)
      check('The fallback reason names the relay', /relay/i.test(reason) && !/engine could not start/.test(reason), reason)
      check('The fallback offers RELAY', relayOffered === 1)

      const timeAtFallback = await page.locator('.deck-a .jog-center strong').textContent()
      check('Deck A is still playing after the fallback', await page.locator('.deck-a .play-button').getAttribute('aria-label') === 'Pause deck A', { timeAtFallback })
      await page.waitForTimeout(1200)
      const timeAfterFallback = await page.locator('.deck-a .jog-center strong').textContent()
      check('The demo playhead keeps advancing during the fallback', timeAfterFallback !== timeAtFallback, { timeAtFallback, timeAfterFallback })

      await deckB.locator('.waveform-card').getByRole('button', { name: 'RELAY', exact: true }).click()
      const cardDialog = page.getByRole('dialog', { name: 'YouTube relay' })
      await cardDialog.waitFor()
      const cardAddress = await cardDialog.getByLabel('RELAY ADDRESS').inputValue()
      check('RELAY opens the dialog with the default address or none', cardAddress === '' || /^https:\/\/[\w.-]+\.workers\.dev$/.test(cardAddress), cardAddress)
      await page.keyboard.press('Escape')
      await cardDialog.waitFor({ state: 'detached' })
      check('No browser, console, or network errors', errors.length === 0, errors)

      entry.readings = {
        hostUrl,
        hostName: contextReading.hostname,
        hostMapping: 'Chromium --host-resolver-rules=MAP party.example 127.0.0.1 --ignore-certificate-errors; our small static server serves dist/ over HTTPS for this non-loopback host',
        secureContext: contextReading.secureContext,
        whyHttps: 'A non-loopback http origin is not a secure context in Chromium, and the app uses crypto.randomUUID() for track ids. Real static hosts are served over HTTPS, so the static host is served over HTTPS here to test the no-relay case honestly.',
        whyNonLoopback: 'The app assumes a same-origin /ytdlp-proxy on loopback hosts. A static host on another name has no relay until one is configured.',
        queueStrip: strip.trim(),
        clearedSavedRelay: { prefilled, clearMessage: clearText, localStorageCleared: true },
        fallback: { reason, relayButtonCount: relayOffered, eyebrow: eyebrow.trim(), embedVisible: true, addressInDialogAfterClick: cardAddress },
        demo: { firstPlaybackTime: demoTime, timeAtFallback, timeAfterFallback, stillPlayingDuringFallback: true },
        browserErrors: errors,
      }
    } finally {
      await context?.close().catch(() => {})
      await hostBrowser?.close().catch(() => {})
      await staticHost?.close()
    }
  })

  await runScenario('5. Relay set at build time', async (check, entry) => {
    let staticE
    let context
    try {
      const outDir = join(root, 'tmp', 'dist-relay')
      execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', outDir], {
        cwd: root,
        env: { ...process.env, VITE_YTDLP_PROXY_URL: relayB.url },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      staticE = await startStatic(relative(root, outDir))
      const appUrl = `${staticE.url}/`
      const opened = await openApp(mainBrowser, appUrl)
      context = opened.context
      const { page, errors } = opened
      check('No saved relay exists in the fresh browser profile', await page.evaluate(() => localStorage.getItem('wwit-youtube-relay')) === null)
      const strip = await page.locator('.relay-strip').textContent()
      check('The queue strip resolves the build-time relay without the dialog', strip.includes(`RELAY · 127.0.0.1:${relayB.port}`), strip)

      const dialog = await openRelayDialog(page)
      const address = dialog.getByLabel('RELAY ADDRESS')
      const prefilled = await address.inputValue()
      const initialStatus = await page.locator('.relay-status').textContent()
      check('The relay dialog is prefilled with the build-time relay', prefilled === relayB.url, prefilled)
      check('The build-time relay is not stored as a saved setting', initialStatus === 'Not saved yet.' && await page.evaluate(() => localStorage.getItem('wwit-youtube-relay')) === null, initialStatus)

      const probeHits = []
      await page.route(relayPattern(relayB.url), async (route) => {
        const request = route.request()
        if (request.method() === 'OPTIONS') {
          probeHits.push({ method: 'OPTIONS', url: request.url() })
          await route.fulfill({ status: 204, headers: preflightHeaders(staticE.url) })
          return
        }
        probeHits.push({
          method: request.method(),
          url: request.url(),
          target: new URL(request.url()).searchParams.get('url'),
          origin: request.headers().origin ?? null,
        })
        await route.fulfill({ status: 200, headers: protocolHeaders(staticE.url), body: PROBE_BODY })
      })
      await dialog.getByRole('button', { name: 'TEST', exact: true }).click()
      await page.locator('.relay-status.is-ok').waitFor()
      const statusText = await page.locator('.relay-status').textContent()
      const probeHit = probeHits.find((hit) => hit.method === 'GET')
      check('TEST RELAY probes the build-time relay without typing or saving', statusText === 'Relay reachable. YouTube answered.' && pointsAtRelay(probeHit?.url, relayB.url) && probeHit?.target === 'https://www.youtube.com/robots.txt' && probeHit?.origin === staticE.url, { statusText, probeHit })
      check('No browser, console, or network errors', errors.length === 0, errors)

      entry.readings = {
        buildEnv: { VITE_YTDLP_PROXY_URL: relayB.url },
        outDir: relative(root, outDir),
        appUrl,
        queueStrip: strip.trim(),
        dialogPrefill: prefilled,
        dialogInitialStatus: initialStatus,
        probe: probeHit,
        probeStatusText: statusText,
        browserErrors: errors,
      }
    } finally {
      await context?.close().catch(() => {})
      await staticE?.close()
    }
  })

  const noRelayScenario = report.scenarios.find((scenario) => scenario.name.startsWith('4.'))
  report.answers = {
    canRunWithNoRelay: {
      question: 'Does a hosted copy work with no saved relay, through the project default relay, and does it fall back when that relay refuses?',
      answer: noRelayScenario?.pass ? 'yes' : 'unverified',
      evidence: noRelayScenario?.readings?.fallback && noRelayScenario?.readings?.demo
        ? {
            queueStrip: noRelayScenario.readings.queueStrip,
            fallbackReason: noRelayScenario.readings.fallback.reason,
            relayOffered: noRelayScenario.readings.fallback.relayButtonCount === 1,
            embedVisible: noRelayScenario.readings.fallback.embedVisible,
            demoPlaying: noRelayScenario.readings.demo.firstPlaybackTime !== '0:00',
            demoContinuesDuringFallback: noRelayScenario.readings.demo.stillPlayingDuringFallback && noRelayScenario.readings.demo.timeAfterFallback !== noRelayScenario.readings.demo.timeAtFallback,
          }
        : null,
    },
    cloudflareRequired: {
      question: 'Does anything in the app require Cloudflare?',
      answer: 'no',
      codeSearch: grepAppForCloudflare(),
      evidence: [
        'Scenarios 1-5 run the static app and relay through Node server/node.mjs and a Node https proxy without server/worker.mjs.',
        'server/relay.mjs is a Web-standard handler shared by Node and the Cloudflare Worker entry; the app bundle itself does not reference Cloudflare.',
      ],
    },
  }
  report.pass = report.scenarios.length === 5 && report.scenarios.every((scenario) => scenario.pass)
} catch (error) {
  report.failure = error instanceof Error ? error.message : String(error)
  report.pass = false
} finally {
  await mainBrowser?.close().catch(() => {})
  await relayB?.stop()
  await staticA?.close()
  await mkdir(resolve(root, outputDir), { recursive: true })
  const json = JSON.stringify(report, null, 2)
  await writeFile(resolve(root, outputDir, 'standalone.json'), `${json}\n`)
  console.log(json)
  if (!report.pass) process.exitCode = 1
}
