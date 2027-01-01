import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import path from 'node:path'

// Copies the production build to a directory that a static host serves, such as a folder inside a
// website repository. `npm run deploy:static -- <target>` builds first; SKIP_BUILD=1 copies dist/ as it is.
const target = process.argv[2]
if (!target) {
  console.error('Usage: npm run deploy:static -- <target directory>')
  process.exit(2)
}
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
await writeFile(release, JSON.stringify({ name: 'WWIT', source: 'https://github.com/dnouri/wwit', commit: sha, dirty, builtAt: new Date().toISOString(), entry, files: sizes }, null, 2) + '\n')
console.log(`Deployed ${built.length} files to ${destination} from commit ${sha}${dirty ? ' with uncommitted changes' : ''}. Removed ${removed} stale files.`)
