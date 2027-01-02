import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { launchBrowser, outputDir, waitNoticeClear, writeReport } from './lib.mjs'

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

// Runs in the page: where the notice text is drawn, whether it is the copy the width calls for, whether that
// copy is inside the crossfader bar, and which controls are drawn over it.
function noticeLayout() {
  const shown = [...document.querySelectorAll('.status-line [role="status"]')].find((element) => element.getBoundingClientRect().height > 0 && element.textContent?.trim())
  if (!shown) return { text: '', copy: null, inside: false, overlaps: [], headerHeight: document.querySelector('.topbar').getBoundingClientRect().height }
  const text = shown.textContent.trim()
  const copy = shown.closest('.status-line').classList.contains('status-line-bar') ? 'bar' : 'header'
  const rect = shown.getBoundingClientRect()
  const bar = document.querySelector('.mixer-compact .crossfader-control')
  // A control overlaps the notice when it is drawn over it: the stack at each sampled point of the notice
  // starts with the notice itself and holds nothing interactive above it. A control that has merely scrolled
  // under the fixed bar is behind the notice and does not count.
  const points = [[0.5, 0.5], [0.05, 0.5], [0.95, 0.5], [0.5, 0.1], [0.5, 0.9]].map(([x, y]) => [rect.left + rect.width * x, rect.top + rect.height * y])
  const overlaps = []
  for (const [x, y] of points) {
    const stack = document.elementsFromPoint(x, y)
    const own = stack.findIndex((element) => element === shown || shown.contains(element))
    if (own < 0) { overlaps.push(`nothing of the notice at ${x}, ${y}`); continue }
    for (const element of stack.slice(0, own)) {
      if (element.matches('button, a[href], input, select, textarea, [role="slider"]')) overlaps.push(element.getAttribute('aria-label') || element.textContent?.trim().slice(0, 30) || element.className)
    }
  }
  return {
    text,
    copy,
    inside: copy !== 'bar' || (bar !== null && bar.getBoundingClientRect().top <= rect.top && bar.getBoundingClientRect().bottom >= rect.bottom),
    overlaps: [...new Set(overlaps)],
    headerHeight: document.querySelector('.topbar').getBoundingClientRect().height,
  }
}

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
  check('A fresh page queues one YouTube track under its provisional label', seeded.length === 1 && seeded[0].title === 'The World Is Yours' && seeded[0].note === 'Title loads with the audio' && seeded[0].load === 'Load The World Is Yours on deck A', seeded)
  check('Deck A is visible', await page.getByRole('tabpanel', { name: 'Deck A', exact: true }).isVisible())
  check('Deck B is visible', await page.getByRole('tabpanel', { name: 'Deck B', exact: true }).isVisible())
  check('Mixer is visible', await page.getByRole('region', { name: 'Mixer', exact: true }).isVisible())
  check('Empty decks show zero remaining time', (await page.locator('.deck-a .deck-readout > div:nth-child(2) strong').textContent()) === '0:00' && (await page.locator('.deck-a .jog-center > span:not(.jog-deck-letter)').textContent()) === '0:00')
  check('Empty decks offer an audio action', await page.locator('.deck-a .waveform-empty').evaluate((element) => element.getBoundingClientRect().height >= 44))
  check('An empty deck has no slider under its action', await page.locator('.performance-grid .waveform-wrap [role="slider"]').count() === 0)
  const disabled = await page.locator('.deck-a .play-button, .performance-grid .mix-now-button').evaluateAll((elements) => elements.map((element) => ({ disabled: element.disabled, opacity: getComputedStyle(element).opacity, color: getComputedStyle(element).color, background: getComputedStyle(element).backgroundColor })))
  check('Disabled transport buttons keep neutral, readable styling', disabled.every((element) => element.disabled && element.opacity === '1' && element.color === 'rgba(240, 240, 240, 0.64)' && element.background === 'rgb(20, 20, 20)'), disabled)
  const emptyDeck = { title: (await page.locator('.deck-a h2').textContent()).trim(), action: (await page.locator('.deck-a .waveform-empty').textContent()).trim(), footnote: (await page.locator('.deck-a .deck-footnote').textContent()).trim(), subtitles: await page.locator('.deck-a .deck-title-block p').count(), eyebrow: (await page.locator('.deck-a .deck-eyebrow').textContent()).trim() }
  check('The empty deck names itself and offers one action', emptyDeck.title === 'Deck A is empty' && emptyDeck.action === 'ADD A TRACK' && emptyDeck.footnote === '' && emptyDeck.subtitles === 0 && emptyDeck.eyebrow === 'EMPTY', emptyDeck)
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
  // The notice of the sync sits in the header's centre slot and covers no control.
  const desktopNotice = await page.evaluate(noticeLayout)
  check('Desktop notice stays in the header, on one line of at most 64 characters', desktopNotice.text.length > 0 && desktopNotice.text.length <= 64 && desktopNotice.copy === 'header', desktopNotice)
  check('Desktop notice overlaps neither the crossfader nor MIX NOW', desktopNotice.overlaps.length === 0, desktopNotice)
  await screenshot('desktop')
  await waitNoticeClear(page)
  // The open queue covers part of the page from 720 pixels; the rest is dimmed behind it, and a press on the dim part closes the queue.
  await page.locator('.queue-nav-button').click()
  const scrim = await page.locator('.queue-scrim').evaluate((element) => {
    const style = getComputedStyle(element)
    const rect = element.getBoundingClientRect()
    const queue = document.querySelector('.queue-panel').getBoundingClientRect()
    return { display: style.display, opacity: Number(style.backgroundColor.slice(4, -1).split(',')[3]), covers: rect.width === innerWidth && rect.height === innerHeight, leftOfQueue: rect.right > queue.left, underQueue: Number(style.zIndex) < Number(getComputedStyle(document.querySelector('.queue-panel')).zIndex), focusable: element.tabIndex >= 0, ariaHidden: element.getAttribute('aria-hidden') }
  })
  check('A scrim dims the page beside the open queue on a wide screen', scrim.display === 'block' && scrim.opacity >= 0.5 && scrim.covers && scrim.underQueue, scrim)
  check('The scrim is not focusable and is hidden from assistive technology', !scrim.focusable && scrim.ariaHidden === 'true', scrim)
  await page.mouse.click(200, 600)
  await page.locator('.queue-panel').waitFor({ state: 'hidden' })
  check('A press on the scrim closes the queue and returns focus to its button', await page.evaluate(() => document.activeElement === document.querySelector('.queue-nav-button')) && await page.locator('.queue-scrim').count() === 0)
  await page.locator('.queue-nav-button').click()
  await page.locator('.queue-scrim').waitFor()
  await page.keyboard.press('Escape')
  check('Escape still closes the queue beside a scrim', await page.locator('.queue-panel').isHidden() && await page.locator('.queue-scrim').count() === 0)
  for (const width of [1440, 1024, 768, 430]) {
    await page.setViewportSize({ width, height: 1000 })
    const documentWidth = await page.evaluate(() => document.documentElement.scrollWidth)
    check(`No horizontal overflow at ${width}px`, documentWidth <= width, { documentWidth })
    if (width === 768) {
      const main = await page.locator('.app-main').boundingBox()
      const tabs = await page.locator('.mobile-deck-tabs').boundingBox()
      check('Tablet stage and tabs use a capped column', main.width <= 592 && tabs.width <= 560, { main: main.width, tabs: tabs.width })
      const barEmpty = await page.locator('.mixer-compact .crossfader-control').evaluate((element) => element.getBoundingClientRect().height)
      await page.locator('.deck-a .sync-button').click()
      await page.waitForFunction(() => [...document.querySelectorAll('.status-line [role="status"]')].some((element) => element.textContent?.trim()))
      const tabletNotice = await page.evaluate(noticeLayout)
      check('Tablet notice sits inside the crossfader bar', tabletNotice.text.length > 0 && tabletNotice.copy === 'bar' && tabletNotice.inside, tabletNotice)
      check('Tablet notice overlaps no button', tabletNotice.overlaps.length === 0, tabletNotice)
      const barWithNotice = await page.locator('.mixer-compact .crossfader-control').evaluate((element) => element.getBoundingClientRect().height)
      check('A notice does not change the height of the crossfader bar or the header', barWithNotice === barEmpty && tabletNotice.headerHeight === (await page.locator('.topbar').evaluate((element) => element.getBoundingClientRect().height)), { barEmpty, barWithNotice })
      await waitNoticeClear(page)
    }
    await screenshot(`layout-${width}`)
  }

  await page.setViewportSize({ width: 375, height: 812 })
  await page.waitForTimeout(350)
  check('Mobile has no horizontal overflow', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  check('Mobile keeps the active deck visible', await page.getByRole('tabpanel', { name: 'Deck A', exact: true }).isVisible())
  check('A phone queue covers the whole screen and has no scrim', await page.locator('.queue-scrim').count() === 0)
  check('Closed mobile queue is not rendered offscreen', await page.locator('.queue-panel').isHidden())
  await page.locator('.queue-nav-button').click()
  check('Mobile queue opens as a modal dialog', await page.getByRole('dialog', { name: 'Track queue', exact: true }).getAttribute('aria-modal') === 'true')
  check('Mobile queue receives focus', await page.evaluate(() => document.activeElement?.closest('.queue-panel') !== null))
  check('Queue clear action is at least 10 pixels and sits on its own row under the note, away from the close button', await page.locator('.queue-actions .icon-text-button').evaluate((element) => {
    const font = parseFloat(getComputedStyle(element).fontSize)
    const clear = element.getBoundingClientRect()
    const note = document.querySelector('.queue-footer span').getBoundingClientRect()
    const close = document.querySelector('.queue-close').getBoundingClientRect()
    return font >= 10 && clear.top >= document.querySelector('.queue-list').getBoundingClientRect().bottom - 1 && Math.abs(clear.top - close.top) > 40 && clear.top >= note.bottom - 1 && Math.abs(clear.top - note.top) > 8
  }))
  check('The queue note fits on one line beside nothing', await page.locator('.queue-footer span').evaluate((element) => {
    const range = document.createRange(); range.selectNodeContents(element)
    const lines = new Set([...range.getClientRects()].filter((rect) => rect.width > 0).map((rect) => Math.round(rect.top)))
    return lines.size === 1 && element.scrollWidth <= element.clientWidth + 1
  }))
  check('The queue button and the panel share one name', (await page.locator('.queue-nav-button span').textContent()) === 'QUEUE' && (await page.locator('.queue-heading h2').textContent()) === 'QUEUE')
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
  await page.waitForFunction(() => [...document.querySelectorAll('.status-line [role="status"]')].some((element) => element.textContent?.trim()))
  const mobileNotice = await page.evaluate(noticeLayout)
  check('Phone notice sits inside the crossfader bar', mobileNotice.text.length > 0 && mobileNotice.copy === 'bar' && mobileNotice.inside, mobileNotice)
  check('Phone notice overlaps no button outside the bar', mobileNotice.overlaps.length === 0, mobileNotice)
  await waitNoticeClear(page)
  check('The notice leaves on its own', await page.evaluate(() => ![...document.querySelectorAll('.status-line [role="status"]')].some((element) => element.textContent?.trim())))
  // Scroll instantly: html has scroll-behavior: smooth, and Firefox's animation outlasts the fixed wait below.
  await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }))
  await page.waitForTimeout(200)
  const scrollEnd = await page.evaluate(() => ({ controls: document.querySelector('.mobile-mixer .mixer-channels').getBoundingClientRect().bottom, crossfader: document.querySelector('.mixer-compact .crossfader-control').getBoundingClientRect().top }))
  check('The fixed crossfader does not cover channel controls at scroll end', scrollEnd.controls <= scrollEnd.crossfader + 1, scrollEnd)
  const smallTargets = await page.evaluate(() => {
    const elements = [...document.querySelector('#root').querySelectorAll('button:not([disabled]), a, input:not([type=hidden]), select, textarea, [role=slider][tabindex="0"]')]
    return [...new Set(elements)].filter((element) => {
      const rect = element.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.left < innerWidth
        && !element.closest('[inert], [data-removed="true"]') && (rect.width < 44 || rect.height < 44)
    }).map((element) => element.getAttribute('aria-label') || element.textContent?.trim().slice(0, 30))
  })
  check('Mobile targets are at least 44 pixels', smallTargets.length === 0, smallTargets)
  // Phones: the whole transport row is above the fixed bar without scrolling, at the two smallest sizes.
  for (const [width, height] of [[375, 812], [360, 740]]) {
    await page.setViewportSize({ width, height })
    await page.waitForTimeout(200)
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
    const clear = await page.evaluate(() => {
      const bar = document.querySelector('.mixer-compact .crossfader-control').getBoundingClientRect()
      const transport = document.querySelector('.deck-a .transport-row').getBoundingClientRect()
      const jog = document.querySelector('.deck-a .jog-wheel').getBoundingClientRect()
      return { transportBottom: transport.bottom, barTop: bar.top, jog: [jog.width, jog.height], ticks: document.querySelectorAll('.deck-a .jog-ring span').length, time: document.querySelector('.deck-a .jog-center strong').textContent }
    })
    check(`At ${width} by ${height} the transport row is above the bar without scrolling`, clear.transportBottom <= clear.barTop, clear)
    check(`At ${width} the jog wheel is smaller and keeps its ticks and time`, clear.jog[0] === clear.jog[1] && clear.jog[0] < 200 && clear.ticks === 12 && /^\d+:\d\d$/.test(clear.time), clear)
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }))
    await page.waitForTimeout(200)
    const end = await page.evaluate(() => {
      const bar = document.querySelector('.mixer-compact .crossfader-control').getBoundingClientRect()
      const controls = [...document.querySelectorAll('#root button, #root a, #root input, #root select, #root textarea, #root [role="slider"]')].filter((element) => { const rect = element.getBoundingClientRect(); return rect.width > 0 && rect.height > 0 && !element.closest('.crossfader-control') })
      const overlap = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1
      return { covered: controls.filter((control) => overlap(bar, control.getBoundingClientRect())).map((control) => control.getAttribute('aria-label') || control.textContent?.trim().slice(0, 30)), sideways: document.documentElement.scrollWidth > innerWidth }
    })
    check(`At ${width} no control sits under the bar at the end of the scroll`, end.covered.length === 0, end)
    check(`At ${width} the page does not scroll sideways at the end of the scroll`, !end.sideways, end)
    const labels = await page.evaluate(() => {
      const selector = '.control-label, .control-value, .deck-eyebrow, .deck-readout > div span, .bpm-editor span, .loop-row > span, .deck-tool, .text-control, .section-label, .mixer-heading > span, .vu-wrap small, .crossfader-marks span, .jog-center > span:not(.jog-deck-letter)'
      return [...document.querySelectorAll(selector)].filter((element) => element.getBoundingClientRect().width > 0).map((element) => ({ text: element.textContent?.trim().slice(0, 24), size: parseFloat(getComputedStyle(element).fontSize), cut: element.scrollWidth > element.clientWidth + 1 })).filter((label) => label.size < 11 || label.cut)
    })
    check(`At ${width} every control name and value is at least 11 pixels and not cut`, labels.length === 0, labels)
  }
  await page.setViewportSize({ width: 375, height: 812 })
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
