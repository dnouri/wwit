import assert from 'node:assert/strict'
import {
  addYouTubeLink, audioProbeReport, installAudioProbe, installSampler, launchBrowser, markAudioProbe, proveAudioProbe,
  pulseFixture, seedRelay, stubYouTube, timingChecks, watchErrors, writeReport,
} from './lib.mjs'

const target = new URL(process.env.TARGET_URL || 'http://127.0.0.1:4173')
// The slow fake takes 2.5 s to download, so acquisition overlaps playback the way a real one would.
target.searchParams.set('acquire', 'slow')
target.searchParams.set('verify', '1')
const limits = { frameGapMs: 150, longTaskMs: 200, playheadStallMs: 120, playheadSkipSeconds: 0.18, signalGapMs: 120, audioRoundTripMs: 20 }
const report = { target: target.href, limits, pass: false, browserErrors: [] }
const checkTiming = timingChecks(report, limits)
// A round trip to the audio thread above this means a deck's sound was interrupted. Quiet playback measures about 2 ms here.
const checkAudio = (name, trip) => {
  report[name] = trip
  assert.ok(trip.samples > 0 && trip.maxMs <= limits.audioRoundTripMs, `${name} audio-thread round trip was ${trip.maxMs} ms over ${trip.samples} samples, limit ${limits.audioRoundTripMs}`)
}
const LINK = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
const OUTGOING_SECONDS = 14
const TRANSITION_SECONDS = 8

const browser = await launchBrowser()
const pageErrors = []
async function newPage() {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  await stubYouTube(context)
  await seedRelay(context)
  const page = await context.newPage()
  pageErrors.push(watchErrors(page))
  await page.goto(target.href)
  return page
}
const now = (page) => page.evaluate(() => performance.now())
const stopSampling = (page) => page.evaluate(() => window.stopPlaybackSampling())
// Auto mix starts a fade exactly one transition length before the outgoing track ends, so the fade ends as the
// track does. When a deck stops, the engine reports its position without the input latency that the periodic
// reading carries, and the playhead settles back by about 85 ms. That is a track ending, not a skip, so the
// outgoing deck's continuity is measured up to just before its end.
const beforeEnd = ({ a }) => a.position <= OUTGOING_SECONDS - 0.2
const settled = (page, deck) => page.waitForFunction((id) => { const d = window.__wwitTest()[id]; return d.playback === 'buffer' && d.analysis === 'ready' }, deck, { timeout: 25000 })

try {
  const page = await newPage()
  const outgoing = pulseFixture('Outgoing test signal', OUTGOING_SECONDS)
  const incoming = pulseFixture('Incoming test signal', 20)
  await page.locator('.performance-grid .transition-options select').selectOption('4')
  const upload = page.locator('input[type="file"]')
  await page.locator('.queue-nav-button').click()
  await upload.setInputFiles(outgoing)
  await page.getByRole('button', { name: 'Load Outgoing test signal on deck A', exact: true }).click()
  await page.waitForFunction(() => window.__wwitTest?.().a.analysis === 'ready')
  await upload.setInputFiles(incoming)
  await page.getByRole('button', { name: 'Play deck A', exact: true }).click()
  await page.waitForFunction(() => window.__wwitTest().a.position > 0.4)
  await page.evaluate(installSampler)
  await page.waitForFunction(() => window.__wwitTest().a.position > 1.5)
  const preloadStart = await page.evaluate(() => performance.now())
  await page.getByRole('button', { name: 'AUTO MIX', exact: true }).click()
  await page.waitForFunction(() => window.__wwitTest().b.analysis === 'ready')
  const ready = await page.evaluate(() => window.__wwitTest())
  report.analyzedBpm = ready.b.bpm
  assert.ok(ready.a.playing && !ready.b.playing && !ready.transitioning && Math.abs(ready.b.duration - 20) < 0.01, 'Auto mix preloaded B while A played')
  assert.ok(Math.abs(ready.b.bpm - 120) <= 2, `Worker measured ${ready.b.bpm} BPM for 120 BPM test signal`)
  await page.waitForFunction(() => {
    const { a, b, crossfader, transitioning } = window.__wwitTest()
    return b.playing && !a.playing && !transitioning && crossfader === 1
  }, undefined, { timeout: 18000 })
  await page.getByRole('button', { name: 'AUTO ON', exact: true }).click()
  const deckB = page.getByRole('tabpanel', { name: 'Deck B', exact: true })
  const controlsStart = await page.evaluate(() => performance.now())
  const low = page.locator('.performance-grid .channel-b').getByRole('slider', { name: 'LOW' })
  await low.press('ArrowDown')
  assert.ok(Number(await low.getAttribute('aria-valuenow')) < 0, 'EQ control moved')
  const key = deckB.getByRole('button', { name: 'KEY', exact: true })
  assert.match(await key.getAttribute('class'), /is-active/)
  await key.click()
  assert.doesNotMatch(await key.getAttribute('class'), /is-active/)
  const tempo = deckB.getByRole('slider', { name: 'TEMPO', exact: true })
  const oldRate = await tempo.getAttribute('aria-valuenow')
  await tempo.press('ArrowUp')
  await page.waitForFunction((previous) => {
    const value = document.querySelector('.deck-b [aria-label="TEMPO"]')?.getAttribute('aria-valuenow')
    return Number(value) > Number(previous)
  }, oldRate, { timeout: 5000 })
  await deckB.getByRole('button', { name: '4', exact: true }).click()
  await page.waitForFunction(() => window.__wwitTest().b.loopBeats === 4)
  await page.waitForTimeout(2950)
  const { frames, longTasks } = await page.evaluate(() => window.stopPlaybackSampling())
  const preloaded = frames.find((frame) => frame.t >= preloadStart && frame.b.analysis === 'ready' && Math.abs(frame.b.duration - 20) < 0.01)
  assert.ok(preloaded, 'Preloaded audio appeared in the sampled session')
  const fade = frames.filter((frame) => frame.transitioning)
  assert.ok(fade.length && preloaded.t < fade[0].t, 'Transition starts only after preload')
  assert.ok(fade[0].a.playing, 'Fade starts while A plays')
  assert.ok(fade.some(({ a, b }) => a.playing && b.playing && b.level > 0.01), 'Both decks play during the fade')
  assert.ok(fade.every(({ a, b, crossfader }, i) => (a.playing || b.playing) && (i === 0 || crossfader >= fade[i - 1].crossfader)), 'Fade plays continuously and moves toward B')
  assert.ok(fade.every(({ a, crossfader }) => crossfader >= 0.99 || a.playing), 'A keeps playing until the fade is nearly complete')
  checkTiming('baseline', frames.filter((frame) => frame.t < preloadStart), longTasks, 'a')
  report.preloadReadyMs = Math.round(preloaded.t - preloadStart)
  checkTiming('preload', frames.filter((frame) => frame.t >= preloadStart && frame.t < fade[0].t), longTasks, 'a')
  checkTiming('transition', fade, longTasks)
  checkTiming('outgoingDuringFade', fade.filter((frame) => frame.a.playing && beforeEnd(frame)), longTasks, 'a')
  checkTiming('incomingDuringFade', fade.filter(({ b }) => b.position > 0.4), longTasks, 'b')
  checkTiming('controls', frames.filter((frame) => frame.t >= controlsStart), longTasks, 'b', { loop: true })

  // A: deck A keeps playing while deck B acquires a slow YouTube track.
  {
    const playing = await newPage()
    await playing.getByRole('button', { name: 'TRY DEMO SET', exact: true }).click()
    await settled(playing, 'a')
    await settled(playing, 'b')
    await playing.getByRole('button', { name: 'Play deck A', exact: true }).click()
    await playing.waitForFunction(() => window.__wwitTest().a.position > 0.6)
    await playing.evaluate(installSampler)
    await installAudioProbe(playing)
    // The stall induced to prove the probe has to stay out of the baseline measured afterwards.
    report.audioProbeControl = await proveAudioProbe(playing)
    await playing.waitForTimeout(500)
    const afterControl = await now(playing)
    await playing.waitForTimeout(1500)
    const audioFrom = await markAudioProbe(playing)
    const start = await now(playing)
    await addYouTubeLink(playing, LINK)
    await playing.getByRole('button', { name: 'Load YouTube · dQw4w9WgXcQ on deck B', exact: true }).click()
    await settled(playing, 'b')
    const readyAt = await now(playing)
    await playing.waitForTimeout(1500)
    const { frames, longTasks } = await stopSampling(playing)
    // Deck B held an analyzed demo before the load, so the acquired track is told apart by its source.
    const ready = frames.find((frame) => frame.t >= start && frame.b.source === 'youtube' && frame.b.playback === 'buffer' && frame.b.analysis === 'ready')
    assert.ok(ready, 'Acquired audio appeared in the sampled session')
    assert.ok(ready.a.playing && !ready.b.playing && ready.b.source === 'youtube' && Math.abs(ready.b.duration - 12) < 0.01, `Deck B became a loaded buffer while deck A kept playing: ${JSON.stringify({ aPlaying: ready.a.playing, bPlaying: ready.b.playing, bSource: ready.b.source, bDuration: ready.b.duration, bTitle: ready.b.title })}`)
    checkAudio('acquireAudioThread', await audioProbeReport(playing, audioFrom, await markAudioProbe(playing)))
    report.acquireReadyMs = Math.round(readyAt - start)
    report.acquiredBpm = ready.b.bpm
    checkTiming('baselineAlone', frames.filter((frame) => frame.t >= afterControl && frame.t < start), longTasks, 'a')
    checkTiming('acquireWhilePlaying', frames.filter((frame) => frame.t >= start && frame.t < ready.t), longTasks, 'a')
    checkTiming('afterAcquire', frames.filter((frame) => frame.t >= ready.t), longTasks, 'a')
  }

  // B: Auto mix preloads a slow YouTube track and refuses to transition until it is ready.
  {
    const mixing = await newPage()
    await mixing.locator('.performance-grid .transition-options select').selectOption('4')
    await mixing.locator('.queue-nav-button').click()
    await mixing.locator('input[type="file"]').setInputFiles(pulseFixture('Outgoing test signal', OUTGOING_SECONDS))
    await mixing.getByRole('button', { name: 'Load Outgoing test signal on deck A', exact: true }).click()
    await settled(mixing, 'a')
    await addYouTubeLink(mixing, LINK)
    await mixing.locator('.queue-close').click()
    await mixing.getByRole('button', { name: 'Play deck A', exact: true }).click()
    await mixing.evaluate(installSampler)
    // Enabled late enough that A reaches the transition point before the slow download finishes.
    await mixing.waitForFunction((seconds) => window.__wwitTest().a.position > seconds, OUTGOING_SECONDS - TRANSITION_SECONDS - 1.4)
    const enabled = await now(mixing)
    await mixing.getByRole('button', { name: 'AUTO MIX', exact: true }).click()
    await mixing.waitForFunction(() => {
      const { a, b, crossfader, transitioning } = window.__wwitTest()
      return b.playing && !a.playing && !transitioning && crossfader === 1
    }, undefined, { timeout: 25000 })
    const { frames, longTasks } = await stopSampling(mixing)
    const enable = frames.find((frame) => frame.t >= enabled)
    const ready = frames.find((frame) => frame.t >= enable.t && frame.b.playback === 'buffer' && frame.b.analysis === 'ready')
    const fade = frames.filter((frame) => frame.transitioning)
    assert.ok(frames.some((frame) => frame.t >= enable.t && frame.t < (ready?.t ?? Infinity) && frame.b.playback === 'loading'), 'Auto mix preloaded the idle deck through acquisition')
    assert.ok(ready && fade.length && ready.t <= fade[0].t, 'The transition waits for the acquired track to be analyzed')
    const threshold = OUTGOING_SECONDS - TRANSITION_SECONDS
    const waiting = frames.filter((frame) => frame.t >= enable.t && frame.t < ready.t && frame.a.position >= threshold)
    assert.ok(waiting.length > 0, 'Deck A played past its transition point while deck B was still loading')
    assert.ok(waiting.every((frame) => frame.a.playing && !frame.transitioning), 'No transition began before deck B was ready')
    assert.ok(frames.some((frame) => /Preloading .* on deck B · DOWNLOADING \d+%/.test(frame.autoStatus)), 'The status line shows preload progress')
    assert.ok(fade[0].a.playing && fade.some(({ a, b }) => a.playing && b.playing && b.level > 0.01), 'Fade starts while A plays and both decks sound during it')
    assert.ok(fade.every(({ a, b, crossfader }, index) => (a.playing || b.playing) && (index === 0 || crossfader >= fade[index - 1].crossfader)), 'Fade plays continuously and moves toward B')
    assert.ok(fade.every(({ a, crossfader }) => crossfader >= 0.99 || a.playing), 'A keeps playing until the fade is nearly complete')
    report.autoAcquire = {
      preloadReadyMs: Math.round(ready.t - enable.t),
      waitedPastTransitionPointMs: Math.round(ready.t - waiting[0].t),
      transitionSeconds: Number(((fade.at(-1).t - fade[0].t) / 1000).toFixed(2)),
      outgoingPositionAtTransitionStart: Number(fade[0].a.position.toFixed(2)),
    }
    checkTiming('autoAcquireWaiting', waiting, longTasks, 'a')
    checkTiming('autoAcquireTransition', fade, longTasks)
    checkTiming('autoAcquireOutgoing', fade.filter((frame) => frame.a.playing && beforeEnd(frame)), longTasks, 'a')
    checkTiming('autoAcquireIncoming', fade.filter(({ b }) => b.position > 0.4), longTasks, 'b')
  }

  // C: rapid cancel and replace while deck A plays; the last choice wins and nothing stale surfaces.
  {
    const replacing = await newPage()
    await replacing.getByRole('button', { name: 'TRY DEMO SET', exact: true }).click()
    await settled(replacing, 'a')
    await settled(replacing, 'b')
    await addYouTubeLink(replacing, `${LINK} https://youtu.be/aAaAaAaAa11`)
    await replacing.locator('input[type="file"]').setInputFiles(pulseFixture('Incoming test signal', 20))
    await replacing.locator('.queue-close').click()
    await replacing.getByRole('button', { name: 'Play deck A', exact: true }).click()
    await replacing.waitForFunction(() => window.__wwitTest().a.position > 0.6)
    await replacing.evaluate(installSampler)
    const start = await now(replacing)
    const downloading = (page) => page.waitForFunction(() => { const b = window.__wwitTest().b; return b.playback === 'loading' && b.progress?.stage === 'downloading' && b.progress.loaded > 0 }, undefined, { timeout: 12000 })
    const loadOnB = async (title) => {
      await replacing.locator('.queue-nav-button').click()
      await replacing.getByRole('button', { name: `Load ${title} on deck B`, exact: true }).click()
    }
    for (const title of ['YouTube · dQw4w9WgXcQ', 'YouTube · aAaAaAaAa11']) {
      await loadOnB(title)
      await downloading(replacing)
    }
    assert.equal(await replacing.locator('.queue-load-buttons button[aria-label^="Load YouTube"]').count(), 0, 'Both YouTube links were consumed by the replaced loads')
    await loadOnB('Incoming test signal')
    await settled(replacing, 'b')
    // Outlast both cancelled downloads, which would have finished about now.
    await replacing.waitForTimeout(3400)
    const { frames, longTasks } = await stopSampling(replacing)
    const final = frames.at(-1).b
    assert.ok(final.source === 'local' && Math.abs(final.duration - 20) < 0.01 && final.title === 'Incoming test signal', 'The last choice owns deck B')
    assert.ok(frames.every((frame) => frame.b.source !== 'youtube' || frame.b.playback !== 'buffer'), 'No cancelled YouTube audio ever became the deck')
    checkTiming('rapidReplace', frames.filter((frame) => frame.t >= start), longTasks, 'a')
  }

  {
    const page = await newPage()
    await page.locator('.performance-grid .transition-options select').selectOption('4')
    const upload = page.locator('input[type="file"]')
    await page.locator('.queue-nav-button').click()
    await upload.setInputFiles([pulseFixture('Faster', 10), pulseFixture('Next', 15)])
    await page.getByRole('button', { name: 'Load Faster on deck A' }).click()
    await settled(page, 'a')
    const tempo = page.locator('.deck-a [aria-label="TEMPO"]')
    await tempo.click({ position: { x: 22, y: 1 } })
    await page.waitForFunction(() => window.__wwitTest().a.rate > 1.24)
    await page.locator('.deck-a .play-button').click()
    await page.locator('.auto-mix-button').click()
    await page.waitForFunction(() => window.__wwitTest().transitioning)
    const start = await page.evaluate(() => window.__wwitTest().a)
    report.fasterTransition = { rate: start.rate, position: start.position, bpm: start.bpm }
    assert.ok(start.position >= 1.9 && start.position < 3, 'At +25%, a four-bar fade still covers the last eight source seconds of a 120 BPM track')
    await page.waitForFunction(() => window.__wwitTest().crossfader > 0.52)
    await addYouTubeLink(page, LINK)
    await page.getByRole('button', { name: /Load YouTube .* on deck B/ }).click()
    await page.waitForFunction(() => window.__wwitTest().b.progress?.stage === 'downloading')
    await page.waitForTimeout(450)
    const interrupted = await page.evaluate(() => window.__wwitTest())
    report.replacedDuringFade = { crossfader: interrupted.crossfader, status: interrupted.autoStatus, outgoingLevel: interrupted.a.level }
    assert.ok(interrupted.b.playback === 'loading' && !interrupted.b.playing && !interrupted.transitioning, 'Replacing the incoming track cancels the transition')
    assert.ok(interrupted.a.playing && interrupted.a.level > 0.01 && interrupted.crossfader === 0 && !/Deck B is live/.test(interrupted.autoStatus), 'The outgoing track keeps playing at full crossfade gain')
    await page.context().close()
  }

  {
    const page = await newPage()
    await page.locator('.queue-nav-button').click()
    await page.locator('input[type="file"]').setInputFiles(pulseFixture('Short', 1))
    await page.getByRole('button', { name: 'Load Short on deck A' }).click()
    await page.waitForFunction(() => window.__wwitTest().a.playback === 'buffer')
    await addYouTubeLink(page, LINK)
    await page.locator('.queue-close').click()
    await page.locator('.deck-a .play-button').click()
    await page.evaluate(installSampler)
    await page.locator('.auto-mix-button').click()
    await page.waitForFunction(() => window.__wwitTest().b.position > 0.6, undefined, { timeout: 9000 })
    const { frames } = await stopSampling(page)
    const end = frames.findIndex(({ a }) => a.ended && !a.playing)
    assert.ok(end >= 0 && frames[end].b.playback === 'loading', 'The short track ends while the next track loads')
    assert.ok(frames.slice(end).every(({ a, transitioning }) => !a.playing && !transitioning), 'An exhausted deck is never restarted or mixed back in')
    assert.ok(frames.at(-1).b.playing && frames.at(-1).b.level > 0.005, 'The newly acquired track starts after the gap')
    await page.locator('.deck-b .waveform-canvas').focus()
    for (let step = 0; step < 10; step += 1) await page.keyboard.press('ArrowRight')
    await page.waitForFunction(() => window.__wwitTest().b.ended, undefined, { timeout: 5000 })
    await page.waitForTimeout(700)
    const stopped = await page.evaluate(() => window.__wwitTest())
    report.queueExhausted = { status: stopped.autoStatus, firstEnd: frames[end].a.position, secondEnd: stopped.b.position }
    assert.ok(!stopped.a.playing && !stopped.b.playing && /queue is empty/i.test(stopped.autoStatus), 'Two finished decks stay stopped with an empty queue')
    assert.equal(await page.locator('.deck-b .deck-readout > div:nth-child(2) strong').textContent(), '0:00', 'An ended deck has no negative zero remaining')
    assert.equal(await page.locator('.deck-b .jog-center > span:not(.jog-deck-letter)').textContent(), '0:00', 'The ended jog wheel has no negative zero remaining')
    await page.locator('.auto-mix-button').click()
    await page.locator('.deck-b .play-button').click()
    await page.waitForFunction(() => { const { b } = window.__wwitTest(); return b.playing && !b.ended && b.position > 0.25 && b.position < 1 && b.level > 0.005 })
    await page.context().close()
  }

  assert.deepEqual(pageErrors.flat(), [], 'Playback finished without browser errors')
  report.pass = true
} catch (error) {
  report.failure = error.message
  process.exitCode = 1
} finally {
  await browser.close()
  report.browserErrors = pageErrors.flat()
  if (report.browserErrors.length) report.pass = false
  if (!report.pass) process.exitCode = 1
  await writeReport('playback', report)
}
