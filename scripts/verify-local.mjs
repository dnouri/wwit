import { runScript, startPreview } from './lib.mjs'

// Builds are checked against a local production preview, which also serves the relay the browser checks use.
const preview = await startPreview()
let failed = false
try {
  for (const script of ['scripts/verify-ui.mjs', 'scripts/verify-drag.mjs', 'scripts/verify-relay.mjs', 'scripts/verify-acquisition.mjs', 'scripts/verify-playback.mjs']) {
    if (!(await runScript(script, preview.target))) failed = true
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  failed = true
} finally {
  await preview.stop()
}
if (failed) process.exitCode = 1
