import assert from 'node:assert/strict'
import { launchFirefox } from './bidi.mjs'
import { outputDir, startPreview, writeReport } from './lib.mjs'

const LIVE = process.env.LIVE === '1'
const YOUTUBE_URL = process.env.YOUTUBE_URL || 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
const report = {
  target: process.env.TARGET_URL || null,
  pass: false,
  browser: null,
  mount: null,
  engine: null,
  demo: null,
  layout: [],
  live: LIVE ? { skipped: false } : { skipped: true, reason: 'LIVE is not 1' },
  browserErrors: [],
  screenshots: [],
}

const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))
const round = (value, digits = 3) => Number(value.toFixed(digits))

let preview
let browser

async function waitFor(label, expression, { timeout = 15000, interval = 100 } = {}) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await browser.evaluate(expression)) return
    await delay(interval)
  }
  throw new Error(`Timed out after ${timeout} ms waiting for ${label}`)
}

function assertNoErrors(stage) {
  if (browser.errors.length) throw new Error(`${stage}: ${browser.errors.join('; ')}`)
}

async function dismissToasts() {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const count = await browser.evaluate(`(() => {
      const buttons = [...document.querySelectorAll('[data-close-button]')]
      for (const button of buttons) button.click()
      return buttons.length
    })()`)
    await delay(300)
    const remaining = await browser.evaluate(`document.querySelectorAll('[data-close-button]').length`)
    if (!count && !remaining) return
  }
}

try {
  preview = await startPreview()
  report.target = preview.target
  browser = await launchFirefox()
  report.browser = {
    version: browser.capabilities.browserVersion ?? null,
    name: browser.capabilities.browserName ?? null,
    platform: browser.capabilities.platformName ?? null,
    userAgent: browser.capabilities.userAgent ?? null,
  }

  await browser.setViewport(1440, 1000)
  await browser.navigate(`${preview.target}/?verify=1`)
  await waitFor('React to mount', `(() => !!document.querySelector('.app-shell') && typeof window.__wwitTest === 'function')()`, { timeout: 15000 })
  await delay(300)

  const mount = await browser.evaluate(`(() => {
    const root = document.querySelector('#root')
    return {
      appShell: !!document.querySelector('.app-shell'),
      deckA: !!document.querySelector('.deck-a'),
      deckB: !!document.querySelector('.deck-b'),
      rootCharacters: root ? root.innerHTML.length : 0,
      tester: typeof window.__wwitTest === 'function',
    }
  })()`)
  report.mount = mount
  assert.ok(mount.appShell && mount.rootCharacters > 0 && mount.deckA && mount.deckB && mount.tester, `React did not mount: ${JSON.stringify(mount)}`)
  assertNoErrors('After page load')

  // Read the sample rate on a separate context so the probe does not resume or block the mixer's context.
  const engine = await browser.evaluate(`(async () => {
    const out = {
      suspending: typeof WebAssembly.Suspending === 'function',
      promising: typeof WebAssembly.promising === 'function',
    }
    try {
      const context = new AudioContext()
      out.sampleRate = context.sampleRate
      out.state = context.state
      void context.close().catch(() => {})
    } catch (error) {
      out.sampleRateError = String(error)
    }
    return out
  })()`)
  report.engine = engine
  assert.ok(engine.suspending && engine.promising, `JavaScript Promise Integration is unavailable: ${JSON.stringify(engine)}`)
  assert.ok(Number.isFinite(engine.sampleRate) && engine.sampleRate > 0, `AudioContext sample rate is unavailable: ${JSON.stringify(engine)}`)
  assertNoErrors('After engine probe')

  await browser.click('.start-strip button')
  await waitFor('the demo set to load', `(() => {
    const state = window.__wwitTest?.()
    return !!state && state.a.playback === 'buffer' && state.b.playback === 'buffer'
      && document.querySelector('.deck-a h2')?.textContent === 'Neon District'
      && document.querySelector('.deck-b h2')?.textContent === 'Glass Transit'
      && document.querySelector('.start-strip')?.getBoundingClientRect().height === 0
  })()`, { timeout: 30000 })

  await browser.click('.deck-a .play-button')
  await waitFor('deck A to start', `(() => { const a = window.__wwitTest?.().a; return !!a && a.playing && a.position > 0.1 })()`, { timeout: 10000 })
  const frames = await browser.evaluate(`(async () => {
    const frames = []
    const start = performance.now()
    await new Promise((resolve) => {
      const sample = () => {
        const deck = window.__wwitTest().a
        frames.push({ at: Math.round(performance.now() - start), position: deck.position, level: deck.level, playing: deck.playing })
        if (performance.now() - start >= 1600) resolve()
        else setTimeout(sample, 100)
      }
      sample()
    })
    return frames
  })()`)
  const levels = frames.map((frame) => frame.level)
  const levelMin = Math.min(...levels)
  const levelMax = Math.max(...levels)
  const levelMean = levels.reduce((sum, level) => sum + level, 0) / levels.length
  const levelChanges = levels.slice(1).filter((level, index) => Math.abs(level - levels[index]) > 0.001).length
  const positionStart = frames[0].position
  const positionEnd = frames.at(-1).position
  const durationMs = frames.at(-1).at - frames[0].at
  report.demo = {
    titles: { a: 'Neon District', b: 'Glass Transit' },
    durationMs,
    samples: frames.length,
    allPlaying: frames.every((frame) => frame.playing),
    position: { start: round(positionStart), end: round(positionEnd), advanced: round(positionEnd - positionStart) },
    level: { min: round(levelMin), max: round(levelMax), mean: round(levelMean), changes: levelChanges },
  }
  assert.ok(report.demo.allPlaying, 'Deck A did not stay playing during sampling')
  assert.ok(report.demo.position.advanced > 0.8, `Deck A playhead advanced only ${report.demo.position.advanced} s in ${durationMs} ms`)
  assert.ok(levelMax > 0.005, `Deck A meter did not register sound: max ${round(levelMax)}`)
  assert.ok(levelChanges >= 3 && levelMax - levelMin > 0.005, `Deck A meter did not move: ${JSON.stringify(report.demo.level)}`)
  assertNoErrors('After demo playback')

  await dismissToasts()
  for (const width of [375, 768, 1440]) {
    const height = width === 375 ? 812 : 1000
    await browser.setViewport(width, height)
    await browser.evaluate(`new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 150))))`)
    await browser.evaluate('window.scrollTo(0, 0)')
    const metrics = await browser.evaluate(`({ innerWidth, innerHeight, scrollWidth: document.documentElement.scrollWidth })`)
    const screenshot = `${outputDir}/firefox-layout-${width}.png`
    await browser.screenshot(screenshot)
    report.screenshots.push(screenshot)
    const entry = {
      width,
      height,
      innerWidth: metrics.innerWidth,
      scrollWidth: metrics.scrollWidth,
      fits: metrics.scrollWidth <= metrics.innerWidth + 1,
      screenshot,
    }
    report.layout.push(entry)
    assert.ok(entry.fits, `Layout overflows at ${width}px: scrollWidth ${entry.scrollWidth} > ${entry.innerWidth} + 1`)
  }
  assertNoErrors('After layout checks')

  if (LIVE) {
    const videoId = new URL(YOUTUBE_URL).searchParams.get('v')
    assert.ok(videoId, `YOUTUBE_URL has no video id: ${YOUTUBE_URL}`)
    const loadLabel = `Load YouTube · ${videoId} on deck B`
    await browser.click('.queue-nav-button')
    await waitFor('the queue to open', `!!document.querySelector('.queue-panel.mobile-open')`, { timeout: 5000 })
    const value = await browser.evaluate(`(() => {
      const input = document.querySelector('#youtube-links')
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
      setter.call(input, ${JSON.stringify(YOUTUBE_URL)})
      input.dispatchEvent(new Event('input', { bubbles: true }))
      return input.value
    })()`)
    assert.equal(value, YOUTUBE_URL, 'The YouTube link did not reach the queue input')
    await waitFor('the link to be ready to add', `(() => { const button = document.querySelector('.add-links-button'); return !!button && !button.disabled })()`, { timeout: 5000 })
    await browser.click('.add-links-button')
    await waitFor('the queued YouTube link', `(() => [...document.querySelectorAll('button')].some((button) => button.getAttribute('aria-label') === ${JSON.stringify(loadLabel)}))()`, { timeout: 5000 })

    const loadStarted = Date.now()
    await browser.click(`button[aria-label=${JSON.stringify(loadLabel)}]`)
    const deadline = loadStarted + 90000
    const stages = {}
    const stageStarted = {}
    let lastStage = ''
    let readyMs = null
    let last = null
    let terminal = null
    while (Date.now() < deadline) {
      last = await browser.evaluate(`(() => {
        const b = window.__wwitTest().b
        return {
          playback: b.playback,
          stage: b.playback === 'loading' ? b.progress?.stage || null : null,
          analysis: b.analysis,
          title: b.title,
          duration: b.duration,
          bpm: b.bpm,
          confidence: b.confidence,
          source: b.source,
          peaksMax: b.peaksMax,
        }
      })()`)
      const stage = last.playback === 'loading' ? last.stage : last.playback
      if (stage && stage !== lastStage) {
        const now = Date.now()
        if (lastStage) stages[lastStage] = now - stageStarted[lastStage]
        stageStarted[stage] = now
        lastStage = stage
      }
      if (last.playback === 'buffer' && readyMs === null) readyMs = Date.now() - loadStarted
      if (last.playback === 'buffer' && last.analysis !== 'analyzing') { terminal = 'buffer'; break }
      if (last.playback === 'embed' || last.playback === 'failed') { terminal = last.playback; break }
      await delay(150)
    }
    await delay(200)
    const final = await browser.evaluate(`(() => {
      const b = window.__wwitTest().b
      return {
        playback: b.playback,
        title: b.title,
        duration: b.duration,
        bpm: b.bpm,
        confidence: b.confidence,
        analysis: b.analysis,
        source: b.source,
        peaksMax: b.peaksMax,
        failure: document.querySelector('.deck-b .waveform-card p')?.textContent?.trim() ?? null,
      }
    })()`)
    const screenshot = `${outputDir}/firefox-live.png`
    await browser.screenshot(screenshot)
    report.screenshots.push(screenshot)

    const live = report.live = {
      skipped: false,
      ok: false,
      url: YOUTUBE_URL,
      videoId,
      readyMs,
      elapsedMs: Date.now() - loadStarted,
      terminal,
      playback: final.playback,
      analysis: final.analysis,
      title: final.title,
      duration: final.duration === null || final.duration === undefined ? null : round(final.duration, 1),
      bpm: final.bpm ?? null,
      confidence: final.confidence ?? null,
      source: final.source,
      peaksMax: final.peaksMax === undefined ? null : round(final.peaksMax),
      stages,
      failure: final.failure,
      screenshot,
    }
    const titleOk = typeof final.title === 'string' && final.title.length > 3 && final.title !== `YouTube · ${videoId}`
    const durationOk = Number.isFinite(final.duration) && final.duration > 30 && final.duration <= 900
    const bpmOk = Number.isFinite(final.bpm) && final.bpm >= 60 && final.bpm <= 200
    const peaksOk = Number.isFinite(final.peaksMax) && final.peaksMax > 0
    if (terminal === 'buffer' && final.analysis === 'ready' && final.source === 'youtube' && titleOk && durationOk && bpmOk && peaksOk) {
      live.ok = true
    } else if (!live.failure) {
      live.failure = terminal === null
        ? `Timed out after 90000 ms waiting for deck B (last playback ${last?.playback}, stage ${last?.stage})`
        : `Deck B did not produce an analyzed buffer (playback ${final.playback}, analysis ${final.analysis}, title ${final.title}, duration ${final.duration}, bpm ${final.bpm})`
    }
    if (!live.ok) throw new Error(`Live YouTube check failed: ${live.failure}`)
    assertNoErrors('After live YouTube check')
  }

  assertNoErrors('Before finishing')
  report.pass = true
} catch (error) {
  report.failure = error instanceof Error ? error.message : String(error)
  process.exitCode = 1
} finally {
  if (browser) {
    await browser.close().catch(() => {})
    report.browserErrors = [...browser.errors]
  }
  if (preview) await preview.stop().catch(() => {})
  await writeReport('firefox', report)
}
