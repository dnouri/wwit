import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { seedRelay, stubYouTube, watchErrors, writeReport } from './lib.mjs'
import { launchBrowser } from './lib.mjs'

// A queue row dragged onto a deck, with a mouse and with a finger, on the production preview. Every page
// runs the fake engine (`?acquire=ok` or `?acquire=slow`), so no request leaves for YouTube and a load is
// known to have landed by what the test hook reads on the deck.
const target = process.env.TARGET_URL || 'http://127.0.0.1:4173'
const report = { target, pass: false, checks: [], widths: [], touch: [], race: null, resolveTarget: [], errors: [] }
const LINK = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
const ACQUIRED_TITLE = 'Acquired test track'
const WIDTHS = [1440, 1024, 768, 430, 360]
const TOUCH_WIDTHS = [375, 360]

const browser = await launchBrowser()
const errors = []

function check(label, ok, details) {
  report.checks.push({ label, pass: Boolean(ok), details })
  assert.ok(ok, `${label}${details === undefined ? '' : ` ${JSON.stringify(details)}`}`)
}

async function open(mode, { width, height = 1000, touch = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch })
  await stubYouTube(context)
  await seedRelay(context)
  const page = await context.newPage()
  errors.push(...watchErrors(page))
  const url = new URL(target)
  url.searchParams.set('acquire', mode)
  url.searchParams.set('verify', '1')
  await page.goto(url.href)
  await page.getByRole('button', { name: 'TRY DEMO SET', exact: true }).waitFor()
  return { context, page, cdp: touch ? await context.newCDPSession(page) : null }
}

// The sheet takes 240 milliseconds to slide in or back; a press meanwhile would be measured on a moving row.
const settled = (page) => page.waitForTimeout(300)
const openQueue = async (page) => {
  if (await queueOpen(page)) return
  await page.locator('.queue-nav-button').click()
  // The sheet slides in over 240 milliseconds; a press meanwhile would be measured on a moving row.
  await settled(page)
}
const addLink = async (page, count = 1) => {
  await openQueue(page)
  await page.locator('#youtube-links').fill(Array(count).fill(LINK).join('\n'))
  await page.locator('.add-links-button').click()
}
// The demo set puts two rows in the queue and a loop on each deck. Its button in the empty queue closes the
// queue as well, so the queue is opened again afterwards by the caller.
const addDemoRows = async (page) => {
  await openQueue(page)
  await page.locator('.queue-empty').getByRole('button', { name: 'TRY THE DEMO SET', exact: true }).click()
}
const deck = (page, id) => page.evaluate((deck) => window.__wwitTest()[deck], id)
const rows = (page) => page.locator('.queue-track').count()
const queueOpen = async (page) => (await page.locator('.queue-panel.mobile-open').count()) === 1
const zones = (page) => page.locator('[data-drop-zone="A"], [data-drop-zone="B"]')
const tabSelected = (page, id) => page.evaluate((id) => document.getElementById(`deck-tab-${id.toUpperCase()}`).getAttribute('aria-selected') === 'true', id)

async function handlePoint(page, index = 0) {
  const box = await page.locator('[data-drag-handle]').nth(index).boundingBox()
  return { x: box.x + Math.min(40, box.width / 2), y: box.y + box.height / 2 }
}
// A point on the first handle that is on screen; a scrolled list hides the rows it has passed.
async function visibleHandlePoint(page) {
  return page.evaluate(() => {
    for (const handle of document.querySelectorAll('[data-drag-handle]')) {
      const box = handle.getBoundingClientRect()
      const x = box.left + Math.min(40, box.width / 2)
      const y = box.top + box.height / 2
      if (y > 0 && y < innerHeight && document.elementFromPoint(x, y)?.closest('[data-drag-handle]') === handle) return { x, y }
    }
    return null
  })
}

// Presses on a row's handle with the mouse and travels 40 pixels, then waits for the drag to be under way.
async function mouseDrag(page, index = 0) {
  const point = await handlePoint(page, index)
  await page.mouse.move(point.x, point.y)
  await page.mouse.down()
  await page.mouse.move(point.x, point.y + 40, { steps: 4 })
  await zones(page).first().waitFor({ state: 'visible', timeout: 5000 })
  await page.waitForFunction(() => {
    const rect = document.querySelector('.queue-panel').getBoundingClientRect()
    return rect.bottom <= 0 || rect.top >= innerHeight || rect.left >= innerWidth || rect.right <= 0
  }, undefined, { timeout: 3000 })
}

// Where the zones, the cancel strip and the queue are while a drag is under way, read from the page.
function dragLayout() {
  const rect = (selector) => document.querySelector(selector)?.getBoundingClientRect().toJSON() ?? null
  const panel = document.querySelector('.queue-panel').getBoundingClientRect()
  const bar = [...document.querySelectorAll('.crossfader-control')].find((element) => getComputedStyle(element).position === 'fixed' && element.getBoundingClientRect().height > 0)
  const barPoint = bar ? (() => { const r = bar.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })() : null
  // The overlay takes no pointer, so `elementFromPoint` passes through it; the point is matched against the
  // zones' rectangles instead, and the overlay must stack above the bar.
  const over = barPoint ? ['A', 'B'].find((zone) => { const r = document.querySelector(`[data-drop-zone="${zone}"]`).getBoundingClientRect(); return r.left <= barPoint.x && barPoint.x <= r.right && r.top <= barPoint.y && barPoint.y <= r.bottom }) ?? null : null
  const above = bar ? Number(getComputedStyle(document.querySelector('.track-drag-overlay')).zIndex) > Number(getComputedStyle(bar).zIndex) : null
  return {
    zones: Object.fromEntries(['A', 'B', 'cancel'].map((zone) => [zone, rect(`[data-drop-zone="${zone}"]`)])),
    header: document.querySelector('.topbar').getBoundingClientRect().height,
    viewport: { width: innerWidth, height: innerHeight },
    queueOffscreen: panel.bottom <= 0 || panel.top >= innerHeight || panel.left >= innerWidth || panel.right <= 0,
    barFixed: Boolean(bar),
    barZone: over,
    overlayAboveBar: above,
    chip: document.querySelector('.drag-chip')?.textContent ?? null,
    live: document.querySelector('.drag-live')?.textContent ?? null,
    scrollWidth: document.documentElement.scrollWidth,
    pointerEvents: getComputedStyle(document.querySelector('.track-drag-overlay')).pointerEvents,
  }
}

async function mouseRound(width) {
  const height = width < 500 ? 740 : 1000
  const entry = { width, checks: [] }
  report.widths.push(entry)
  const local = (label, ok, details) => { entry.checks.push({ label, pass: Boolean(ok), details }); assert.ok(ok, `${width}px: ${label}${details === undefined ? '' : ` ${JSON.stringify(details)}`}`) }
  const { context, page } = await open('ok', { width, height })
  const before = { a: await deck(page, 'a'), b: await deck(page, 'b') }

  await addLink(page)
  await openQueue(page)
  await mouseDrag(page)
  const layout = await page.evaluate(dragLayout)
  entry.layout = layout
  const { zones: rects, viewport } = layout
  local('Both zones cover their half of the screen below the header', Math.round(rects.A.left) === 0 && Math.round(rects.A.right) === viewport.width / 2 && Math.round(rects.B.left) === viewport.width / 2 && Math.round(rects.B.right) === viewport.width && Math.round(rects.A.top) === Math.round(layout.header) && Math.round(rects.A.bottom) === viewport.height && Math.round(rects.B.bottom) === viewport.height, rects)
  local('The cancel strip is as tall as the header', rects.cancel.height === layout.header, { cancel: rects.cancel.height, header: layout.header })
  local('The queue is off the screen during the drag', layout.queueOffscreen, await page.evaluate(() => document.querySelector('.queue-panel').getBoundingClientRect().toJSON()))
  local('The overlay takes no pointer', layout.pointerEvents === 'none', layout.pointerEvents)
  local('The page does not overflow', layout.scrollWidth <= viewport.width, layout.scrollWidth)
  if (layout.barFixed) local('The fixed crossfader bar is under a zone, so a release there lands on the deck', (layout.barZone === 'A' || layout.barZone === 'B') && layout.overlayAboveBar, { zone: layout.barZone, above: layout.overlayAboveBar })
  else local('The crossfader bar is not fixed at this width', true)

  // The bottom-left corner: deck A takes the track and the row is gone.
  await page.mouse.move(20, height - 20, { steps: 3 })
  local('The left corner names deck A and its action', await page.locator('.drag-zone-a .drag-zone-action').textContent() === 'DECK A · LOAD' && await page.locator('.drag-live').textContent() === 'Deck A', await page.locator('.drag-zone-action').allTextContents())
  await page.mouse.up()
  await page.waitForFunction((title) => { const a = window.__wwitTest().a; return a.playback === 'buffer' && a.title === title && a.source === 'youtube' }, ACQUIRED_TITLE, { timeout: 15000 })
  local('A release at the bottom-left corner loads deck A', (await deck(page, 'a')).title === ACQUIRED_TITLE)
  local('The row is consumed and the queue closes', await rows(page) === 0 && !(await queueOpen(page)))

  // The bottom-right corner: deck B takes a demo row.
  await openQueue(page)
  await addDemoRows(page)
  await openQueue(page)
  await mouseDrag(page)
  await page.mouse.move(width - 20, height - 20, { steps: 3 })
  local('The right corner names deck B and what a release does there', await page.locator('.drag-zone-b .drag-zone-action').textContent() === (width < 1024 ? 'DECK B · SWITCHES DECK' : 'DECK B · LOAD') && await page.locator('.drag-live').textContent() === 'Deck B', await page.locator('.drag-zone-b .drag-zone-action').textContent())
  await page.mouse.up()
  await page.waitForFunction(() => { const b = window.__wwitTest().b; return b.playback === 'buffer' && b.title === 'Neon District' }, undefined, { timeout: 15000 })
  local('A release at the bottom-right corner loads deck B', (await deck(page, 'b')).source === 'demo')
  local('The row is consumed and one demo row remains', await rows(page) === 1 && !(await queueOpen(page)), await rows(page))
  if (width < 1024) local('The visible deck switches to B', await tabSelected(page, 'b'), await tabSelected(page, 'b'))

  // The cancel strip: nothing loads, the queue stays open.
  await openQueue(page)
  const beforeCancel = { a: await deck(page, 'a'), b: await deck(page, 'b') }
  await mouseDrag(page)
  await page.mouse.move(width / 2, 10, { steps: 3 })
  local('The strip names itself and announces Cancel', await page.locator('.drag-zone-action').count() === 0 && await page.locator('.drag-live').textContent() === 'Cancel' && await page.locator('.drag-cancel-band').textContent() === 'RELEASE TO CANCEL')
  await page.mouse.up()
  await page.locator('.track-drag-overlay').waitFor({ state: 'detached' })
  const afterCancel = { a: await deck(page, 'a'), b: await deck(page, 'b') }
  await settled(page)
  local('A release on the strip loads nothing and keeps the queue open', JSON.stringify(beforeCancel) === JSON.stringify(afterCancel) && (await queueOpen(page)) && await rows(page) === 1)

  // Escape: the drag ends, the queue stays open and the focus is on the row.
  await mouseDrag(page)
  await page.keyboard.press('Escape')
  await page.locator('.track-drag-overlay').waitFor({ state: 'detached' })
  local('Escape ends the drag and leaves the queue open', queueOpen(page) && await rows(page) === 1 && JSON.stringify(await deck(page, 'b')) === JSON.stringify(beforeCancel.b))
  local('Focus is on the row', await page.evaluate(() => Boolean(document.activeElement?.closest('.queue-track')) && document.activeElement?.hasAttribute('data-drag-handle')), await page.evaluate(() => document.activeElement?.className))
  await page.mouse.up()
  await context.close()
}

async function touchRound(width) {
  const height = 800
  const entry = { width, checks: [] }
  report.touch.push(entry)
  const local = (label, ok, details) => { entry.checks.push({ label, pass: Boolean(ok), details }); assert.ok(ok, `${width}px touch: ${label}${details === undefined ? '' : ` ${JSON.stringify(details)}`}`) }
  const { context, page, cdp } = await open('ok', { width, height, touch: true })
  const step = (label) => console.error('touch', width, label)
  const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((point, index) => ({ x: point.x, y: point.y, id: index + 1 })) })

  // Sideways: two touch moves lift the row, and the release on the right loads deck B.
  await addLink(page)
  await openQueue(page)
  let point = await handlePoint(page)
  await touch('touchStart', [point])
  await touch('touchMove', [{ x: point.x + 20, y: point.y }])
  await touch('touchMove', [{ x: point.x + 40, y: point.y }])
  await zones(page).first().waitFor({ state: 'visible', timeout: 5000 })
  await touch('touchMove', [{ x: width - 20, y: height - 20 }])
  await page.waitForFunction(() => document.querySelector('.drag-zone-b.is-active') !== null)
  await touch('touchEnd', [])
  await page.waitForFunction(() => { const b = window.__wwitTest().b; return b.playback === 'buffer' && b.title === 'Acquired test track' }, undefined, { timeout: 15000 })
  local('A sideways finger pull lifts the row and a release on the right loads deck B', (await deck(page, 'b')).source === 'youtube' && await rows(page) === 0 && !(await queueOpen(page)))

  // A hold of 350 milliseconds without movement lifts the row.
  await addDemoRows(page)
  await openQueue(page)
  point = await handlePoint(page)
  await touch('touchStart', [point])
  await page.waitForTimeout(350)
  await zones(page).first().waitFor({ state: 'visible', timeout: 2000 })
  local('A finger held still for 350 milliseconds lifts the row', await zones(page).count() === 2)
  await touch('touchMove', [{ x: width / 4, y: height - 20 }])
  await page.waitForFunction(() => document.querySelector('.drag-zone-a.is-active') !== null)
  await touch('touchEnd', [])
  await page.waitForFunction(() => { const a = window.__wwitTest().a; return a.playback === 'buffer' && a.title === 'Neon District' }, undefined, { timeout: 15000 })
  local('The held row then loads deck A on the left', (await deck(page, 'a')).title === 'Neon District' && await rows(page) === 1)

  // A vertical swipe scrolls the list and lifts nothing.
  await addLink(page, 8)
  await openQueue(page)
  const scrollTop = () => page.locator('.queue-list').evaluate((list) => list.scrollTop)
  const before = await scrollTop()
  point = await handlePoint(page)
  await touch('touchStart', [point])
  for (const step of [1, 2, 3, 4]) await touch('touchMove', [{ x: point.x, y: point.y - step * 30 }])
  await touch('touchEnd', [])
  local('A vertical swipe scrolls the list and shows no zone', (await scrollTop()) > before && await zones(page).count() === 0 && (await queueOpen(page)), { before, after: await scrollTop() })
  // A fling keeps the list moving after the finger lifts; a point taken before it settles can land on another row.
  await page.waitForFunction(() => new Promise((resolve) => {
    const list = document.querySelector('.queue-list')
    let last = list.scrollTop
    let still = 0
    const timer = setInterval(() => {
      still = list.scrollTop === last ? still + 1 : 0
      last = list.scrollTop
      if (still >= 3) { clearInterval(timer); resolve(true) }
    }, 60)
  }))

  // The browser cancels the touch: nothing loads and no zone stays.
  const beforeCancel = await deck(page, 'b')
  point = await visibleHandlePoint(page)
  await touch('touchStart', [point])
  await touch('touchMove', [{ x: point.x + 20, y: point.y }])
  await touch('touchMove', [{ x: point.x + 40, y: point.y }])
  await zones(page).first().waitFor({ state: 'visible', timeout: 5000 })
  await touch('touchCancel', [])
  await page.locator('.track-drag-overlay').waitFor({ state: 'detached' })
  local('A cancelled touch loads nothing and leaves no zone', JSON.stringify(await deck(page, 'b')) === JSON.stringify(beforeCancel) && (await queueOpen(page)) && await zones(page).count() === 0)
  await context.close()
}

// `resolveTarget` as a pure function, run from its source so the check reads what the page runs.
async function resolveTargetRound() {
  const source = await readFile(fileURLToPath(new URL('../src/components/dragTarget.ts', import.meta.url)), 'utf8')
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } })
  const { resolveTarget } = await import(`data:text/javascript,${encodeURIComponent(outputText)}`)
  const width = 1000, height = 800, band = 64
  const cases = [
    ['the centre of the left half', 250, 400, 'A'],
    ['the centre of the right half', 750, 400, 'B'],
    ['the bottom-left corner', 0, 800, 'A'],
    ['the bottom-right corner', 1000, 800, 'B'],
    ['the top-left of the left half, under the strip', 0, 64, 'A'],
    ['the top-right of the right half, under the strip', 1000, 64, 'B'],
    ['the bottom of the strip', 500, 63.99, null],
    ['the top of the screen', 500, 0, null],
    ['left of the screen', -1, 400, null],
    ['right of the screen', 1000.01, 400, null],
    ['above the screen', 500, -1, null],
    ['below the screen', 500, 800.01, null],
  ]
  for (const [label, x, y, expected] of cases) {
    const actual = resolveTarget(x, y, width, height, band)
    report.resolveTarget.push({ label, x, y, expected, actual, pass: actual === expected })
    assert.equal(actual, expected, label)
  }
}

try {
  for (const width of WIDTHS) await mouseRound(width)
  for (const width of TOUCH_WIDTHS) await touchRound(width)
  await resolveTargetRound()

  // A slow load is running on deck A; a demo row dropped on A wins, and the slow load never replaces it.
  const { context, page } = await open('slow', { width: 1440, height: 1000 })
  await addDemoRows(page)
  await addLink(page)
  await page.getByRole('button', { name: 'Load YouTube · dQw4w9WgXcQ on deck A', exact: true }).click()
  await page.waitForFunction(() => window.__wwitTest().a.playback === 'loading')
  await openQueue(page)
  await mouseDrag(page)
  await page.mouse.move(20, 980, { steps: 3 })
  await page.mouse.up()
  await page.waitForFunction(() => { const a = window.__wwitTest().a; return a.playback === 'buffer' && a.title === 'Neon District' }, undefined, { timeout: 15000 })
  await page.waitForTimeout(4500)
  const after = await deck(page, 'a')
  report.race = { title: after.title, source: after.source, playback: after.playback }
  check('A demo row dropped on a slowly loading deck A replaces it, and the slow load never replaces the demo', after.title === 'Neon District' && after.source === 'demo' && after.playback === 'buffer', report.race)
  await context.close()

  report.errors = errors
  check('No page error, console error, or failed request during the script', errors.length === 0, errors)
  report.pass = true
} catch (error) {
  report.failure = error instanceof Error ? error.message : String(error)
  process.exitCode = 1
} finally {
  await browser.close()
  await writeReport('drag', report)
}
