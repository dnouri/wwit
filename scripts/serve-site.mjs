import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'

// A static server for a website folder that behaves like the Netlify configuration the site ships:
// it answers any path without a file with the site's index.html at status 200, sends the headers the
// configuration sets for WWIT, and gives scripts, manifests, and WebAssembly their Netlify types.
// Usage: node scripts/serve-site.mjs <website root> [port]
const root = path.resolve(process.argv[2] || '.')
const port = Number(process.argv[3] || 4398)
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm', '.bin': 'application/octet-stream', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8',
}

const server = createServer(async (request, response) => {
  const pathname = decodeURIComponent(new URL(request.url, 'http://x').pathname)
  const file = path.join(root, pathname)
  let body
  let type
  let status = 200
  try {
    if (!(await stat(file)).isFile()) throw new Error('not a file')
    body = await readFile(file)
    type = TYPES[path.extname(file)] || 'application/octet-stream'
  } catch {
    // The Netlify configuration rewrites every path without a file to the site's index.html.
    body = await readFile(path.join(root, 'index.html'))
    type = TYPES['.html']
  }
  const headers = {
    'Access-Control-Allow-Origin': '*',
    'Content-Type': type,
    'Cache-Control': 'public, max-age=0, must-revalidate',
  }
  if (pathname.endsWith('/files/wwit/manifest.webmanifest')) headers['Content-Type'] = 'application/manifest+json'
  if (/\/files\/wwit\/assets\/[\w.-]+-[A-Za-z0-9_-]+\.(js|css|bin)$/.test(pathname) || /\/files\/wwit\/icons\/.*\.png$/.test(pathname)) {
    headers['Cache-Control'] = 'public, max-age=31536000, immutable'
  }
  response.writeHead(status, headers)
  response.end(body)
})
server.listen(port, '127.0.0.1', () => console.log(`Serving ${root} like the Netlify configuration at http://127.0.0.1:${port}`))
