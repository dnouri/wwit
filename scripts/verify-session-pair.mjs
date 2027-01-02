import { execFileSync } from 'node:child_process'
import { chmod, readFile, rm } from 'node:fs/promises'
import path from 'node:path'

// The check of a YouTube session, in a pair: a fresh export from a signed-in browser, loaded once and left out once,
// through a relay that admits this page. Both loads run in the same minutes, so YouTube's mood is the same for both.
//   node scripts/verify-session-pair.mjs [browser=brave]
// Needs the network, `yt-dlp` on this machine, and a wrangler login for the temporary relay.
const browser = process.argv[2] || 'brave'
const cookies = path.resolve('tmp/session-pair-cookies.txt')
const report = 'tmp/session-pair.json'
const relay = 'https://wwit-relay-check.wwit-worker.workers.dev'
const run = (env) => {
  try {
    execFileSync(process.execPath, ['scripts/verify-session.mjs'], { env: { ...process.env, ...env }, stdio: 'inherit' })
  } catch { /* the script records its own outcome and exits non-zero on a failure */ }
}
const wrangler = (args) => execFileSync('npx', ['wrangler@4', ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString()
const strip = (text) => text.replace(/\x1b\[[0-9;]*m/g, '')

await chmod(cookies, 0o600).catch(() => {})
execFileSync(process.execPath, ['scripts/export-session.mjs', cookies, browser], { stdio: 'inherit' })
const verdicts = {}
try {
  strip(wrangler(['deploy', '--name', 'wwit-relay-check', '--var', 'ALLOWED_ORIGINS:*', '--compatibility-date', '2026-01-01']))
  for (const session of ['loaded', 'none']) {
    const file = `tmp/session-pair-${session}.json`
    await rm(file, { force: true })
    run({ SESSION_FILE: cookies, SESSION_REPORT: file, RELAY_URL: relay, RELAY_LABEL: `pair-${session}`, SESSION: session === 'none' ? 'none' : 'file' })
    const entries = JSON.parse(await readFile(file, 'utf8'))
    const last = Array.isArray(entries) ? entries.at(-1) : entries
    verdicts[session] = { outcome: last.outcome ?? last.run?.outcome, pass: last.pass ?? last.run?.pass }
  }
} finally {
  strip(wrangler(['delete', '--name', 'wwit-relay-check']))
  await rm(cookies, { force: true })
}
const loaded = verdicts.loaded?.outcome?.buffer === true
const refused = verdicts.none?.outcome?.buffer !== true
const verdict = loaded && refused ? 'confirmed: the session passed where the control was refused' : loaded ? 'the session passed; the control also passed, so this run does not separate them' : 'the session did not pass'
await import('node:fs/promises').then(({ writeFile }) => writeFile(report, JSON.stringify({ at: new Date().toISOString(), browser, relay, verdicts, verdict }, null, 2)))
console.log(JSON.stringify({ loaded: verdicts.loaded?.outcome?.playback, control: verdicts.none?.outcome?.playback, verdict }))
