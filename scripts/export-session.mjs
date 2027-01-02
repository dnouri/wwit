import { execFileSync } from 'node:child_process'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

// Exports the YouTube cookies of a signed-in browser to a Netscape cookies.txt, the way yt-dlp reads them.
// Usage: node scripts/export-session.mjs <output> [browser=brave]. The file is readable by its owner only.
const output = path.resolve(process.argv[2] || 'tmp/session-cookies.txt')
const browser = process.argv[3] || 'brave'
const work = await mkdtemp(path.join(tmpdir(), 'wwit-session-'))
try {
  const everything = path.join(work, 'all.txt')
  // The target only makes yt-dlp load the browser's jar and save it; its own verdict about the page does not matter.
  try {
    execFileSync('yt-dlp', ['--cookies-from-browser', browser, '--cookies', everything, '--no-warnings', '--simulate', 'https://example.com/'], { stdio: ['ignore', 'ignore', 'pipe'] })
  } catch {
    if (!(await readFile(everything, 'utf8').catch(() => '')).includes('youtube.com')) throw new Error(`${browser} did not hand over any cookies for youtube.com.`)
  }
  const lines = (await readFile(everything, 'utf8')).split('\n').filter((line) => line && !line.startsWith('#') && line.split('\t').length >= 7)
  const youtube = lines.filter((line) => { const domain = line.split('\t')[0].replace(/^\.+/, ''); return domain === 'youtube.com' || domain.endsWith('.youtube.com') })
  const names = [...new Set(youtube.map((line) => line.split('\t')[5]))]
  await writeFile(output, `# Netscape HTTP Cookie File\n${youtube.join('\n')}\n`, { mode: 0o600 })
  await chmod(output, 0o600)
  const signedIn = names.includes('LOGIN_INFO') && names.some((name) => ['SAPISID', '__Secure-3PAPISID', '__Secure-1PAPISID'].includes(name))
  console.log(`${output}: ${youtube.length} cookies for youtube.com from ${browser}, signed in: ${signedIn}`)
  if (!signedIn) process.exitCode = 2
} finally {
  await rm(work, { recursive: true, force: true })
}
