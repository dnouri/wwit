import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { launchBrowser, outputDir, writeReport } from './lib.mjs'

const target = process.env.TARGET_URL || 'http://127.0.0.1:4173'
const report = {
  target,
  pass: false,
  checks: [],
  httpErrors: [],
  pageErrors: [],
  requestFailures: [],
  screenshots: [],
}

const browser = await launchBrowser()

const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
const requests = []
page.on('request', (request) => requests.push(request.url()))
page.on('pageerror', (error) => report.pageErrors.push(error.message))
page.on('response', (response) => {
  if (response.status() >= 400) report.httpErrors.push({ status: response.status(), url: response.url() })
})
page.on('requestfailed', (request) => {
  const url = request.url()
  if (!url.includes('gator.volces.com') && !url.includes('collect-rangers')) {
    report.requestFailures.push({ url, error: request.failure()?.errorText || 'unknown' })
  }
})

await mkdir(outputDir, { recursive: true })

async function screenshot(name) {
  const path = `${outputDir}/${name}.png`
  await page.screenshot({ path, fullPage: true })
  report.screenshots.push(path)
}

function check(name, condition, details) {
  report.checks.push({ name, pass: Boolean(condition), ...(details === undefined ? {} : { details }) })
  assert.ok(condition, details === undefined ? name : `${name}: ${JSON.stringify(details)}`)
}

try {
  const response = await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 30000 })
  check('Document returns HTTP 200', response?.status() === 200, response?.status())
  await page.waitForTimeout(1800)

  const rootHtml = await page.locator('#root').innerHTML()
  check('React mounts content into the root', rootHtml.length > 0, { rootCharacters: rootHtml.length })
  check('Normal pages do not expose playback debug data', await page.evaluate(() => !('__wwitTest' in window)))
  // The YouTube engine, its Pyodide runtime, the memory snapshot, and the test fake are lazy: a page that
  // only loads demos must not fetch any of them, and the service worker must not precache them.
  const LAZY_ENGINE_ASSET = /acquireFake|assets\/browser-|assets\/worker-|snapshot-|\/pyodide\//
  const lazyRequests = requests.filter((url) => LAZY_ENGINE_ASSET.test(url))
  check('A normal load fetches no YouTube engine assets', lazyRequests.length === 0, lazyRequests)
  const precache = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready
    const script = await (await fetch(registration.active?.scriptURL || '/sw.js', { cache: 'no-store' })).text()
    return [...script.matchAll(/url:"([^"]+)"/g)].map((match) => match[1])
  })
  report.precacheEntries = precache.length
  check('The service worker precache lists the application shell', precache.includes('index.html') && precache.some((url) => /^assets\/index-.*\.js$/.test(url)), precache)
  check('The service worker does not precache engine assets', precache.every((url) => !LAZY_ENGINE_ASSET.test(url)), precache.filter((url) => LAZY_ENGINE_ASSET.test(url)))
  check('Application shell is visible', await page.locator('.app-shell').isVisible())
  const headerBrand = await page.locator('.brand img').evaluate((image) => ({ src: image.getAttribute('src'), alt: image.alt, loaded: image.complete && image.naturalWidth > 0, height: image.getBoundingClientRect().height }))
  check('The header shows the WWIT lockup', headerBrand.alt === 'WWIT' && headerBrand.loaded && headerBrand.height >= 28, headerBrand)
  check('The page title names WWIT', (await page.title()).startsWith('WWIT'), await page.title())
  const seeded = await page.locator('.queue-track').evaluateAll((rows) => rows.map((row) => ({ title: row.querySelector('h3')?.textContent, note: row.querySelector('.queue-track-copy p')?.textContent, load: row.querySelector('.queue-load-buttons button')?.getAttribute('aria-label') })))
  check('A fresh page queues one YouTube track under its provisional label', seeded.length === 1 && seeded[0].title === 'The World Is Yours' && seeded[0].note === 'Metadata loads with the audio' && seeded[0].load === 'Load The World Is Yours on deck A', seeded)
  check('Deck A is visible', await page.getByRole('tabpanel', { name: 'Deck A', exact: true }).isVisible())
  check('Deck B is visible', await page.getByRole('tabpanel', { name: 'Deck B', exact: true }).isVisible())
  check('Mixer is visible', await page.getByRole('region', { name: 'Mixer', exact: true }).isVisible())
  check('Empty decks show zero remaining time', (await page.locator('.deck-a .deck-readout > div:nth-child(2) strong').textContent()) === '0:00' && (await page.locator('.deck-a .jog-center > span:not(.jog-deck-letter)').textContent()) === '0:00')
  check('Empty decks offer an audio action', await page.locator('.deck-a .waveform-empty').evaluate((element) => element.getBoundingClientRect().height >= 44))
  const disabled = await page.locator('.deck-a .play-button, .performance-grid .mix-now-button').evaluateAll((elements) => elements.map((element) => ({ disabled: element.disabled, opacity: getComputedStyle(element).opacity, color: getComputedStyle(element).color, background: getComputedStyle(element).backgroundColor })))
  check('Disabled transport buttons keep neutral, readable styling', disabled.every((element) => element.disabled && element.opacity === '1' && element.color === 'rgba(240, 240, 240, 0.64)' && element.background === 'rgb(20, 20, 20)'), disabled)
  await page.locator('.deck-a .waveform-empty').click()
  check('The empty-deck action opens the queue', await page.getByRole('dialog', { name: 'Track queue' }).isVisible())
  const queueActionFonts = await page.locator('.add-links-button, .relay-strip button, .queue-empty button').evaluateAll((elements) => elements.map((element) => parseFloat(getComputedStyle(element).fontSize)))
  check('Queue action labels are at least 10 pixels', queueActionFonts.every((size) => size >= 10), queueActionFonts)
  await page.keyboard.press('Escape')
  check('Escape returns focus from the queue to its trigger', await page.evaluate(() => document.activeElement === document.querySelector('.deck-a .waveform-empty')))

  const startHeight = await page.locator('.start-strip').evaluate((element) => element.getBoundingClientRect().height)
  await page.getByRole('button', { name: 'TRY DEMO SET', exact: true }).click()
  check('The start strip stays mounted while it collapses', await page.locator('.start-strip').count() === 1 && await page.locator('.start-strip').getAttribute('inert') !== null)
  const collapsing = await page.locator('.start-strip').evaluate((element) => ({ height: element.getBoundingClientRect().height, animations: element.getAnimations().length }))
  check('The start strip animates instead of disappearing at load start', collapsing.height > 0 && collapsing.height <= startHeight && collapsing.animations > 0, { startHeight, ...collapsing })
  await page.waitForFunction(() => document.querySelector('.start-strip').getBoundingClientRect().height === 0)
  await page.waitForFunction(() => document.querySelector('.deck-a h2')?.textContent === 'Neon District')
  await page.waitForFunction(() => document.querySelector('.deck-b h2')?.textContent === 'Glass Transit')
  check('Demo loads both decks', true)
  const mixerActionFonts = await page.locator('.performance-grid .segmented-control button, .performance-grid .instant-toggle').evaluateAll((elements) => elements.map((element) => parseFloat(getComputedStyle(element).fontSize)))
  check('Mixer action labels are at least 10 pixels', mixerActionFonts.every((size) => size >= 10), mixerActionFonts)

  await page.locator('.deck-a .play-button').click()
  await page.waitForTimeout(1300)
  check('Deck A plays', await page.locator('.deck-a .play-button').getAttribute('aria-label') === 'Pause deck A')
  const position = await page.locator('.deck-a .jog-center strong').textContent()
  check('Playhead advances', position !== '0:00', position)

  await page.locator('.deck-b .sync-button').click()
  await page.waitForTimeout(250)
  const syncedBpm = await page.locator('.deck-b .deck-readout > div:first-child strong').textContent()
  check('Deck B syncs to 120 BPM', syncedBpm === '120.0', syncedBpm)
  while (await page.locator('[data-close-button]:visible').count()) {
    await page.locator('[data-close-button]:visible').first().click()
    await page.waitForTimeout(300)
  }
  await screenshot('desktop')
  for (const width of [1440, 1024, 768, 430]) {
    await page.setViewportSize({ width, height: 1000 })
    const documentWidth = await page.evaluate(() => document.documentElement.scrollWidth)
    check(`No horizontal overflow at ${width}px`, documentWidth <= width, { documentWidth })
    if (width === 768) {
      const main = await page.locator('.app-main').boundingBox()
      const tabs = await page.locator('.mobile-deck-tabs').boundingBox()
      check('Tablet stage and tabs use a capped column', main.width <= 592 && tabs.width <= 560, { main: main.width, tabs: tabs.width })
      await page.locator('.deck-a .sync-button').click()
      const toast = page.locator('[data-sonner-toast]:visible').first()
      await toast.waitFor()
      await toast.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)))
      const toastBottom = await toast.evaluate((element) => element.getBoundingClientRect().bottom)
      const crossfaderTop = await page.locator('.mixer-compact .crossfader-control').evaluate((element) => element.getBoundingClientRect().top)
      check('Tablet toasts clear the fixed crossfader', toastBottom <= crossfaderTop, { toastBottom, crossfaderTop })
      while (await page.locator('[data-close-button]:visible').count()) {
        await page.locator('[data-close-button]:visible').first().click()
        await page.waitForTimeout(300)
      }
    }
    await screenshot(`layout-${width}`)
  }

  await page.setViewportSize({ width: 375, height: 812 })
  await page.waitForTimeout(350)
  check('Mobile has no horizontal overflow', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  check('Mobile keeps the active deck visible', await page.getByRole('tabpanel', { name: 'Deck A', exact: true }).isVisible())
  check('Closed mobile queue is not rendered offscreen', await page.locator('.queue-panel').isHidden())
  await page.locator('.queue-nav-button').click()
  check('Mobile queue opens as a modal dialog', await page.getByRole('dialog', { name: 'Track queue', exact: true }).getAttribute('aria-modal') === 'true')
  check('Mobile queue receives focus', await page.evaluate(() => document.activeElement?.closest('.queue-panel') !== null))
  check('Queue clear action is at least 10 pixels', await page.locator('.queue-heading .icon-text-button').evaluate((element) => parseFloat(getComputedStyle(element).fontSize) >= 10))
  for (let step = 0; step < 12; step += 1) {
    await page.keyboard.press('Tab')
    check(`Mobile queue traps Tab ${step + 1}`, await page.evaluate(() => document.activeElement?.closest('.queue-panel') !== null))
  }
  for (let step = 0; step < 4; step += 1) {
    await page.keyboard.press('Shift+Tab')
    check(`Mobile queue traps Shift+Tab ${step + 1}`, await page.evaluate(() => document.activeElement?.closest('.queue-panel') !== null))
  }
  await page.keyboard.press('Escape')
  check('Mobile queue closes', await page.locator('.queue-panel').isHidden())
  check('Mobile queue returns focus to its button', await page.evaluate(() => document.activeElement === document.querySelector('.queue-nav-button')))
  await page.locator('.deck-a .sync-button').click()
  await page.locator('[data-sonner-toast]:visible').first().waitFor()
  await page.locator('[data-sonner-toast]:visible').first().evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)))
  const toastLayout = await page.evaluate(() => {
    const toast = document.querySelector('[data-sonner-toast]').getBoundingClientRect()
    const topbar = document.querySelector('.topbar').getBoundingClientRect()
    const crossfader = document.querySelector('.mixer-compact .crossfader-control').getBoundingClientRect()
    return { toastTop: toast.top, toastBottom: toast.bottom, topbarBottom: topbar.bottom, crossfaderTop: crossfader.top }
  })
  check('Mobile toasts clear the brand and fixed crossfader', toastLayout.toastTop >= toastLayout.topbarBottom && toastLayout.toastBottom <= toastLayout.crossfaderTop, toastLayout)
  // Scroll instantly: html has scroll-behavior: smooth, and Firefox's animation outlasts the fixed wait below.
  await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }))
  await page.waitForTimeout(200)
  const scrollEnd = await page.evaluate(() => ({ controls: document.querySelector('.mobile-mixer .mixer-channels').getBoundingClientRect().bottom, crossfader: document.querySelector('.mixer-compact .crossfader-control').getBoundingClientRect().top }))
  check('The fixed crossfader does not cover channel controls at scroll end', scrollEnd.controls <= scrollEnd.crossfader + 1, scrollEnd)
  const smallTargets = await page.evaluate(() => {
    const roots = [document.querySelector('#root'), document.querySelector('[data-sonner-toaster]')].filter(Boolean)
    const elements = roots.flatMap((root) => [...root.querySelectorAll('button:not([disabled]), a, input:not([type=hidden]), select, textarea, [role=slider][tabindex="0"]')])
    return [...new Set(elements)].filter((element) => {
      const rect = element.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.left < innerWidth
        && !element.closest('[inert], [data-removed="true"]') && (rect.width < 44 || rect.height < 44)
    }).map((element) => element.getAttribute('aria-label') || element.textContent?.trim().slice(0, 30))
  })
  check('Mobile targets are at least 44 pixels', smallTargets.length === 0, smallTargets)
  while (await page.locator('[data-close-button]:visible').count()) {
    await page.locator('[data-close-button]:visible').first().click()
    await page.waitForTimeout(300)
  }
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
  await page.waitForTimeout(200)
  await screenshot('layout-375')
  await screenshot('mobile')

  check('No resource returns an HTTP error', report.httpErrors.length === 0, report.httpErrors)
  check('No uncaught browser exception occurs', report.pageErrors.length === 0, report.pageErrors)
  check('No application request fails', report.requestFailures.length === 0, report.requestFailures)

  // A static release records its files. Prove each one arrived with its full size, because a host with a
  // catch-all rewrite answers a missing file with the site's page at status 200.
  const base = `${target.replace(/\/?$/, '/')}`
  const release = await fetch(new URL('release.json', base)).then((response) => (response.ok ? response.json() : null)).catch(() => null)
  if (release?.files) {
    const wrong = []
    for (const [file, bytes] of Object.entries(release.files)) {
      // The decoded length, because a host may send the file compressed and `content-length` then counts the compression.
      const response = await fetch(new URL(file, base))
      const length = (await response.arrayBuffer()).byteLength
      if (!response.ok || length !== bytes) wrong.push(`${file}: status ${response.status}, ${length} of ${bytes} bytes`)
    }
    check('Every file of the release is served with its full size', wrong.length === 0, wrong)
  }
  report.pass = true
} catch (error) {
  report.failure = error instanceof Error ? error.message : String(error)
  await screenshot('failure')
  process.exitCode = 1
} finally {
  await browser.close()
  await writeReport('ui', report)
}
