import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import path from 'node:path'

// Copies the production build to a directory that a static host serves, such as a folder inside a
// website repository. `npm run deploy:static -- <target>` builds first; SKIP_BUILD=1 copies dist/ as it is.
// With `--functions <dir> --origin <https://site>` it also writes the relay as a Netlify function, so the
// site serves its own relay. Build with VITE_YTDLP_PROXY_URL pointing at the site's relay path to use it.
const [target, ...flags] = process.argv.slice(2)
if (!target) {
  console.error('Usage: npm run deploy:static -- <target directory> [--functions <dir> --origin <https://site>]')
  process.exit(2)
}
const option = (name) => { const index = flags.indexOf(name); return index < 0 ? undefined : flags[index + 1] }
const functionsDir = option('--functions')
const siteOrigin = option('--origin')
const loopback = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/
if ((functionsDir || siteOrigin) && !(functionsDir && siteOrigin && /^https?:\/\/[^/]+$/.test(siteOrigin) && (siteOrigin.startsWith('https://') || loopback.test(siteOrigin.slice(7))))) {
  console.error('Pass both --functions <dir> and --origin <https://site>, the origin without a path. http:// is accepted only for this machine.')
  process.exit(2)
}
const relayPath = '/ytdlp-proxy'
const source = path.resolve('dist')
const destination = path.resolve(target)

async function filesUnder(directory, prefix = '') {
  const entries = await readdir(directory, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const relative = path.join(prefix, entry.name)
    if (entry.isDirectory()) files.push(...await filesUnder(path.join(directory, entry.name), relative))
    else files.push(relative)
  }
  return files
}

if (process.env.SKIP_BUILD !== '1') execFileSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build'], { stdio: 'inherit' })
if (!(await stat(path.join(source, 'index.html'))).isFile()) throw new Error('dist/index.html is missing; run the build first.')

// A wrong target would otherwise lose its files, so the folder must be new, empty, or a previous release.
await mkdir(destination, { recursive: true })
const existing = await filesUnder(destination)
const release = path.join(destination, 'release.json')
const unrelated = existing.length && !(await stat(release).catch(() => null)) && !existing.includes('index.html')
if (unrelated) throw new Error(`${destination} holds files that are not a WWIT release; empty it or choose another folder.`)

const built = await filesUnder(source)
const sizes = Object.fromEntries(await Promise.all(built.map(async (file) => [path.normalize(file), (await stat(path.join(source, file))).size])))
const keep = new Set([...built.map((file) => path.normalize(file)), 'release.json'])
let removed = 0
for (const file of existing) {
  if (!keep.has(path.normalize(file))) { await rm(path.join(destination, file)); removed += 1 }
}
for (const file of built) {
  await mkdir(path.dirname(path.join(destination, file)), { recursive: true })
  await cp(path.join(source, file), path.join(destination, file))
}

const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const dirty = execFileSync('git', ['status', '--porcelain', '--', 'src', 'index.html', 'vite.config.ts', 'public', 'package.json', 'package-lock.json'], { encoding: 'utf8' }).trim().length > 0
const html = await readFile(path.join(destination, 'index.html'), 'utf8')
const entry = html.match(/assets\/index-[\w-]+\.js/)?.[0]
// The file list lets a deployment check prove that every file of the release arrived with its full size.
if (functionsDir) {
  const folder = path.resolve(functionsDir, 'wwit-relay')
  await mkdir(folder, { recursive: true })
  // The handler is copied, not imported, because the website repository does not contain the WWIT checkout.
  await cp('server/relay.mjs', path.join(folder, 'relay.mjs'))
  await writeFile(path.join(folder, 'index.mjs'), `// Written by \`npm run deploy:static\` in the WWIT repository. The relay runs on the website's own host, so a
// visitor needs no relay of their own. Only pages of this site may call it.
import { createRelayHandler } from './relay.mjs'

const relay = createRelayHandler({ allowedOrigins: [${JSON.stringify(siteOrigin)}] })

export default (request) => relay(request)
`)
}
await writeFile(release, JSON.stringify({ name: 'WWIT', source: 'https://github.com/dnouri/wwit', commit: sha, dirty, builtAt: new Date().toISOString(), entry, relay: siteOrigin ? `${siteOrigin}${relayPath}` : null, files: sizes }, null, 2) + '\n')
console.log(`Deployed ${built.length} files to ${destination} from commit ${sha}${dirty ? ' with uncommitted changes' : ''}. Removed ${removed} stale files.`)
