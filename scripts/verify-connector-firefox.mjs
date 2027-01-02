// The Firefox path of the WWIT Connector, live: the system Firefox, headless, with a throwaway profile and
// Marionette, the WWIT Connector's Firefox build installed as a temporary add-on, and the production preview
// of this app. Firefox gives a page no `chrome.runtime`, so the page posts its request to its own window and
// the extension's content script carries it to the background script. This proves the page's side of that
// path against the real extension: the dialog finds the connector, and asking it reports that the browser,
// which holds no cookie in its fresh profile, has none for youtube.com.
//   node scripts/verify-connector-firefox.mjs
// It is not part of `npm test`: it needs the Firefox build of the connector at CONNECTOR_DIR (by default the
// repository next to this one) and Firefox on the PATH or at FIREFOX_BIN. Without Firefox it skips with a line.
// No dependency: Marionette speaks a plain protocol over a local socket.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startPreview, writeReport } from './lib.mjs'

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const connector = process.env.CONNECTOR_DIR || fileURLToPath(new URL('../../../wwit-connector/', import.meta.url))
const extension = path.join(connector, 'dist', 'firefox')

async function findFirefox() {
  for (const name of ['firefox', 'firefox-esr', 'firefox-developer-edition']) {
    for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
      const candidate = path.join(dir, name)
      try { await access(candidate); return candidate } catch { /* Not here. */ }
    }
  }
  return null
}

const report = { target: null, browser: null, pass: false, checks: [], skipped: null, failure: null }
const check = (label, ok, details) => { report.checks.push({ label, pass: Boolean(ok), details }); assert.ok(ok, `${label}${details === undefined ? '' : ` ${JSON.stringify(details)}`}`) }

const binary = process.env.FIREFOX_BIN || (await findFirefox())
if (!binary) {
  report.skipped = 'Firefox is not installed; set FIREFOX_BIN to name one.'
  console.log('verify-connector-firefox: skipped, Firefox is not installed (set FIREFOX_BIN to name one)')
  await writeReport('connector-firefox', report)
  process.exit(0)
}
try {
  await access(path.join(extension, 'manifest.json'))
} catch {
  report.skipped = `The Firefox build of the WWIT Connector was not found at ${extension}.`
  console.log(`verify-connector-firefox: skipped, ${report.skipped} Build it with: node scripts/build.mjs, in the connector repository.`)
  await writeReport('connector-firefox', report)
  process.exit(0)
}

// Marionette: <decimal byte length>:<json>; requests [0, id, command, params], responses [1, id, error, result].
class Marionette {
  constructor(socket) {
    this.socket = socket
    this.buffer = Buffer.alloc(0)
    this.nextId = 1
    this.waiting = new Map()
    socket.on('data', (chunk) => {
      this.buffer = Buffer.concat([this.buffer, chunk])
      for (;;) {
        const colon = this.buffer.indexOf(':')
        if (colon < 0) break
        const head = this.buffer.subarray(0, colon + 1).toString()
        if (!/^\d+:$/.test(head)) {
          // The server greets with a fixed-length JSON object; drop it.
          const end = this.buffer.indexOf('}')
          if (end < 0) break
          this.buffer = this.buffer.subarray(end + 1)
          continue
        }
        const length = Number(head.slice(0, -1))
        if (this.buffer.length < colon + 1 + length) break
        const message = JSON.parse(this.buffer.subarray(colon + 1, colon + 1 + length).toString())
        this.buffer = this.buffer.subarray(colon + 1 + length)
        const waiter = this.waiting.get(message[1])
        if (!waiter) continue
        this.waiting.delete(message[1])
        if (!message[2]) waiter.resolve(message[3])
        else waiter.reject(new Error(`Marionette error ${message[2]?.error}: ${message[2]?.message}`))
      }
    })
  }
  send(command, params = {}) {
    const id = this.nextId++
    const body = JSON.stringify([0, id, command, params])
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject })
      this.socket.write(`${Buffer.byteLength(body)}:${body}`)
    })
  }
}

let preview
let child
let marionette
let browserLog = ''
let profile
const exited = () => new Promise((resolve) => child.once('exit', resolve))

async function cleanup() {
  marionette?.socket.destroy()
  if (child && child.exitCode === null && child.signalCode === null) {
    const done = exited()
    child.kill('SIGTERM')
    const kill = setTimeout(() => { try { child.kill('SIGKILL') } catch { /* Gone. */ } }, 3000)
    await Promise.race([done, delay(5000)])
    clearTimeout(kill)
  }
  if (profile) await rm(profile, { recursive: true, force: true }).catch(() => {})
  await preview?.stop()
  console.log('Firefox stopped, profile removed')
}

try {
  preview = await startPreview()
  report.target = preview.target
  // A free port for Marionette, so two checks can run at once, and a throwaway profile.
  const marionettePort = await new Promise((resolve) => {
    const probe = createConnection(0, '127.0.0.1')
    probe.once('connect', () => resolve(probe.localPort))
    probe.once('error', () => resolve(2828))
  })
  profile = await mkdtemp(path.join(tmpdir(), 'wwit-connector-firefox-'))
  await writeFile(path.join(profile, 'user.js'), `user_pref("marionette.port", ${marionettePort});\n`)
  child = spawn(binary, ['-profile', profile, '-no-remote', '-headless', '--marionette'], { stdio: ['ignore', 'pipe', 'pipe'] })
  const capture = (chunk) => { browserLog = (browserLog + chunk).slice(-4000) }
  child.stdout.on('data', capture)
  child.stderr.on('data', capture)

  const deadline = Date.now() + 30000
  for (;;) {
    if (child.exitCode !== null) throw new Error(`Firefox exited early (${child.exitCode}): ${browserLog}`)
    const socket = await new Promise((resolve) => {
      const candidate = createConnection(marionettePort, '127.0.0.1')
      candidate.once('connect', () => resolve(candidate))
      candidate.once('error', () => resolve(null))
    })
    if (socket) { marionette = new Marionette(socket); break }
    if (Date.now() > deadline) throw new Error(`Marionette never listened: ${browserLog}`)
    await delay(250)
  }
  const session = await marionette.send('WebDriver:NewSession', { capabilities: {} })
  report.browser = { version: session?.capabilities?.browserVersion ?? null, binary }
  console.log('Firefox', report.browser.version, binary)

  await marionette.send('Addon:Install', { path: extension, temporary: true })
  console.log('add-on installed:', extension)
  await marionette.send('WebDriver:Navigate', { url: `${preview.target}/?verify=1` })

  // Marionette reads the page through Xrays, so the page writes what it found into the document title.
  const wait = async (expression, label, timeoutMs = 20000) => {
    const until = Date.now() + timeoutMs
    for (;;) {
      const { value } = await marionette.send('WebDriver:ExecuteScript', { script: `return (${expression})` })
      if (value) return value
      if (Date.now() > until) throw new Error(`Timed out waiting for ${label}`)
      await delay(200)
    }
  }
  await wait(`(() => !!document.querySelector('.queue-nav-button'))()`, 'the mixer to mount')
  await marionette.send('WebDriver:ExecuteScript', { script: "document.querySelector('.queue-nav-button').click(); document.querySelector('.relay-strip button').click()" })
  const installed = await wait(`(() => { const state = document.querySelector('.relay-extension')?.getAttribute('data-installed'); return state && state !== 'unknown' ? state : null })()`, 'the dialog to decide whether the connector is installed', 30000)
  check('The dialog found the connector through the page path', installed === 'true', installed)
  const line = await wait(`document.querySelector('.relay-extension-use')?.textContent?.trim() ?? ''`, 'the USE THE EXTENSION button')
  check('The CONNECTOR line offers USE THE EXTENSION', line === 'USE THE EXTENSION', line)
  await marionette.send('WebDriver:ExecuteScript', { script: "document.querySelector('.relay-extension-use').click()" })
  // The status line holds its idle text until the answer replaces it.
  const status = await wait(`(() => { const text = document.querySelector('.session-status')?.textContent?.trim() || ''; return text && text !== 'No sign-in loaded.' ? text : null })()`, 'the answer from the connector', 30000)
  check('Asking the connector reports that this browser holds no YouTube cookies', status.startsWith('This browser holds no cookies for youtube.com.'), status)
  check('The window path was used: this Firefox exposes the page no chrome.runtime', await wait(`typeof window.chrome?.runtime?.sendMessage`, 'the runtime check') === 'undefined')
  report.pass = true
} catch (error) {
  report.failure = error instanceof Error ? error.message : String(error)
  process.exitCode = 1
} finally {
  await cleanup()
  await writeReport('connector-firefox', report)
}
