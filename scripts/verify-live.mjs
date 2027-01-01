import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import {
  addYouTubeLink, audioProbeReport, installAudioProbe, installSampler, launchBrowser, markAudioProbe, proveAudioProbe,
  startPreview, timingChecks, watchErrors,
} from './lib.mjs'

// Real YouTube audio through the preview's relay, with the real yt-dlp engine. This is not part of `npm test`:
// it needs the network, it sleeps as yt-dlp asks, and YouTube's answers change. YOUTUBE_URL picks the video.
const videoUrl = process.env.YOUTUBE_URL || 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
const outputDir = process.env.LIVE_RESULTS_DIR || 'tmp'
const limits = { frameGapMs: 150, longTaskMs: 200, playheadStallMs: 120, playheadSkipSeconds: 0.18, signalGapMs: 120, audioRoundTripMs: 20 }
const report = { target: null, videoUrl, limits, pass: false, browserErrors: [], stages: {}, relayHosts: {}, ytDlpLines: 0 }
const checkTiming = timingChecks(report, limits)

const preview = await startPreview()
report.target = preview.target
const browser = await launchBrowser()
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
  report.browserErrors = watchErrors(page)
  page.on('request', (request) => {
    const relayed = request.url().match(/\/ytdlp-proxy\?url=([^&]+)/)
    if (relayed) { const host = new URL(decodeURIComponent(relayed[1])).host; report.relayHosts[host] = (report.relayHosts[host] || 0) + 1 }
  })
  page.on('console', (message) => { if (message.text().startsWith('[yt-dlp')) report.ytDlpLines += 1 })
  await page.goto(`${preview.target}/?verify=1`)
  await page.getByRole('button', { name: 'TRY DEMO SET', exact: true }).click()
  await page.waitForFunction(() => { const { a, b } = window.__wwitTest(); return a.playback === 'buffer' && b.playback === 'buffer' })
  await page.getByRole('button', { name: 'Play deck A', exact: true }).click()
  await page.waitForFunction(() => window.__wwitTest().a.position > 0.5)
  await installAudioProbe(page)
  await page.evaluate(installSampler, true)
  const mark = () => page.evaluate(() => performance.timeOrigin + performance.now())
  // Before any round trip is believed, the probe has to show it can see the audio thread stall. That
  // deliberate stall has to stay out of the baseline measured afterwards.
  report.audioProbeControl = await proveAudioProbe(page)
  await page.waitForTimeout(600)
  const controlFrom = await mark()
  await page.waitForTimeout(200)
  // Chromium observes page tasks, not the DevTools call that schedules this one.
  await page.evaluate(() => new Promise((resolve) => setTimeout(() => {
    const until = performance.now() + 70
    while (performance.now() < until) { /* Deliberate stall. */ }
    resolve()
  }, 0)))
  await page.waitForTimeout(200)
  const control = await page.evaluate(() => window.stopPlaybackSampling())
  checkTiming('mainThreadControl', control.frames.filter(({ t }) => t >= controlFrom), control.longTasks)
  assert.ok(report.mainThreadControl.longTaskMs >= 60, 'The long-task observer missed a deliberate 70 ms stall')
  await page.evaluate(installSampler, true)
  const quietFrom = await mark()
  await page.waitForTimeout(2500)
  const quietTo = await markAudioProbe(page)
  const startedAt = await mark()

  await addYouTubeLink(page, videoUrl)
  const videoId = new URL(videoUrl).searchParams.get('v')
  await page.getByRole('button', { name: `Load YouTube · ${videoId} on deck B`, exact: true }).click()
  const loadStarted = await mark()
  let lastStage = ''
  const stageStart = {}
  // yt-dlp sleeps and YouTube throttles, so allow a few minutes for the download.
  const deadline = Date.now() + 240000
  while (Date.now() < deadline) {
    const { playback, progress, at } = await page.evaluate(() => { const b = window.__wwitTest().b; return { playback: b.playback, progress: b.progress, at: performance.timeOrigin + performance.now() } })
    const stage = playback === 'loading' ? progress.stage : playback
    if (stage !== lastStage) {
      if (lastStage) report.stages[lastStage] = Math.round(at - stageStart[lastStage])
      stageStart[stage] = at
      if (stage === 'decoding') report.marks = { ...report.marks, decodeFrom: await markAudioProbe(page) }
      lastStage = stage
    }
    if (playback !== 'loading') break
    await page.waitForTimeout(40)
  }
  const readyTo = await markAudioProbe(page)
  assert.equal(lastStage, 'buffer', `the video did not become a buffer (last stage ${lastStage})`)
  const decodeFrom = report.marks?.decodeFrom
  assert.ok(decodeFrom, 'The sampler missed the decoding stage')
  await page.waitForFunction(() => window.__wwitTest().b.analysis !== 'analyzing', undefined, { timeout: 90000 })
  await page.waitForTimeout(1500)
  const settledTo = await markAudioProbe(page)
  const { frames, longTasks } = await page.evaluate(() => window.stopPlaybackSampling())

  const b = await page.evaluate(() => window.__wwitTest().b)
  const ready = frames.find((frame) => frame.t >= loadStarted && frame.b.playback === 'buffer')
  assert.ok(ready && ready.b.source === 'youtube', 'the acquired track is a buffer deck')
  assert.ok(b.title && b.title !== `YouTube · ${new URL(videoUrl).searchParams.get('v')}` && b.title.length > 3, `title came from metadata: ${b.title}`)
  assert.ok(b.duration > 30 && b.duration <= 900, `duration ${b.duration}`)
  assert.ok(b.peaksMax > 0, 'waveform peaks came from decoded samples')
  assert.ok(b.analysis === 'ready' && b.bpm >= 60 && b.bpm <= 200, `analysis ${b.analysis}, ${b.bpm} BPM`)
  assert.ok(frames.filter((frame) => frame.t >= loadStarted).every((frame) => frame.b.playback !== 'buffer' || frame.b.duration === b.duration), 'the deck changed into the acquired buffer once')

  report.track = { title: b.title, seconds: Number(b.duration.toFixed(1)), bpm: b.bpm, confidence: b.confidence, peaksMax: Number(b.peaksMax.toFixed(3)) }
  report.loadMs = Math.round(readyTo - loadStarted)
  report.stages[lastStage] = Math.round(settledTo - stageStart.buffer)

  const audio = {
    quiet: await audioProbeReport(page, quietFrom, quietTo),
    fetch: await audioProbeReport(page, quietTo, decodeFrom),
    install: await audioProbeReport(page, decodeFrom, readyTo),
    analysis: await audioProbeReport(page, readyTo, settledTo),
  }
  report.audioThread = audio
  // The install is where this application touches the audio thread; a stall there is what a listener would hear.
  assert.ok(audio.install.samples > 0 && audio.install.maxMs <= limits.audioRoundTripMs, `installing the acquired track held the audio thread for ${audio.install.maxMs} ms, limit ${limits.audioRoundTripMs}`)

  const since = (from, to) => frames.filter((frame) => frame.t >= from && frame.t <= to)
  checkTiming('liveQuiet', since(quietFrom, startedAt), longTasks, 'a')
  checkTiming('liveFetch', since(loadStarted, decodeFrom), longTasks, 'a')
  checkTiming('liveInstall', since(decodeFrom, readyTo), longTasks, 'a')
  checkTiming('liveAnalysis', since(readyTo, settledTo), longTasks, 'a')

  await page.locator('.deck-b .play-button').click()
  await page.waitForFunction(() => window.__wwitTest().b.position > 1, undefined, { timeout: 10000 })
  const playing = await page.evaluate(() => window.__wwitTest().b)
  assert.ok(playing.playing && playing.level > 0.005, `the acquired track plays through the engine (level ${playing.level})`)
  report.playback = { position: Number(playing.position.toFixed(2)), level: Number(playing.level.toFixed(3)) }

  await mkdir(outputDir, { recursive: true })
  await page.screenshot({ path: `${outputDir}/live-verification.png` })
  assert.deepEqual(report.browserErrors, [])
  report.pass = true
} catch (error) {
  report.failure = error.message.split('\n')[0]
  process.exitCode = 1
} finally {
  await browser.close()
  await preview.stop()
  await mkdir(outputDir, { recursive: true })
  const json = JSON.stringify(report, null, 2)
  await writeFile(`${outputDir}/live-verification.json`, `${json}\n`)
  console.log(json)
}
