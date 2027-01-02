import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'
import { startPreview, watchErrors } from './lib.mjs'

// The extension path with a real session: a fresh export from the signed-in browser is placed into a test
// browser as youtube.com cookies, the unpacked connector reads them, the page takes them, and the seeded
// video loads through a relay that admits this page. The control is the same page with the session removed.
// Needs the network, `yt-dlp`, a wrangler login, and the connector checkout next to this one. Not part of npm test.
const connector = process.env.CONNECTOR_DIR ? path.resolve(process.env.CONNECTOR_DIR) : fileURLToPath(new URL('../../../wwit-connector/', import.meta.url))
const relay = 'https://wwit-relay-check.wwit-worker.workers.dev'
const profile = await mkdtemp(path.join(tmpdir(), 'wwit-connector-profile-'))
const report = { at: new Date().toISOString(), relay, runs: {} }
const wrangler = (args) => execFileSync('npx', ['wrangler@4', ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString()
const strip = (text) => text.replace(/\x1b\[[0-9;]*m/g, '')

try {
  execFileSync(process.execPath, ['scripts/export-session.mjs', 'tmp/connector-live-cookies.txt', 'brave'], { stdio: 'inherit' })
  const lines = (await readFile('tmp/connector-live-cookies.txt', 'utf8')).split('\n').filter((line) => line && !line.startsWith('#'))
  strip(wrangler(['deploy', '--name', 'wwit-relay-check', '--var', 'ALLOWED_ORIGINS:*', '--compatibility-date', '2026-01-01']))
  const context = await chromium.launchPersistentContext(profile, { channel: 'chromium', headless: true, viewport: { width: 1440, height: 1000 }, args: ['--no-sandbox', `--disable-extensions-except=${connector}`, `--load-extension=${connector}`] })
  // The worker sleeps until a message wakes it, so its absence now says nothing.
  const cdp = await context.newCDPSession(await context.newPage())
  for (const line of lines) {
    const [domain, , cookiePath, secure, , name, value] = line.split('\t')
    await cdp.send('Network.setCookie', { name, value, domain, path: cookiePath || '/', secure: secure === 'TRUE', httpOnly: true })
  }
  const preview = await startPreview()
  const page = await context.newPage()
  const errors = watchErrors(page)
  for (const run of ['with-extension-session', 'without-session']) {
    await page.goto(`${preview.target}?verify=1`)
    await page.getByRole('button', { name: 'TRY DEMO SET', exact: true }).waitFor()
    await page.locator('.queue-nav-button').click()
    await page.locator('.relay-strip button').click()
    const dialog = page.getByRole('dialog', { name: 'YouTube relay' })
    await dialog.waitFor()
    await dialog.getByLabel('RELAY ADDRESS').fill(relay)
    await dialog.getByRole('button', { name: 'SAVE', exact: true }).click().catch(() => {})
    if (run === 'with-extension-session') {
      // Saving the relay closed the queue drawer, so it is opened again first.
      await page.locator('.queue-nav-button').click()
      await page.locator('.relay-strip button').click()
      await dialog.waitFor()
      const useButton = dialog.getByRole('button', { name: 'USE THE EXTENSION', exact: true })
      // The dialog asks the connector whether it is there before it offers the button.
      await useButton.waitFor({ timeout: 10000 }).catch(() => {})
      if (!(await useButton.count())) {
        const probe = await page.evaluate(async () => {
          const has = typeof chrome !== 'undefined' && typeof chrome.runtime?.sendMessage === 'function'
          if (!has) return { has }
          try {
            const answer = await Promise.race([chrome.runtime.sendMessage('lhfelmdphhnkccdngmoloagcmpndiool', { type: 'wwit-youtube-cookies', version: 1 }), new Promise((resolve) => setTimeout(() => resolve('timeout'), 8000))])
            return { has, answer: typeof answer === 'string' ? answer : JSON.stringify(answer).slice(0, 160) }
          } catch (error) { return { has, error: String(error.message).slice(0, 160) } }
        })
        report.runs[run] = { outcome: 'the connector was not found by the page', probe, extensionLine: await dialog.locator('.relay-extension').textContent().catch(() => null) }
        continue
      }
      await useButton.click()
      await page.waitForTimeout(500)
      const status = await dialog.locator('.session-status, .relay-status').first().textContent().catch(() => null)
      report.runs[run] = { status }
    }
    await page.keyboard.press('Escape')
    await page.locator('.queue-nav-button').click()
    await page.getByRole('button', { name: 'Load The World Is Yours on deck B', exact: true }).click()
    let deck
    for (let i = 0; i < 120; i += 1) { deck = await page.evaluate(() => window.__wwitTest().b); if (deck.playback === 'buffer' || (deck.playback === 'embed' && !deck.progress)) break; await page.waitForTimeout(1000) }
    const reading = await page.evaluate(() => window.__wwitTest())
    report.runs[run] = { ...report.runs[run], playback: deck.playback, title: deck.title, seconds: deck.duration, session: reading.session }
    if (deck.playback === 'buffer') { await page.locator('.deck-b .play-button').click(); await page.waitForTimeout(1200); report.runs[run].level = await page.evaluate(() => window.__wwitTest().b.level) }
    if (run === 'with-extension-session') { await page.locator('.queue-nav-button').click(); await page.locator('.relay-strip button').click(); await dialog.waitFor(); await dialog.getByRole('button', { name: 'REMOVE', exact: true }).click(); await page.keyboard.press('Escape') }
  }
  report.browserErrors = errors
  await preview.stop()
  await context.close()
} finally {
  strip(wrangler(['delete', '--name', 'wwit-relay-check']))
  await rm(profile, { recursive: true, force: true })
  await rm('tmp/connector-live-cookies.txt', { force: true })
}
await import('node:fs/promises').then(({ writeFile }) => writeFile('tmp/connector-live.json', JSON.stringify(report, null, 2)))
console.log(JSON.stringify(report, null, 1))
