import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'

// A static server for a website folder that behaves like the Netlify configuration the site ships, including the
// rewrite of /ytdlp-proxy to the relay function when the website has one:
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

// Netlify's configuration rewrites /ytdlp-proxy to the function that runs the relay.
const functionEntry = path.join(root, 'netlify', 'functions', 'wwit-relay', 'index.mjs')
const bodyOf = (request) => new Promise((resolve) => { const chunks = []; request.on('data', (c) => chunks.push(c)); request.on('end', () => resolve(Buffer.concat(chunks))) })

const server = createServer(async (request, response) => {
  const pathname = decodeURIComponent(new URL(request.url, 'http://x').pathname)
  if (pathname === '/ytdlp-proxy' && (await stat(functionEntry).catch(() => null))) {
    const { default: handler } = await import(functionEntry)
    const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : await bodyOf(request)
    const answered = await handler(new Request(`http://127.0.0.1:${port}${request.url}`, { method: request.method, headers: request.headers, body }))
    response.writeHead(answered.status, Object.fromEntries(answered.headers))
    response.end(Buffer.from(await answered.arrayBuffer()))
    return
  }
  const target = path.join(root, pathname)
  const directory = (await stat(target).catch(() => null))?.isDirectory()
  // Netlify sends a directory to its path with a trailing slash, and serves its index.html there.
  if (directory && !pathname.endsWith('/')) {
    // Netlify keeps the query string on that redirect.
    response.writeHead(301, { Location: `${pathname}/${new URL(request.url, 'http://x').search}` })
    return response.end()
  }
  const file = directory ? path.join(target, 'index.html') : target
  let body
  let type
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
  if (pathname.startsWith('/files/wwit/assets/')) headers['Cache-Control'] = 'public, max-age=31536000, immutable'
  if (pathname.startsWith('/files/wwit/pyodide/')) headers['Cache-Control'] = 'public, max-age=86400'
  response.writeHead(200, headers)
  response.end(body)
})
server.listen(port, '127.0.0.1', () => console.log(`Serving ${root} like the Netlify configuration at http://127.0.0.1:${port}`))
