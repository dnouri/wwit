import { launchBrowser, outputDir, startPreview, writeReport, watchErrors } from './lib.mjs'
import { audioChecksSource, judgeAudioReport } from './audio-checks.mjs'

// Needs an existing dist: nothing is built here. Every engine that answers gets the same page and the same checks.
const preview = await startPreview()
let failed = false
try {
  const browser = await launchBrowser()
  const engine = (process.env.BROWSER || 'chromium').toLowerCase()
  try {
    const page = await browser.newPage()
    const errors = watchErrors(page)
    await page.goto(`${preview.target}/audio-checks.html`, { waitUntil: 'load', timeout: 30000 })
    const report = await page.evaluate(audioChecksSource)
    const judged = judgeAudioReport(report)
    const artifact = `${outputDir}/audio-${engine}.json`
    await writeReport(`audio-${engine}`, { engine, browser: browser.version(), ok: judged.ok, failures: judged.failures, summary: judged.summary, errors, report })
    for (const failure of judged.failures) console.error(`${engine}: ${failure}`)
    for (const error of errors) console.error(`${engine}: ${error}`)
    if (!judged.ok || errors.length) failed = true
    console.log(`${engine}: audio checks ${judged.ok && !errors.length ? 'passed' : 'failed'}; report at ${artifact}`)
  } finally {
    await browser.close()
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  failed = true
} finally {
  await preview.stop()
}
if (failed) process.exitCode = 1
