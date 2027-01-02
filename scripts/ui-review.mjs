import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { launchBrowser, startPreview, stubYouTube, waitNoticeClear } from './lib.mjs'

// Captures the interface for review: screenshots of several states at several widths, a measurement of
// overlaps, clipped text, small targets and horizontal overflow, and every string a state shows.
//   npm run build && node scripts/ui-review.mjs
// UI_REVIEW_DIR names the output folder (default tmp/ui-review/review). The review reads the screenshots;
// the numbers in lint.json are what the fixes are checked against.
const output = process.env.UI_REVIEW_DIR || 'tmp/ui-review/review'
const widths = (process.env.WIDTHS || '1440,1280,1024,768,430,375,360').split(',').map(Number)
const heights = { 1440: 900, 1280: 800, 1024: 768, 768: 1024, 430: 932, 375: 812, 360: 740 }
const preview = await startPreview()
const browser = await launchBrowser()
const errors = []
const lint = {}

async function open({ width, height, query = 'verify=1', stub = false, touch = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch })
  if (stub) await stubYouTube(context)
  const page = await context.newPage()
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(`${preview.target}/?${query}`)
  await page.getByRole('button', { name: 'TRY DEMO SET', exact: true }).waitFor()
  return page
}

// The demo notice is captured in the demo-toast state; the other states wait for it to leave the status line.
const dismissToasts = (page) => waitNoticeClear(page)

async function demo(page) {
  await page.getByRole('button', { name: 'TRY DEMO SET', exact: true }).click()
  await page.waitForFunction(() => { const mixer = window.__wwitTest?.(); return mixer?.a.playback === 'buffer' && mixer.b.playback === 'buffer' })
}

async function queueWithLink(page, videoId) {
  await page.locator('.queue-nav-button').click()
  await page.locator('#youtube-links').fill(`https://www.youtube.com/watch?v=${videoId}`)
  await page.locator('.add-links-button').click()
  await page.locator('.queue-track', { hasText: videoId }).waitFor()
  await dismissToasts(page)
}

function measure() {
  const selector = 'button, a[href], input:not([hidden]), textarea, select, [role="slider"], [role="tab"], [role="switch"]'
  const visible = (element) => {
    const rect = element.getBoundingClientRect()
    const style = getComputedStyle(element)
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && !element.closest('[inert]')
  }
  // An open dialog or queue owns the screen: what sits under it is inert and not measured.
  const modal = document.querySelector('[aria-modal="true"]')
  const scope = modal || document
  const interactive = [...scope.querySelectorAll(selector)].filter(visible)
  const rectOf = (element) => {
    const rect = element.getBoundingClientRect()
    return { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height), right: Math.round(rect.right), bottom: Math.round(rect.bottom) }
  }
  const label = (element) => (element.getAttribute('aria-label') || element.innerText || element.getAttribute('placeholder') || element.id || element.className || element.tagName).replace(/\s+/g, ' ').trim().slice(0, 60)
  const overlap = (a, b) => Math.min(a.right, b.right) - Math.max(a.x, b.x) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y) > 2
  const overlaps = []
  for (let i = 0; i < interactive.length; i += 1) {
    for (let j = i + 1; j < interactive.length; j += 1) {
      const first = interactive[i]
      const second = interactive[j]
      if (first.contains(second) || second.contains(first)) continue
      const a = rectOf(first)
      const b = rectOf(second)
      if (overlap(a, b)) overlaps.push({ a: label(first), b: label(second), by: [Math.round(Math.min(a.right, b.right) - Math.max(a.x, b.x)), Math.round(Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y))] })
    }
  }
  const clipped = [...scope.querySelectorAll('h1, h2, h3, p, span, label, button, strong')].filter((element) => {
    if (!visible(element) || element.matches('.sr-only, .sr-only *')) return false
    const style = getComputedStyle(element)
    return style.overflow !== 'visible' && style.textOverflow !== 'ellipsis' && (element.scrollWidth > element.clientWidth + 1 || element.scrollHeight > element.clientHeight + 1)
  }).map((element) => ({ text: label(element), by: [element.scrollWidth - element.clientWidth, element.scrollHeight - element.clientHeight] }))
  const small = interactive.filter((element) => { const rect = element.getBoundingClientRect(); return rect.width < 44 || rect.height < 44 }).map((element) => ({ label: label(element), ...rectOf(element) }))
  const wide = interactive.map(rectOf).filter((rect) => rect.right > window.innerWidth + 1 || rect.x < -1).length
  // A fixed bar has page content under it at most scroll positions. A control is covered when no scroll brings
  // it clear: at the end of the scroll its bottom still lies under the bar. What merely passes under the bar
  // while scrolling is counted as underBar.
  const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
  const fixedLayers = [...document.querySelectorAll('.crossfader-control')].filter(visible).map((element) => {
    const under = (control) => !element.contains(control) && overlap(rectOf(element), rectOf(control))
    const clearable = (control) => { const rect = control.getBoundingClientRect(); return rect.bottom + window.scrollY <= maxScroll + rectOf(element).y + 1 }
    const beneath = interactive.filter(under)
    return { layer: label(element), rect: rectOf(element), position: getComputedStyle(element).position, zIndex: getComputedStyle(element).zIndex, covers: beneath.filter((control) => !clearable(control)).map(label), underBar: beneath.filter(clearable).map(label) }
  })
  return { viewport: [window.innerWidth, window.innerHeight], documentWidth: document.documentElement.scrollWidth, interactive: interactive.length, overlaps, clipped, small, beyondViewport: wide, fixedLayers, scopedTo: modal ? label(modal) : null }
}

async function capture(page, state, width) {
  const name = `${state}-${width}`
  await page.waitForTimeout(350)
  await mkdir(path.join(output, 'shots'), { recursive: true })
  await page.screenshot({ path: path.join(output, 'shots', `${name}.png`), fullPage: true })
  const reading = await page.evaluate(measure)
  const text = await page.evaluate(() => document.querySelector('.app-shell')?.innerText.replace(/\n{2,}/g, '\n') ?? '')
  lint[name] = reading
  await writeFile(path.join(output, 'strings', `${name}.txt`), text)
}

try {
  await mkdir(path.join(output, 'strings'), { recursive: true })
  for (const width of widths) {
    const height = heights[width] || 900
    const touch = width < 560

    const empty = await open({ width, height, touch })
    await capture(empty, 'empty', width)
    await empty.context().close()

    const demoPage = await open({ width, height, touch })
    await demo(demoPage)
    await capture(demoPage, 'demo-toast', width)
    await dismissToasts(demoPage)
    await demoPage.getByRole('button', { name: 'Play deck A', exact: true }).click()
    await capture(demoPage, 'demo', width)
    if (touch) {
      await demoPage.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
      await capture(demoPage, 'demo-bottom', width)
      await demoPage.evaluate(() => window.scrollTo(0, 0))
    }
    await demoPage.locator('.queue-nav-button').click()
    await capture(demoPage, 'queue', width)
    await demoPage.keyboard.press('Escape')
    await demoPage.locator('.help-button').click()
    await capture(demoPage, 'help', width)
    await demoPage.keyboard.press('Escape')
    await demoPage.context().close()

    const relayPage = await open({ width, height, touch })
    await relayPage.locator('.queue-nav-button').click()
    await relayPage.locator('.relay-strip button').click()
    await relayPage.getByRole('dialog', { name: 'YouTube relay' }).waitFor()
    await capture(relayPage, 'relay', width)
    await relayPage.context().close()

    const fallback = await open({ width, height, touch, query: 'acquire=fail:relay&verify=1', stub: true })
    await queueWithLink(fallback, 'e5PnuIRnJW8')
    await fallback.getByRole('button', { name: 'Load YouTube · e5PnuIRnJW8 on deck B', exact: true }).click()
    await fallback.waitForFunction(() => window.__wwitTest().b.playback === 'embed', undefined, { timeout: 15000 })
    await dismissToasts(fallback)
    await capture(fallback, 'fallback', width)
    await fallback.context().close()

    const loading = await open({ width, height, touch, query: 'acquire=slow&verify=1', stub: true })
    await queueWithLink(loading, 'e5PnuIRnJW8')
    await loading.getByRole('button', { name: 'Load YouTube · e5PnuIRnJW8 on deck B', exact: true }).click()
    await loading.waitForFunction(() => window.__wwitTest().b.progress?.stage === 'downloading', undefined, { timeout: 20000 })
    await dismissToasts(loading)
    await capture(loading, 'loading', width)
    await loading.context().close()
  }
  await writeFile(path.join(output, 'lint.json'), JSON.stringify({ at: new Date().toISOString(), widths, errors, lint }, null, 1))
  const count = (key) => Object.values(lint).reduce((total, reading) => total + (Array.isArray(reading[key]) ? reading[key].length : reading[key]), 0)
  const covered = Object.values(lint).flatMap((reading) => reading.fixedLayers.filter((layer) => layer.covers.length))
  console.log(JSON.stringify({ states: Object.keys(lint).length, overlaps: count('overlaps'), clipped: count('clipped'), smallTargets: count('small'), beyondViewport: count('beyondViewport'), fixedLayersCovering: covered.length, browserErrors: errors.length }, null, 1))
  console.log(JSON.stringify(covered, null, 1).slice(0, 2500))
} finally {
  await browser.close()
  await preview.stop()
}
