import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { launchBrowser, startPreview, stubYouTube, waitNoticeClear } from './lib.mjs'

// Captures the README screenshots in docs/screenshots from the production build:
//   npm run build && node scripts/capture-screenshots.mjs
// Only youtube-loading.png and youtube-ready.png need the network: the loading shot waits for the real
// download stage. ACQUIRE=slow uses the fake engine for that one shot instead, at the price of its
// invented track title. fallback.png uses fail:relay-missing, the failure a relay fixes, so the card offers RELAY.
const output = process.env.SCREENSHOT_DIR || 'docs/screenshots'
const seedVideoId = 'e5PnuIRnJW8'
const slowFake = process.env.ACQUIRE === 'slow'
const preview = await startPreview()
const browser = await launchBrowser()
await mkdir(output, { recursive: true })

const errors = []
async function open({ query = '', stub = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  // Headless Chromium on a loopback address gets "This video is unavailable" from YouTube, and a page with
  // no network gets a blank player, so the stub answers the iframe API with its labelled stand-in.
  if (stub) await stubYouTube(context)
  const page = await context.newPage()
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(`${preview.target}/?${query}`)
  await page.getByRole('button', { name: 'TRY DEMO SET', exact: true }).waitFor()
  return page
}
// Screenshots show the interface without a notice, so they wait for the status line to empty.
const settleToasts = (page) => waitNoticeClear(page)
async function shot(page, name, { fullPage = false } = {}) {
  await settleToasts(page)
  await page.screenshot({ path: `${output}/${name}.png`, fullPage })
  console.log(`${output}/${name}.png`)
}
async function demoSetPlaying(page) {
  await page.getByRole('button', { name: 'TRY DEMO SET', exact: true }).click()
  await page.waitForFunction(() => { const mixer = window.__wwitTest?.(); return mixer?.a.playback === 'buffer' && mixer.b.playback === 'buffer' })
  await page.getByRole('button', { name: 'Play deck A', exact: true }).click()
  await page.waitForFunction(() => window.__wwitTest().a.position > 1.5, undefined, { timeout: 10000 })
  await settleToasts(page)
}

try {
  const page = await open({ query: 'verify=1' })
  await demoSetPlaying(page)
  await shot(page, 'home-desktop')
  await page.setViewportSize({ width: 375, height: 812 })
  await page.waitForTimeout(400)
  await shot(page, 'home-mobile', { fullPage: true })
  await page.context().close()

  // The seeded track loads with the real engine; the deck shows the real title while the audio downloads.
  const loading = await open({ query: slowFake ? 'acquire=slow&verify=1' : 'verify=1', stub: slowFake })
  await demoSetPlaying(loading)
  await loading.locator('.queue-nav-button').click()
  // The fake engine has no seeded queue, so the link is added the way a person would.
  const loadLabel = slowFake ? `YouTube · ${seedVideoId}` : 'The World Is Yours'
  if (slowFake) {
    await loading.locator('#youtube-links').fill(`https://www.youtube.com/watch?v=${seedVideoId}`)
    await loading.locator('.add-links-button').click()
    await settleToasts(loading)
  }
  await loading.getByRole('button', { name: `Load ${loadLabel} on deck B`, exact: true }).click()
  await loading.waitForFunction(() => window.__wwitTest().b.progress?.stage === 'downloading', undefined, { timeout: 60000 })
  await shot(loading, 'youtube-loading')
  // The ready shot needs the real download to finish; when YouTube refuses, the earlier image stays.
  const ready = await loading.waitForFunction(() => window.__wwitTest().b.playback === 'buffer', undefined, { timeout: 180000 }).then(() => true, () => false)
  if (ready) {
    await loading.getByRole('button', { name: 'Play deck B', exact: true }).click()
    await loading.waitForFunction(() => window.__wwitTest().b.position > 1, undefined, { timeout: 15000 })
    await shot(loading, 'youtube-ready')
  } else console.log('youtube-ready: the real download did not finish, the earlier image stays')
  await loading.context().close()

  const fallback = await open({ query: 'acquire=fail:relay-missing&verify=1', stub: true })
  await demoSetPlaying(fallback)
  await fallback.locator('.queue-nav-button').click()
  await fallback.locator('#youtube-links').fill(`https://www.youtube.com/watch?v=${seedVideoId}`)
  await fallback.locator('.add-links-button').click()
  await settleToasts(fallback)
  await fallback.getByRole('button', { name: `Load YouTube · ${seedVideoId} on deck B`, exact: true }).click()
  await fallback.waitForFunction(() => window.__wwitTest().b.playback === 'embed', undefined, { timeout: 15000 })
  assert.ok(await fallback.getByRole('button', { name: 'RETRY', exact: true }).isVisible() && await fallback.getByRole('button', { name: 'RELAY', exact: true }).isVisible(), 'the fallback card offers RETRY and RELAY')
  await fallback.locator('.deck-b .waveform-card').waitFor()
  await fallback.waitForTimeout(1200)
  await shot(fallback, 'fallback')
  await fallback.locator('.queue-nav-button').click()
  await fallback.locator('.relay-strip button').click()
  await fallback.getByRole('dialog', { name: 'YouTube relay' }).waitFor()
  await fallback.waitForTimeout(400)
  await shot(fallback, 'relay-dialog')
  await fallback.context().close()

  assert.deepEqual(errors, [])
} finally {
  await browser.close()
  await preview.stop()
}
