import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium, firefox } from 'playwright'

export const outputDir = process.env.UI_RESULTS_DIR || 'test-results-local'

const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))

/** Starts `vite preview` for the caller and stops it again. Returns the URL to check. */
export async function startPreview() {
  if (process.env.TARGET_URL) return { target: process.env.TARGET_URL, stop: async () => {} }
  const host = '127.0.0.1'
  const port = Number(process.env.PREVIEW_PORT || 4173)
  const target = `http://${host}:${port}`
  const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--host', host, '--port', String(port), '--strictPort'], { stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  server.stdout.on('data', (chunk) => { output += chunk })
  server.stderr.on('data', (chunk) => { output += chunk })
  const stop = () => new Promise((resolve) => {
    if (server.exitCode !== null || server.signalCode !== null) return resolve()
    const kill = setTimeout(() => { server.kill('SIGKILL'); resolve() }, 2000)
    kill.unref()
    server.once('exit', () => { clearTimeout(kill); resolve() })
    server.kill('SIGTERM')
  })
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (server.exitCode !== null) { await stop(); throw new Error(`Preview exited early.\n${output}`) }
    try {
      const response = await fetch(target)
      // Another server may already own the port and answer 200 before Vite gives up on --strictPort.
      if (response.ok && /<title>[^<]*WWIT/.test(await response.text())) return { target, stop }
    } catch {
      // The listener may not be ready yet.
    }
    await delay(250)
  }
  await stop()
  throw new Error(`Preview did not become ready at ${target}.\n${output}`)
}

export async function runScript(script, target) {
  const check = spawn(process.execPath, [script], { stdio: 'inherit', env: { ...process.env, TARGET_URL: target, UI_RESULTS_DIR: outputDir } })
  const exitCode = await new Promise((resolve, reject) => { check.once('error', reject); check.once('exit', resolve) })
  return exitCode === 0
}

const executable = (command) => execFileSync('sh', ['-c', `command -v ${command} || true`], { encoding: 'utf8' }).trim() || undefined

export function chromiumExecutable() {
  return process.env.CHROMIUM_PATH || executable('chromium') || executable('chromium-browser')
}

/**
 * Launches the browser a check runs in. `BROWSER` picks the engine: `chromium` (the default),
 * `brave`, or `firefox` (Playwright's own Gecko build). `BROWSER_PATH` overrides its executable. `HEADED=1` opens a window.
 */
export async function launchBrowser() {
  const name = (process.env.BROWSER || 'chromium').toLowerCase()
  const headless = process.env.HEADED !== '1'
  if (name === 'firefox') return firefox.launch({ headless, executablePath: process.env.BROWSER_PATH || undefined })
  const executablePath = process.env.BROWSER_PATH || (name === 'brave' ? executable('brave-browser') : chromiumExecutable())
  return chromium.launch({ headless, executablePath, args: ['--no-sandbox'] })
}

/** A mono WAV of 120 BPM clicks with a quiet 440 Hz pilot tone, which the tempo worker measures at 120. */
export function pulseFixture(name, duration) {
  const sampleRate = 48000
  const bytes = duration * sampleRate * 2
  const buffer = Buffer.alloc(44 + bytes)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + bytes, 4)
  buffer.write('WAVEfmt ', 8)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(bytes, 40)
  for (let i = 0; i < bytes / 2; i += 1) {
    const t = i / sampleRate
    const pulse = 0.8 * Math.exp(-65 * (t % 0.5)) * Math.sin(2 * Math.PI * 80 * t)
    const pilot = 0.08 * Math.sin(2 * Math.PI * 440 * t)
    buffer.writeInt16LE(Math.round(32767 * (pulse + pilot)), 44 + i * 2)
  }
  return { name: `${name}.wav`, mimeType: 'audio/wav', buffer }
}

// A stand-in for the YouTube IFrame API: no network, and a labelled box where the player would be.
export const youTubeApiStub = `
(function () {
  function Player(element, options) {
    var self = this
    var frame = document.createElement('div')
    frame.className = 'stub-youtube'
    frame.textContent = 'STUB EMBED ' + options.videoId
    element.parentNode.replaceChild(frame, element)
    frame.ready = function () { options.events.onReady({ target: self }) }
    frame.state = function (data) { options.events.onStateChange({ data: data, target: self }) }
    frame.fail = function () { options.events.onError({ data: 100, target: self }) }
    if (!window.holdYouTube) setTimeout(frame.ready, 120)
    this.playVideo = function () {
      frame.dataset.play = 'requested'
      if (!window.holdYouTube) frame.state(1)
    }
    this.pauseVideo = function () { frame.state(2) }
    this.seekTo = function () {}
    this.setVolume = function () {}
    this.setPlaybackRate = function (rate) { options.events.onPlaybackRateChange({ data: rate, target: self }) }
    this.getPlaybackRate = function () { return 1 }
    this.getAvailablePlaybackRates = function () { return [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2] }
    this.getCurrentTime = function () { return 0 }
    this.getDuration = function () { return 208 }
    this.getVideoData = function () { return { title: 'Stub embed title', author: 'Stub author', video_id: options.videoId } }
    this.destroy = function () { if (frame.parentNode) frame.parentNode.removeChild(frame) }
  }
  window.YT = { Player: Player, PlayerState: { PLAYING: 1, PAUSED: 2, ENDED: 0, BUFFERING: 3, CUED: 5 } }
  if (window.onYouTubeIframeAPIReady) window.onYouTubeIframeAPIReady()
})()
`

export const YOUTUBE_HOSTS = /(?:^|\.)(?:youtube(?:-nocookie)?\.com|googlevideo\.com|ytimg\.com|googleusercontent\.com)$/

/** Serves the stub for the iframe API and aborts any other request to YouTube, so checks never need the network. */
export async function stubYouTube(context) {
  await context.route((url) => YOUTUBE_HOSTS.test(url.hostname), (route) => (
    route.request().url().includes('/iframe_api')
      ? route.fulfill({ status: 200, contentType: 'text/javascript', body: youTubeApiStub })
      : route.abort()
  ))
}

/** Every way a page can report a fault. The caller decides which entries are expected. */
export function watchErrors(page, { ignore = () => false } = {}) {
  const errors = []
  page.on('pageerror', (error) => { if (!ignore(error.message)) errors.push(`pageerror ${error.message}`) })
  page.on('console', (message) => { if (message.type() === 'error' && !ignore(message.text())) errors.push(`console ${message.text()}`) })
  page.on('response', (response) => { if (response.status() >= 400 && !ignore(response.url())) errors.push(`${response.status()} ${response.url()}`) })
  page.on('requestfailed', (request) => { if (!ignore(request.url())) errors.push(`${request.failure()?.errorText} ${request.url()}`) })
  return errors
}

/**
 * A hosted deployment has no relay of its own, and without one the fake engine never starts. `SEED_RELAY`
 * saves that address as the page's relay before every load, so the checks can run against any deployment.
 */
export async function seedRelay(context) {
  const relay = process.env.SEED_RELAY
  if (relay) await context.addInitScript((url) => localStorage.setItem('wwit-youtube-relay', JSON.stringify({ url })), relay)
}

export async function addYouTubeLink(page, url) {
  await page.locator('.queue-nav-button').click()
  await page.locator('#youtube-links').fill(url)
  await page.locator('.add-links-button').click()
}

export async function screenshot(page, name) {
  await mkdir(outputDir, { recursive: true })
  const path = `${outputDir}/${name}.png`
  await page.screenshot({ path, fullPage: true })
  return path
}

/** Waits until the status line holds no text. A notice leaves on its own; nothing can be clicked closed. */
export async function waitNoticeClear(page, timeout = 15000) {
  await page.waitForFunction(() => ![...document.querySelectorAll('.status-line [role="status"]')].some((element) => element.textContent?.trim()), undefined, { timeout }).catch(() => {})
}

/** Whether the page's layout fits the viewport, and which elements spill if it does not. */
export function overflowReport() {
  const width = document.documentElement.scrollWidth
  const offenders = [...document.querySelectorAll('body *')]
    .filter((element) => { const rect = element.getBoundingClientRect(); return rect.width > 0 && rect.right > innerWidth + 1 && !element.closest('.queue-panel:not(.mobile-open)') })
    .slice(0, 5)
    .map((element) => `${element.tagName.toLowerCase()}.${[...element.classList].join('.')}`)
  return { width, viewport: innerWidth, offenders }
}

// Samples both decks once per animation frame and records long tasks, until window.stopPlaybackSampling().
// Runs inside the page: it must not refer to anything from this module.
export function installSampler(epoch = false) {
  const origin = epoch ? performance.timeOrigin : 0
  const frames = []
  const longTasks = []
  const record = (entries) => longTasks.push(...entries.map((entry) => ({ start: origin + entry.startTime, end: origin + entry.startTime + entry.duration, duration: entry.duration })))
  const observer = new PerformanceObserver((list) => record(list.getEntries()))
  observer.observe({ type: 'longtask' })
  let raf
  const sample = (t) => {
    frames.push({ t: origin + t, ...window.__wwitTest() })
    raf = requestAnimationFrame(sample)
  }
  raf = requestAnimationFrame(sample)
  window.stopPlaybackSampling = () => {
    cancelAnimationFrame(raf)
    record(observer.takeRecords())
    observer.disconnect()
    return { frames, longTasks }
  }
}

export function longestGap(frames, isActive) {
  let last = frames[0].t
  let max = 0
  for (let i = 1; i < frames.length; i += 1) {
    const frame = frames[i]
    max = Math.max(max, frame.t - last)
    if (isActive(frame, frames[i - 1])) last = frame.t
  }
  return Math.round(max)
}

/** Measures one segment of a sampled session against the limits and records it under `name`. */
export function timingChecks(report, limits) {
  return function checkTiming(name, frames, longTasks, deck, { loop = false } = {}) {
    assert.ok(frames.length > 10, `${name} sampled too few frames`)
    const start = frames[0].t
    const end = frames.at(-1).t
    const metrics = report[name] = {
      samples: frames.length,
      durationMs: Math.round(end - start),
      frameGapMs: longestGap(frames, () => true),
      longTaskMs: Math.round(Math.max(0, ...longTasks.filter((task) => task.end > start && task.start < end).map((task) => task.duration))),
      signalGapMs: longestGap(frames, ({ a, b }) => Math.max(a.level, b.level) > 0.01),
    }
    if (deck) {
      metrics.playheadStallMs = longestGap(frames, (frame, previous) => frame[deck].position !== previous[deck].position)
      const steps = frames.slice(1).map((frame, i) => frame[deck].position - frames[i][deck].position)
      assert.ok(frames.every((frame) => frame[deck].playing), `${name} paused deck ${deck.toUpperCase()}`)
      if (loop) {
        const loopSeconds = 4 * 60 / frames.at(-1)[deck].bpmExact
        const wraps = steps.filter((step) => step < -loopSeconds / 2)
        metrics.loopWrapsSeconds = wraps.map((step) => Number((-step).toFixed(3)))
        assert.ok(wraps.length && wraps.every((step) => Math.abs(-step - loopSeconds) <= 0.18), `${name} did not wrap at four beats`)
        // The worklet's immediate control updates and periodic readings report different latency offsets.
        metrics.playheadSkipSeconds = Number(Math.max(...steps.filter((step) => step >= -loopSeconds / 2).map(Math.abs)).toFixed(3))
      } else {
        metrics.playheadSkipSeconds = Number(Math.max(...steps).toFixed(3))
        const backward = steps.findIndex((step) => step < -0.02)
        if (backward >= 0) {
          const around = frames.slice(Math.max(0, backward - 2), backward + 4).map((frame) => ({ t: Math.round(frame.t), position: Number(frame[deck].position.toFixed(4)), playing: frame[deck].playing, rate: frame[deck].rate }))
          metrics.backwardStep = { seconds: Number(steps[backward].toFixed(4)), frames: around }
          assert.fail(`${name} moved the playhead backward by ${steps[backward].toFixed(4)} s: ${JSON.stringify(around)}`)
        }
      }
    }
    for (const [metric, limit] of Object.entries(limits)) {
      if (metric in metrics) assert.ok(metrics[metric] <= limit, `${name} ${metric} was ${metrics[metric]}, limit ${limit}`)
    }
  }
}

export async function writeReport(name, report) {
  await mkdir(outputDir, { recursive: true })
  const json = JSON.stringify(report, null, 2)
  await writeFile(`${outputDir}/${name}.json`, `${json}\n`)
  console.log(json)
}

// The meters, playheads, and frame timing the other checks sample all live on the main thread. They cannot
// see the audio rendering thread stall, and that stall is what a listener would hear. Worklets expose no
// wall clock, and their render clock advances one quantum per call however late the call is. So a processor in
// the audio scope echoes messages, which it handles between quanta, and a dedicated Worker times the round
// trip: timed from the main thread, its own busy periods would blur the measurement.
// The staller exists only as a positive control. It runs a counted loop on the audio thread; the page counts
// how many iterations take 100 ms on its own thread first, since the audio thread has no clock to calibrate with.
const AUDIO_PROBES = `
class Echo extends AudioWorkletProcessor {
  constructor() { super(); this.port.onmessage = (event) => this.port.postMessage(event.data) }
  process() { return true }
}
class Staller extends AudioWorkletProcessor {
  constructor() {
    super()
    this.sink = 0
    this.port.onmessage = (event) => { for (let i = 0; i < event.data; i += 1) this.sink += Math.tanh(i % 97) }
  }
  process() { return true }
}
registerProcessor('wwit-echo', Echo)
registerProcessor('wwit-staller', Staller)
`

// One ping in flight at a time, at most every 2 ms. Readings stay in plain arrays inside the worker and
// cross to the page as typed arrays: an earlier version sent every reading as an object on each request, and
// deserialising that on the main thread showed up as the very long tasks it was meant to rule out.
const PROBE_DRIVER = `
let port = null
let inFlight = false
let sentAt = 0
const ms = []
const at = []
setInterval(() => {
  if (!port || inFlight) return
  inFlight = true
  sentAt = performance.now()
  port.postMessage(0)
}, 2)
onmessage = (event) => {
  if (event.data.port) {
    port = event.data.port
    port.onmessage = () => {
      ms.push(performance.now() - sentAt)
      at.push(performance.timeOrigin + sentAt)
      inFlight = false
    }
  }
  if (event.data.report) {
    const times = new Float64Array(ms)
    const starts = new Float64Array(at)
    postMessage({ ms: times, at: starts }, [times.buffer, starts.buffer])
  }
}
`

/** Needs ?verify=1, because it attaches to the mixer's own AudioContext. */
export async function installAudioProbe(page) {
  await page.evaluate(async ({ probes, driver }) => {
    const context = await window.__wwitAudioContext()
    const moduleUrl = URL.createObjectURL(new Blob([probes], { type: 'text/javascript' }))
    await context.audioWorklet.addModule(moduleUrl)
    const silence = context.createGain()
    silence.gain.value = 0
    silence.connect(context.destination)
    const echo = new AudioWorkletNode(context, 'wwit-echo', { numberOfOutputs: 1, outputChannelCount: [1] })
    const staller = new AudioWorkletNode(context, 'wwit-staller', { numberOfOutputs: 1, outputChannelCount: [1] })
    echo.connect(silence)
    staller.connect(silence)
    window.__probeTrips = null
    window.__probeWorker = new Worker(URL.createObjectURL(new Blob([driver], { type: 'text/javascript' })))
    window.__probeWorker.onmessage = (event) => { window.__probeTrips = event.data }
    window.__probeWorker.postMessage({ port: echo.port }, [echo.port])
    let sink = 0
    let iterations = 0
    const until = performance.now() + 100
    while (performance.now() < until) { sink += Math.tanh(iterations % 97); iterations += 1 }
    window.__sink = sink
    window.__stallAudioThread = (scale = 1) => new Promise((resolve) => {
      staller.port.postMessage(iterations * (scale || 1))
      setTimeout(resolve, 120 * (scale || 1) + 160)
    })
    window.__epochNow = () => performance.timeOrigin + performance.now()
  }, { probes: AUDIO_PROBES, driver: PROBE_DRIVER })
}

/** Collects the driver's readings so far, then reads the clock. A reading sent before this mark but finished after it is in the next report. */
export const markAudioProbe = (page) => page.evaluate(() => new Promise((resolve) => {
  window.__probeWorker.onmessage = (event) => { window.__probeTrips = event.data; resolve(window.__epochNow()) }
  window.__probeWorker.postMessage({ report: true })
}))

/** Audio-thread round trips that were sent between two markAudioProbe() marks. */
export async function audioProbeReport(page, from, to) {
  const { ms, at: sent } = await page.evaluate(() => window.__probeTrips || { ms: [], at: [] })
  const values = []
  for (let index = 0; index < sent.length; index += 1) if (sent[index] >= from && sent[index] <= to) values.push(ms[index])
  values.sort((a, b) => a - b)
  const quantile = (at) => values.length ? Number(values[Math.min(values.length - 1, Math.floor(values.length * at))].toFixed(2)) : 0
  return { samples: values.length, medianMs: quantile(0.5), p95Ms: quantile(0.95), maxMs: quantile(1) }
}

/**
 * Proves the probe observes a stall on the audio thread before any measurement is trusted. The loop counts
 * are calibrated on the page's thread, where JIT warm-up makes them a rough guide: four times the count that
 * takes 100 ms there measured 26-320 ms on the audio thread across runs here, so 25 ms is a safe floor.
 */
export async function proveAudioProbe(page) {
  const before = await markAudioProbe(page)
  await page.evaluate(() => window.__stallAudioThread(4))
  const stalled = await audioProbeReport(page, before, await markAudioProbe(page))
  if (stalled.maxMs < 25) throw new Error(`The audio-thread probe did not observe an induced stall (max round trip ${stalled.maxMs} ms)`)
  return stalled
}
