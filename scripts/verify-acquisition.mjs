import assert from 'node:assert/strict'
import { addYouTubeLink, launchBrowser, overflowReport, pulseFixture, screenshot, seedRelay, stubYouTube, watchErrors, writeReport, YOUTUBE_HOSTS } from './lib.mjs'

const target = process.env.TARGET_URL || 'http://127.0.0.1:4173'
const report = { target, pass: false, scenarios: [], screenshots: [] }
const WIDTHS = [375, 430, 768, 1024, 1440]
const LINK = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
// Everything the real engine would fetch. None of it may load while the fake engine is active.
const ENGINE_ASSET = /acquireFake-|assets\/browser-|assets\/worker-|snapshot-|\/pyodide\//

const browser = await launchBrowser()

async function run(name, body) {
  const entry = { name, checks: [] }
  report.scenarios.push(entry)
  const check = (label, ok, details) => {
    entry.checks.push({ label, pass: Boolean(ok), details })
    assert.ok(ok, `${name}: ${label}${details === undefined ? '' : ` ${JSON.stringify(details)}`}`)
  }
  try {
    await body(check, entry)
  } catch (error) {
    entry.failure = error.message.split('\n')[0]
    throw error
  }
}

async function open(mode, { width = 1440, height = 1000, ignore } = {}) {
  const context = await browser.newContext({ viewport: { width, height } })
  await stubYouTube(context)
  await seedRelay(context)
  const page = await context.newPage()
  const errors = watchErrors(page, { ignore })
  const requests = []
  page.on('request', (request) => requests.push(request.url()))
  const url = new URL(target)
  if (mode) url.searchParams.set('acquire', mode)
  url.searchParams.set('verify', '1')
  await page.goto(url.href)
  await page.getByRole('button', { name: 'TRY DEMO SET', exact: true }).waitFor()
  return { context, page, errors, requests }
}

const deckState = (page, id = 'b') => page.evaluate((deck) => window.__wwitTest()[deck], id)
const deckOf = (page, id = 'b') => page.locator(`.deck-${id}`)
const loadOnDeck = (page, id, title) => page.getByRole('button', { name: `Load ${title} on deck ${id.toUpperCase()}`, exact: true }).click()
// A page without a fake engine starts with the seeded track, so the added link is named by its video id.
const loadAddedLink = (page, id) => loadOnDeck(page, id, `YouTube · ${new URL(LINK).searchParams.get('v')}`)
// Below 1024 px only the active deck is shown in full, so phone checks switch to the deck they inspect.
const showDeck = async (page, id, width) => { if (width < 1024) await page.getByRole('tab', { name: new RegExp(`DECK ${id.toUpperCase()}`) }).click() }
const fits = async (page) => { const layout = await page.evaluate(overflowReport); return { ok: layout.width <= layout.viewport, ...layout } }
const shot = async (page, name) => {
  while (await page.locator('[data-close-button]:visible').count()) {
    await page.locator('[data-close-button]:visible').first().click()
    await page.waitForTimeout(300)
  }
  report.screenshots.push(await screenshot(page, `acquisition-${name}`))
}
// Resolves when the element's CSS animations have finished; a fixed sleep races the sheet's slide-up.
const settleAnimations = (locator) => locator.evaluate((element) => Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)))
const activeLabel = (page) => page.evaluate(() => {
  const element = document.activeElement
  return element?.getAttribute('aria-label') || element?.getAttribute('placeholder') || element?.textContent?.trim() || element?.tagName
})

async function acquiredOk(check) {
  const { page, errors, requests } = await open('ok')
  check('A page on the fake engine starts with an empty queue', await page.locator('.queue-track').count() === 0)
  await addYouTubeLink(page, LINK)
  await page.getByRole('button', { name: /Load .* on deck B/ }).click()
  await deckOf(page).locator('.load-ring').waitFor()
  check('The stage shows the loading ring while acquiring', await deckOf(page).locator('.load-ring').isVisible())
  check('A clean placeholder names the source before metadata arrives', (await deckOf(page).locator('h2').textContent()) === 'YouTube video')
  check('The loading ring is the deck\'s only progressbar', await deckOf(page).locator('.load-ring[role="progressbar"]').count() === 1 && await deckOf(page).locator('.waveform-progress[aria-hidden="true"]').count() === 1 && await deckOf(page).locator('[role="progressbar"]').count() === 1)
  check('Loading copy is concise and not duplicated', !(await deckOf(page).textContent()).includes('Fetching audio through your relay') && (await deckOf(page).locator('.deck-footnote').textContent()) === 'Full DSP starts when the audio arrives')
  await page.waitForFunction(() => document.querySelector('.deck-b h2')?.textContent === 'Acquired test track' && window.__wwitTest().b.playback === 'loading', undefined, { timeout: 8000 })
  check('The real title replaces the placeholder while the audio is still loading', true)
  await page.waitForFunction(() => { const b = window.__wwitTest().b; return b.playback === 'buffer' && b.analysis === 'ready' }, undefined, { timeout: 15000 })
  const b = await deckState(page)
  check('Acquired audio is a buffer deck with real analysis', b.playback === 'buffer' && b.source === 'youtube' && Math.abs(b.bpm - 120) <= 2 && b.duration === 12 && b.peaksMax > 0, { playback: b.playback, bpm: b.bpm, duration: b.duration, peaksMax: Number(b.peaksMax.toFixed(3)) })
  const deck = deckOf(page)
  check('The eyebrow names the source and its capability', (await deck.locator('.deck-eyebrow').textContent()).includes('YOUTUBE · FULL DSP'), await deck.locator('.deck-eyebrow').textContent())
  check('No embed is mounted for acquired audio', await deck.locator('.youtube-stage').count() === 0)
  check('The waveform is a live seek control', await deck.locator('.waveform-canvas').getAttribute('tabindex') === '0')
  check('Key lock and loops are enabled', !(await deck.getByRole('button', { name: 'KEY', exact: true }).isDisabled()) && !(await deck.getByRole('button', { name: '4', exact: true }).isDisabled()))
  check('The channel strip meters the acquired samples', (await page.locator('.performance-grid .channel-b .channel-heading').textContent()).includes('CHANNEL'))
  await deck.locator('.play-button').click()
  await page.waitForFunction(() => window.__wwitTest().b.position > 0.6, undefined, { timeout: 6000 })
  const playing = await deckState(page)
  check('Acquired audio plays through the engine with a live meter', playing.playing && playing.level > 0.005, { position: Number(playing.position.toFixed(2)), level: Number(playing.level.toFixed(3)) })
  const engineRequests = requests.filter((url) => ENGINE_ASSET.test(url))
  check('Only the fake engine was fetched', engineRequests.length > 0 && engineRequests.every((url) => /acquireFake-/.test(url)), engineRequests)
  check('No browser, console, or network errors', errors.length === 0, errors)
  await shot(page, 'ok-desktop')
}

async function replacedBeforeCompletion(check) {
  const { page, errors } = await open('slow')
  await addYouTubeLink(page, LINK)
  await page.locator('input[type="file"]').setInputFiles(pulseFixture('Incoming test signal', 20))
  await loadOnDeck(page, 'b', 'YouTube · dQw4w9WgXcQ')
  await page.waitForFunction(() => { const b = window.__wwitTest().b; return b.playback === 'loading' && b.progress?.stage === 'downloading' && b.progress.loaded > 0 }, undefined, { timeout: 8000 })
  const progress = await deckState(page)
  check('The slow acquisition reports download progress', progress.progress?.stage === 'downloading' && progress.progress.loaded > 0 && progress.progress.total > progress.progress.loaded, progress.progress)
  // Loading from the queue closes its drawer, so reopen it while the download is still running.
  await page.locator('.queue-nav-button').click()
  await loadOnDeck(page, 'b', 'Incoming test signal')
  await page.waitForFunction(() => { const b = window.__wwitTest().b; return b.playback === 'buffer' && b.analysis === 'ready' }, undefined, { timeout: 15000 })
  // Outlast the cancelled download, which would have finished about now and must not surface.
  await page.waitForTimeout(3200)
  const settled = await deckState(page)
  check('The replacement wins and keeps the deck', settled.source === 'local' && settled.title === 'Incoming test signal' && Math.abs(settled.duration - 20) < 0.01, { source: settled.source, title: settled.title, duration: settled.duration })
  // Sound past the cancelled track's 12 seconds can only come from the replacement's samples.
  await deckOf(page).locator('.waveform-canvas').focus()
  for (let step = 0; step < 17; step += 1) await page.keyboard.press('ArrowRight')
  await page.waitForFunction(() => window.__wwitTest().b.position >= 17)
  await deckOf(page).locator('.play-button').click()
  await page.waitForFunction(() => window.__wwitTest().b.position > 17.5, undefined, { timeout: 6000 })
  const heard = await deckState(page)
  check('The engine holds the replacement, not the cancelled audio', heard.level > 0.005, { position: Number(heard.position.toFixed(2)), level: Number(heard.level.toFixed(3)) })
  check('No browser, console, or network errors', errors.length === 0, errors)
}

async function replaceDuringStart(check) {
  const { page, errors } = await open('fail:download')
  await page.locator('.queue-nav-button').click()
  await page.locator('input[type="file"]').setInputFiles(pulseFixture('Signal', 12))
  await loadOnDeck(page, 'a', 'Signal')
  await page.waitForFunction(() => window.__wwitTest().a.playback === 'buffer')
  await deckOf(page, 'a').evaluate((deck, link) => {
    const dataTransfer = new DataTransfer()
    dataTransfer.setData('text/plain', link)
    deck.querySelector('.play-button').click()
    deck.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer }))
  }, LINK)
  await deckOf(page, 'a').locator('.stub-youtube').waitFor()
  const embed = await deckState(page, 'a')
  check('The previous buffer is silent under its replacement player', embed.playback === 'embed' && !embed.enginePlaying && !embed.playing && embed.level === 0, embed)
  await deckOf(page, 'a').locator('.play-button').click()
  await page.waitForFunction(() => window.__wwitTest().a.playing)
  const playing = await deckState(page, 'a')
  check('Manual play starts only the replacement player', !playing.enginePlaying && playing.level === 0)
  check('No browser, console, or network errors', errors.length === 0, errors)
}

async function cancelAutoplay(check) {
  const { page, errors } = await open('slow')
  await addYouTubeLink(page, LINK)
  await page.locator('.queue-close').click()
  await page.locator('.auto-mix-button').click()
  await page.waitForFunction(() => window.__wwitTest().a.progress?.stage === 'downloading')
  await page.locator('.auto-mix-button').click()
  await page.waitForFunction(() => window.__wwitTest().a.analysis === 'ready')
  await page.waitForTimeout(500)
  const { a, autoStatus, autoMix } = await page.evaluate(() => window.__wwitTest())
  check('Turning Auto mix off keeps the acquired track paused', !autoMix && autoStatus === 'Manual control' && a.playback === 'buffer' && !a.playing && a.position === 0, { a, autoStatus })
  await deckOf(page, 'a').locator('.play-button').click()
  await page.waitForFunction(() => window.__wwitTest().a.position > 0.4)
  check('Manual play still starts the acquired buffer', (await deckState(page, 'a')).playing)
  check('No browser, console, or network errors', errors.length === 0, errors)
}

async function cancelPendingEmbed(check) {
  const { page, errors } = await open('fail:download')
  await page.evaluate(() => { window.holdYouTube = true })
  await addYouTubeLink(page, LINK)
  await page.locator('.queue-close').click()
  await page.locator('.auto-mix-button').click()
  const player = page.locator('.stub-youtube')
  await player.waitFor()
  await page.locator('.auto-mix-button').click()
  await player.evaluate((frame) => frame.ready())
  check('Turning Auto mix off cancels the queued iframe start', !await player.getAttribute('data-play') && !(await deckState(page, 'a')).playing)
  await deckOf(page, 'a').getByRole('button', { name: 'RETRY' }).click()
  await player.waitFor()
  await deckOf(page, 'a').locator('.play-button').click()
  check('Manual play waits for the player', !await player.getAttribute('data-play'))
  await player.evaluate((frame) => frame.ready())
  check('The ready player receives the manual play request', await player.getAttribute('data-play') === 'requested')
  check('No browser, console, or network errors', errors.length === 0, errors)
}

async function delayedPlayer(check) {
  const { page, errors } = await open('fail:download')
  await page.evaluate(() => { window.holdYouTube = true })
  await page.locator('.queue-nav-button').click()
  await page.locator('input[type="file"]').setInputFiles(pulseFixture('Outgoing', 15))
  await loadOnDeck(page, 'a', 'Outgoing')
  await page.waitForFunction(() => window.__wwitTest().a.analysis === 'ready')
  await addYouTubeLink(page, LINK)
  await page.locator('.queue-close').click()
  await deckOf(page, 'a').locator('.play-button').click()
  const read = () => page.evaluate(() => window.__wwitTest())
  const start = await read()
  await page.locator('.auto-mix-button').click()
  const player = page.locator('.stub-youtube')
  await player.waitFor()
  await page.waitForTimeout(700)
  const waiting = await read()
  check('Metadata alone cannot start a fade', waiting.b.duration > 0 && !waiting.b.playerReady && !waiting.transitioning && waiting.crossfader === start.crossfader && waiting.autoStatus === 'Waiting for the player on deck B', waiting)
  await player.evaluate((frame) => frame.ready())
  await page.locator('.stub-youtube[data-play="requested"]').waitFor()
  await page.waitForTimeout(450)
  const requested = await read()
  check('A play request is not confirmation of playback', requested.a.playing && requested.b.playerReady && !requested.b.playing && requested.crossfader === start.crossfader, requested)
  await player.evaluate((frame) => frame.state(1))
  await page.waitForFunction((initial) => window.__wwitTest().crossfader > initial + 0.005, start.crossfader)
  check('The fade starts after the player confirms playback', (await read()).b.playing)
  await player.evaluate((frame) => frame.fail())
  await page.waitForFunction(() => !window.__wwitTest().transitioning)
  const failed = await read()
  check('A failed player leaves the outgoing deck live', failed.a.playing && failed.crossfader === 0 && !failed.b.playerReady && Boolean(failed.b.playerError), failed)
  check('No browser, console, or network errors', errors.length === 0, errors)
}

async function silentFirstEmbed(check) {
  const { page, errors } = await open('fail:download')
  await page.evaluate(() => { window.holdYouTube = true })
  await addYouTubeLink(page, LINK)
  await page.locator('.queue-close').click()
  await page.locator('.auto-mix-button').click()
  const player = page.locator('.stub-youtube')
  await player.evaluate((frame) => frame.ready())
  await page.locator('.stub-youtube[data-play="requested"]').waitFor()
  await page.waitForFunction(() => !window.__wwitTest().autoMix && /Deck A did not start/.test(window.__wwitTest().autoStatus), undefined, { timeout: 6000 })
  const result = await page.evaluate(() => window.__wwitTest())
  check('A silent first embed returns to manual control after the confirmation timeout', result.a.playerReady && !result.a.playing && result.crossfader === 0 && !result.transitioning, result)
  await deckOf(page, 'a').locator('.play-button').click()
  await player.evaluate((frame) => frame.state(1))
  await page.waitForFunction(() => window.__wwitTest().a.playing)
  check('Manual play still starts the player after Auto mix times out', !result.autoMix)
  check('No browser, console, or network errors', errors.length === 0, errors)
}

async function unconfirmedPlayer(check) {
  const { page, errors } = await open('fail:download')
  await page.evaluate(() => { window.holdYouTube = true })
  await page.getByRole('button', { name: 'TRY DEMO SET' }).click()
  await page.waitForFunction(() => window.__wwitTest().a.playback === 'buffer')
  await addYouTubeLink(page, LINK)
  await loadOnDeck(page, 'b', 'YouTube · dQw4w9WgXcQ')
  const player = page.locator('.stub-youtube')
  await player.evaluate((frame) => frame.ready())
  await deckOf(page, 'a').locator('.play-button').click()
  await page.locator('.mix-now-button').click()
  await page.locator('.stub-youtube[data-play="requested"]').waitFor()
  await page.waitForFunction(() => !window.__wwitTest().transitioning, undefined, { timeout: 6000 })
  const result = await page.evaluate(() => window.__wwitTest())
  check('A silent player times out without moving the fader or stopping deck A', result.a.playing && result.a.position > 3 && !result.b.playing && result.crossfader === 0.5, result)
  check('No browser, console, or network errors', errors.length === 0, errors)
}

const FALLBACKS = [
  { mode: 'fail:unavailable', why: /Video unavailable/, relay: false, title: 'Stub embed title' },
  { mode: 'fail:download', why: /Unable to download video data: HTTP Error 403: Forbidden/, relay: false, title: 'Acquired test track' },
  { mode: 'fail:decode', why: /could not decode/, relay: false, title: 'Acquired test track' },
  { mode: 'timeout', why: /stopped making progress/, relay: true, title: 'Acquired test track' },
]

async function fallsBack(check, entry, { mode, why, relay, title }) {
  const { page, errors } = await open(mode)
  const started = Date.now()
  await addYouTubeLink(page, 'https://youtu.be/dQw4w9WgXcQ')
  await page.getByRole('button', { name: /Load .* on deck B/ }).click()
  await page.waitForFunction(() => window.__wwitTest().b.playback === 'embed', undefined, { timeout: 15000 })
  entry.fallbackMs = Date.now() - started
  const deck = deckOf(page)
  await deck.locator('.youtube-stage').waitFor()
  check('The official embed takes the stage', await deck.locator('.youtube-stage').isVisible())
  check('The eyebrow announces the fallback', (await deck.locator('.deck-eyebrow').textContent()).includes('YOUTUBE · EMBED FALLBACK'), await deck.locator('.deck-eyebrow').textContent())
  const capability = await deck.locator('.deck-eyebrow').evaluate((element) => getComputedStyle(element).color)
  check('The capability drop is amber with an icon', capability === 'rgb(255, 204, 102)' && await deck.locator('.deck-eyebrow svg').count() >= 2, capability)
  check('The footnote is legible', await deck.locator('.deck-footnote').evaluate((element) => parseFloat(getComputedStyle(element).fontSize) >= 11 && getComputedStyle(element).color === 'rgba(240, 240, 240, 0.64)'))
  const reason = await deck.locator('.waveform-card p').textContent()
  check('The reason is explained', why.test(reason), reason)
  const card = deck.locator('.waveform-card')
  check('The recovery card offers RETRY', await card.getByRole('button', { name: 'RETRY', exact: true }).count() === 1)
  check(relay ? 'RELAY is offered because the relay is the likely cause' : 'RELAY is not offered for a cause the relay cannot fix', (await card.getByRole('button', { name: 'RELAY', exact: true }).count()) === (relay ? 1 : 0))
  check('Key lock and loops are unavailable on an embed', await deck.getByRole('button', { name: 'KEY', exact: true }).isDisabled() && await deck.getByRole('button', { name: '4', exact: true }).isDisabled())
  check('Key lock does not look active without samples', !(await deck.getByRole('button', { name: 'KEY', exact: true }).getAttribute('class')).includes('is-active'))
  check('The embed can still be played', !(await deck.locator('.play-button').isDisabled()))
  await page.waitForFunction((expected) => document.querySelector('.deck-b h2')?.textContent === expected, title, { timeout: 6000 })
  check('The deck keeps the best title it has', (await deck.locator('h2').textContent()) === title, { title })
  await card.getByRole('button', { name: 'RETRY', exact: true }).click()
  await deck.locator('.load-ring').waitFor()
  await page.waitForFunction(() => window.__wwitTest().b.playback === 'embed', undefined, { timeout: 15000 })
  check('RETRY runs the acquisition again and falls back once more', await deck.locator('.waveform-card').isVisible())
  check('No browser, console, or network errors', errors.length === 0, errors)
}

async function relaySettings(check, entry) {
  // The relay probe is answered without a key with 403, so the deck shows a relay fault; the dialog's test
  // button then contacts the relay with the key and receives a healthy answer. Both stay off the network.
  const { context, page, errors } = await open(null, { ignore: (value) => value.includes('/snapshot-') || value.includes('/ytdlp-proxy?') || value.includes('403') })
  const probed = []
  await context.route(/\/ytdlp-proxy\?/, (route) => {
    const key = route.request().headers()['x-ytdlp-key'] ?? null
    probed.push({ url: route.request().url(), key })
    return key
      ? route.fulfill({ status: 200, headers: { 'X-Ytdlp-Status': '200', 'Access-Control-Expose-Headers': 'X-Ytdlp-Status', 'Content-Type': 'text/plain' }, body: '' })
      : route.fulfill({ status: 403, headers: { 'Content-Type': 'text/plain' }, body: '' })
  })
  await context.route('**/snapshot-*.bin', (route) => route.abort())
  await addYouTubeLink(page, LINK)
  await loadAddedLink(page, 'b')
  await page.waitForFunction(() => window.__wwitTest().b.playback === 'embed', undefined, { timeout: 15000 })
  const deck = deckOf(page)
  check('A relay fault names the remedy', /Check the relay address and key/.test(await deck.locator('.waveform-card p').textContent()), await deck.locator('.waveform-card p').textContent())
  // On this machine the app uses its own relay; a hosted deployment shows the seeded relay's host instead.
  const seeded = process.env.SEED_RELAY
  const pageHost = new URL(target).host
  const loopback = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(pageHost)
  // A relay the page falls back to is the one of this machine, the one given when the site was built, or none.
  const allowedFallback = (value) => value === '' || (value === '/ytdlp-proxy' && loopback) || (!!seeded && value === seeded)
    || (/^https?:\/\//.test(value) && new URL(value).host === pageHost && (value.startsWith('https://') || loopback))
    || /^https:\/\/[\w.-]+\.workers\.dev$/.test(value)
  const labelOf = (value) => value.startsWith('/') ? 'THIS MACHINE' : new URL(value).host === pageHost ? 'THIS SITE' : new URL(value).host

  const trigger = deck.getByRole('button', { name: 'RELAY', exact: true })
  const savedBefore = await page.evaluate(() => localStorage.getItem('wwit-youtube-relay'))
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'Audio relay' })
  await dialog.waitFor()
  check('RELAY opens the settings dialog', await dialog.isVisible())
  check('Focus moves into the dialog', await page.evaluate(() => document.activeElement?.closest('.relay-dialog') !== null && document.activeElement.tagName === 'INPUT'))
  check('Relay inputs use a cyan focus ring', await page.locator('.relay-field input').first().evaluate((element) => getComputedStyle(element).outlineColor === 'rgb(0, 229, 255)' && getComputedStyle(element).outlineOffset === '2px'))
  const address = dialog.getByLabel('RELAY ADDRESS')
  const key = dialog.getByLabel(/ACCESS KEY/)
  const prefilled = await address.inputValue()
  check('The relay in use is the one saved, seeded, or of this site', prefilled === seeded || allowedFallback(prefilled), prefilled)
  check('The queue strip names the relay in use', (await page.locator('.relay-strip').textContent()).includes(`RELAY · ${labelOf(prefilled)}`), await page.locator('.relay-strip').textContent())

  await address.fill('ftp://relay.example')
  await dialog.getByRole('button', { name: 'TEST RELAY' }).click()
  await page.locator('.relay-status.is-error').waitFor()
  check('An invalid address is explained with an icon and an alert', /http/.test(await page.locator('.relay-status').textContent()) && await page.locator('.relay-status[role="alert"] svg').count() === 1, await page.locator('.relay-status').textContent())

  await address.fill('http://127.0.0.1:8787/ytdlp-proxy/')
  await key.fill('s3cret-key')
  await dialog.getByRole('button', { name: 'TEST RELAY' }).click()
  await page.locator('.relay-status.is-ok').waitFor()
  const keyed = probed.filter((probe) => probe.key === 's3cret-key')
  check('TEST RELAY contacts YouTube through the relay with the key', keyed.length === 1 && decodeURIComponent(keyed[0].url).includes('https://www.youtube.com/robots.txt'), probed)
  const statusTexts = await page.locator('.relay-status').allTextContents()
  check('The access key never appears in status text', !statusTexts.join(' ').includes('s3cret-key'), statusTexts)

  const inside = async () => page.evaluate(() => document.activeElement?.closest('.relay-dialog') !== null)
  const visited = new Set()
  for (let step = 0; step < 12; step += 1) { await page.keyboard.press('Tab'); visited.add(await activeLabel(page)); assert.ok(await inside(), `Tab left the dialog at step ${step}`) }
  for (let step = 0; step < 12; step += 1) { await page.keyboard.press('Shift+Tab'); assert.ok(await inside(), `Shift+Tab left the dialog at step ${step}`) }
  check('Tab and Shift+Tab stay inside the dialog', await inside(), { visited: [...visited] })

  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  check('Escape closes the dialog without saving', await page.evaluate(() => localStorage.getItem('wwit-youtube-relay')) === savedBefore)
  check('Focus returns to the button that opened the dialog', (await activeLabel(page)) === 'RELAY', await activeLabel(page))

  await trigger.click()
  await dialog.waitFor()
  await address.fill('http://127.0.0.1:8787/ytdlp-proxy/')
  await key.fill('s3cret-key')
  await dialog.getByRole('button', { name: 'SAVE' }).click()
  await dialog.waitFor({ state: 'detached' })
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('wwit-youtube-relay')))
  check('SAVE stores the normalized address and key', saved?.url === 'http://127.0.0.1:8787/ytdlp-proxy' && saved?.key === 's3cret-key', saved)
  check('The queue strip names the saved relay', (await page.locator('.relay-strip').textContent()).includes('RELAY · 127.0.0.1:8787'), await page.locator('.relay-strip').textContent())

  await page.locator('.queue-nav-button').click()
  await page.locator('.relay-strip button').click()
  await dialog.waitFor()
  check('Opening Relay from Queue closes the first modal', await page.locator('.queue-panel').isHidden() && await page.locator('[aria-modal="true"]:visible').count() === 1)
  check('The dialog reopens on the saved relay', await address.inputValue() === 'http://127.0.0.1:8787/ytdlp-proxy' && await key.inputValue() === 's3cret-key')
  await dialog.getByRole('button', { name: 'CLEAR' }).click()
  check('CLEAR removes the saved relay and falls back to the site default', await page.evaluate(() => localStorage.getItem('wwit-youtube-relay')) === null && allowedFallback(await address.inputValue()), await address.inputValue())
  for (let step = 0; step < 8; step += 1) { await page.keyboard.press('Tab'); assert.ok(await inside(), `Tab left Relay opened from Queue at step ${step}`) }
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  check('One Escape closes only Relay and returns to the queue button', await page.locator('.queue-panel').isHidden() && await page.evaluate(() => document.activeElement === document.querySelector('.queue-nav-button')))
  check('No browser, console, or network errors', errors.length === 0, errors)
}

async function missingRelay(check) {
  // Phone width, where the deck tabs exist.
  const { page, errors } = await open('fail:relay-missing', { width: 390, height: 844 })
  const strip = page.locator('.relay-strip')
  check('Without a relay the queue strip says so', (await strip.textContent()).includes('RELAY · NOT SET'), await strip.textContent())
  await addYouTubeLink(page, LINK)
  await page.getByRole('button', { name: /Load .* on deck B/ }).click()
  await page.waitForFunction(() => window.__wwitTest().b.playback === 'embed', undefined, { timeout: 15000 })
  check('The fallback asks for a relay', /Set up a relay/.test(await deckOf(page).locator('.waveform-card p').textContent()))
  check('The mobile tab marks the deck as needing attention', await page.getByRole('tab', { name: /DECK B.*needs attention/ }).count() === 1 && await page.locator('.mobile-deck-tabs .attention-dot').count() === 1)
  await showDeck(page, 'b', 390)
  await deckOf(page).getByRole('button', { name: 'RELAY', exact: true }).click()
  check('RELAY opens the settings dialog from the card', await page.getByRole('dialog', { name: 'Audio relay' }).isVisible())
  check('No browser, console, or network errors', errors.length === 0, errors)
}

async function engineStartFailure(check, entry) {
  const { context, page, errors, requests } = await open(null, { ignore: (value) => value.includes('/snapshot-') })
  const relayRequests = []
  await context.route(/\/ytdlp-proxy(?:\?|$)/, (route) => {
    relayRequests.push(route.request().url())
    return route.fulfill({
      status: 200,
      headers: {
        'X-Ytdlp-Status': '200',
        'X-Ytdlp-Reason': 'OK',
        'X-Ytdlp-Response-Headers': '[]',
        'Access-Control-Expose-Headers': 'X-Ytdlp-Status, X-Ytdlp-Reason, X-Ytdlp-Response-Headers',
        'Content-Type': 'text/plain',
      },
      body: '',
    })
  })
  await context.route('**/snapshot-*.bin', (route) => route.abort())
  await addYouTubeLink(page, LINK)
  await loadAddedLink(page, 'b')
  const deck = deckOf(page)
  await deck.locator('.waveform-card').waitFor({ timeout: 20000 })
  const state = await deckState(page)
  const failure = await deck.locator('.waveform-card p').textContent()
  check('A failed engine start is described as an engine failure, not a relay fault', /^The audio engine could not start\./.test(failure), failure)
  check('The deck settles in its failure fallback with the reason', state.playback === 'embed' && state.source === 'youtube', { playback: state.playback, source: state.source })
  check('A failed engine start offers RETRY', await deck.getByRole('button', { name: 'RETRY', exact: true }).count() === 1)
  check('The relay probe itself succeeded through the preview relay', relayRequests.length > 0 && relayRequests.every((url) => decodeURIComponent(url).includes('https://www.youtube.com/robots.txt')), relayRequests)
  const youtubeRequests = requests.filter((url) => YOUTUBE_HOSTS.test(new URL(url).hostname))
  entry.youtubeRequests = youtubeRequests
  check('No acquisition request reached a YouTube host', youtubeRequests.every((url) => new URL(url).pathname === '/iframe_api'), youtubeRequests)
  check('No browser, console, or network errors beyond the aborted snapshot', errors.length === 0, errors)
  await context.close()
}

async function responsive(check, entry) {
  for (const width of WIDTHS) {
    const loading = await open('slow', { width, height: width < 560 ? 812 : 1000 })
    await addYouTubeLink(loading.page, LINK)
    await loading.page.getByRole('button', { name: /Load .* on deck B/ }).click()
    await showDeck(loading.page, 'b', width)
    await deckOf(loading.page).locator('.load-ring').waitFor()
    if (width < 1024) {
      check(`${width}px: the deck tab shows a loading indicator`, await loading.page.locator('.mobile-deck-tabs [role="tab"][aria-busy="true"] .tab-loading').count() === 1)
    }
    const fitsLoading = await fits(loading.page)
    check(`${width}px: the loading layout fits`, fitsLoading.ok, fitsLoading)
    await loading.page.waitForFunction(() => window.__wwitTest().b.playback === 'buffer', undefined, { timeout: 15000 })
    const fitsReady = await fits(loading.page)
    check(`${width}px: the acquired layout fits`, fitsReady.ok, fitsReady)
    check(`${width}px: no errors while loading`, loading.errors.length === 0, loading.errors)
    await loading.context.close()

    const fallback = await open('fail:relay-missing', { width, height: width < 560 ? 812 : 1000 })
    await addYouTubeLink(fallback.page, LINK)
    await fallback.page.getByRole('button', { name: /Load .* on deck B/ }).click()
    await fallback.page.waitForFunction(() => window.__wwitTest().b.playback === 'embed')
    if (width < 1024) {
      await fallback.page.waitForFunction(() => document.querySelector('.start-strip').getBoundingClientRect().height === 0)
      const tabsBefore = await fallback.page.locator('.mobile-deck-tabs').boundingBox()
      check(`${width}px: an inactive embed deck is completely hidden`, await deckOf(fallback.page).isHidden() && await fallback.page.locator('.deck-shell:visible').count() === 1)
      if (width === WIDTHS[0]) await shot(fallback.page, `fallback-inactive-${width}`)
      await showDeck(fallback.page, 'b', width)
      const tabsAfter = await fallback.page.locator('.mobile-deck-tabs').boundingBox()
      check(`${width}px: switching to the embed keeps the tab layout stable`, tabsBefore?.y === tabsAfter?.y && tabsBefore?.height === tabsAfter?.height && await fallback.page.locator('.deck-shell:visible').count() === 1)
      check(`${width}px: the active tab has a two-pixel cyan underline`, await fallback.page.getByRole('tab', { name: /DECK B/ }).evaluate((element) => { const style = getComputedStyle(element, '::after'); return style.height === '2px' && style.backgroundColor === 'rgb(0, 229, 255)' }))
      if (width === WIDTHS[0]) {
        const before = await fallback.page.evaluate(() => window.__wwitTest().crossfader)
        await fallback.page.getByRole('tab', { name: /DECK B/ }).focus()
        await fallback.page.keyboard.press('ArrowRight')
        check('Arrow keys select and focus the next deck tab without moving the crossfader', await fallback.page.evaluate((crossfader) => document.activeElement?.id === 'deck-tab-A' && document.querySelector('#deck-tab-A').getAttribute('aria-selected') === 'true' && window.__wwitTest().crossfader === crossfader, before))
        await fallback.page.keyboard.press('ArrowLeft')
        check('Arrow-key tab navigation wraps back to the embed', await fallback.page.evaluate(() => document.activeElement?.id === 'deck-tab-B' && document.querySelector('#deck-tab-B').getAttribute('aria-selected') === 'true'))
      }
    } else {
      check(`${width}px: desktop keeps both decks visible`, await fallback.page.locator('.deck-shell:visible').count() === 2)
    }
    await deckOf(fallback.page).locator('.waveform-card').waitFor()
    const fitsFallback = await fits(fallback.page)
    check(`${width}px: the fallback layout fits`, fitsFallback.ok, fitsFallback)
    const targets = await fallback.page.evaluate(() => [...document.querySelectorAll('.deck-b .waveform-card button')].map((element) => ({ label: element.textContent.trim(), height: Math.round(element.getBoundingClientRect().height) })))
    check(`${width}px: recovery buttons are at least 44 pixels tall`, targets.length >= 1 && targets.every((target) => target.height >= 44), targets)
    if (width === 768) {
      const main = await fallback.page.locator('.app-main').boundingBox()
      const tabs = await fallback.page.locator('.mobile-deck-tabs').boundingBox()
      check('768px: the stacked stage and tabs are capped', main.width <= 592 && tabs.width <= 560, { main: main.width, tabs: tabs.width })
    }
    await shot(fallback.page, `fallback-${width}`)

    await deckOf(fallback.page).getByRole('button', { name: 'RELAY', exact: true }).click()
    const dialog = fallback.page.getByRole('dialog', { name: 'Audio relay' })
    await dialog.waitFor()
    await settleAnimations(dialog)
    const fitsDialog = await fits(fallback.page)
    // Viewport-relative, because the page may be scrolled under a fixed dialog.
    const box = await dialog.evaluate((element) => element.getBoundingClientRect().toJSON())
    const viewportHeight = fallback.page.viewportSize().height
    check(`${width}px: the relay dialog fits`, fitsDialog.ok && box.left >= 0 && box.right <= width + 1 && box.top >= 0 && box.bottom <= viewportHeight + 1, { ...fitsDialog, box: { left: box.left, right: box.right, top: Math.round(box.top), bottom: Math.round(box.bottom) }, viewportHeight })
    const controls = await dialog.evaluate((element) => [...element.querySelectorAll('button, input')].map((control) => ({ label: control.getAttribute('aria-label') || control.textContent.trim().slice(0, 12), width: Math.round(control.getBoundingClientRect().width), height: Math.round(control.getBoundingClientRect().height) })))
    check(`${width}px: dialog controls are at least 44 pixels`, controls.every((control) => control.width >= 44 && control.height >= 44), controls)
    check(`${width}px: the bottom-sheet handle appears only on phones`, (await dialog.locator('.relay-drag-handle').isVisible()) === (width < 560))
    if (width === WIDTHS[0] || width === WIDTHS.at(-1)) await shot(fallback.page, `relay-dialog-${width}`)
    check(`${width}px: no errors in the fallback flows`, fallback.errors.length === 0, fallback.errors)
    await fallback.context.close()
  }
  entry.widths = WIDTHS
}

try {
  await run('wait for an iframe to start', delayedPlayer)
  await run('abandon a silent player', unconfirmedPlayer)
  await run('stop waiting for a silent first embed', silentFirstEmbed)
  await run('replace a local track while play is starting', replaceDuringStart)
  await run('disable Auto mix during a download', cancelAutoplay)
  await run('disable Auto mix while the iframe starts', cancelPendingEmbed)
  await run('acquired audio gets the full DSP', acquiredOk)
  await run('a load replaced before completion', replacedBeforeCompletion)
  for (const fallback of FALLBACKS) await run(`fallback: ${fallback.mode}`, (check, entry) => fallsBack(check, entry, fallback))
  await run('relay settings', relaySettings)
  await run('no relay configured', missingRelay)
  await run('engine start fails as an engine fault', engineStartFailure)
  await run('responsive layouts', responsive)
  report.pass = true
} catch (error) {
  report.failure = error.message
  process.exitCode = 1
} finally {
  await browser.close()
  await writeReport('acquisition', report)
}
