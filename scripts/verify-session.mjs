import { readFile, mkdir } from 'node:fs/promises'
import { launchBrowser, startPreview, watchErrors } from './lib.mjs'

// A real YouTube load with a signed-in cookies file, through the real engine. Not part of `npm test`: it needs the
// network, a cookies.txt exported from a signed-in YouTube window, and a relay that admits this page's origin.
//   node scripts/verify-session.mjs                      load SESSION_FILE and load the seeded video
//   SESSION=none node scripts/verify-session.mjs          the control: the same load without a session
//   RELAY_URL=<address> names the relay to type into the dialog. RELAY_LABEL=<text> names the run in the report.
// Each run appends one entry to tmp/session-check.json. The report holds titles, stages, and verdicts, never cookies.
const cookiesPath = process.env.SESSION_FILE || 'tmp/spikes/cookies-account.txt'
const relayUrl = process.env.RELAY_URL || 'https://wwit-relay-dev.wwit-worker.workers.dev'
const reportPath = process.env.SESSION_REPORT || 'tmp/session-check.json'
const withSession = process.env.SESSION !== 'none'
const loadDeadlineMs = 150000

const preview = await startPreview()
const browser = await launchBrowser()
const run = { at: new Date().toISOString(), session: withSession ? 'loaded' : 'none', label: process.env.RELAY_LABEL || relayUrl, relay: relayUrl, videoId: 'e5PnuIRnJW8', outcome: null, stages: {}, browserErrors: [], pass: false }
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
  run.browserErrors = watchErrors(page)
  let engineLines = 0
  // What the engine said, boiled down to verdicts so that no cookie can end up in the report.
  const engine = { rotatedCookies: false, askedToSignIn: false, refusedHost: false }
  page.on('console', (message) => {
    const line = message.text()
    if (!line.startsWith('[yt-dlp')) return
    engineLines += 1
    if (/account cookies are no longer valid/i.test(line)) engine.rotatedCookies = true
    if (/sign in to confirm/i.test(line)) engine.askedToSignIn = true
    if (/not allowed/i.test(line)) engine.refusedHost = true
  })
  await page.goto(`${preview.target}/?verify=1`)
  await page.locator('.queue-nav-button').click()
  await page.locator('.relay-strip button').click()
  const dialog = page.getByRole('dialog', { name: 'YouTube relay' })
  await dialog.waitFor()
  if (withSession) await dialog.getByLabel('Load cookies.txt').setInputFiles(cookiesPath)
  await dialog.getByLabel('RELAY ADDRESS').fill(relayUrl)
  await dialog.getByRole('button', { name: 'SAVE' }).click()
  await dialog.waitFor({ state: 'detached' })
  const session = await page.evaluate(() => window.__wwitTest().session)
  run.sessionReading = session
  run.strip = (await page.locator('.relay-strip').textContent()).includes('SESSION · FILE')
  if (withSession) await page.waitForFunction(() => window.__wwitTest().session.loaded)

  // Saving the relay closed the queue drawer, so it is opened again before the load.
  await page.locator('.queue-nav-button').click()
  const started = Date.now()
  await page.getByRole('button', { name: 'Load The World Is Yours on deck B', exact: true }).click()
  let lastStage = ''
  let stageStarted = started
  // yt-dlp sleeps and YouTube throttles, so allow a few minutes for the download.
  while (Date.now() - started < loadDeadlineMs) {
    const { playback, progress } = await page.evaluate(() => { const b = window.__wwitTest().b; return { playback: b.playback, progress: b.progress } })
    const stage = playback === 'loading' ? progress.stage : playback
    if (stage !== lastStage) {
      if (lastStage) run.stages[lastStage] = Date.now() - stageStarted
      stageStarted = Date.now()
      lastStage = stage
    }
    if (playback !== 'loading') break
    await page.waitForTimeout(40)
  }
  run.stages[lastStage] = Date.now() - stageStarted
  run.loadMs = Date.now() - started
  const b = await page.evaluate(() => window.__wwitTest().b)
  let reason = null
  if (b.playback === 'embed') reason = await page.locator('.deck-b .waveform-card p').textContent()
  const titled = b.title === 'The World Is Yours' || (b.title ?? '').includes('World Is Yours')
  run.outcome = {
    playback: b.playback,
    title: b.title,
    // Whether the file held a YouTube login, as the app judged it before the load.
    sessionSignedIn: session.signedIn,
    reason,
    engineLines,
    ...engine,
    // `true` only when the deck holds samples of the video, with the title YouTube reported for it.
    buffer: b.playback === 'buffer' && b.source === 'youtube' && titled && b.duration > 30,
  }
  run.pass = b.playback !== 'loading'
} catch (error) {
  run.failure = error.message.split('\n').slice(0, 8).join(' | ')
  process.exitCode = 1
} finally {
  await browser.close()
  await preview.stop()
  await mkdir('tmp', { recursive: true })
  let runs = []
  try { runs = JSON.parse(await readFile(reportPath, 'utf8')) } catch { runs = [] }
  runs.push(run)
  const { writeFile } = await import('node:fs/promises')
  await writeFile(reportPath, `${JSON.stringify(runs, null, 2)}\n`)
  console.log(JSON.stringify(run))
}
