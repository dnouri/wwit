// The CORS relay yt-dlp talks to from the browser. Web-standard Request/Response only, so the same
// handler serves Vite's dev and preview servers, the Node CLI, and a Cloudflare Worker.
//
// Protocol expected by yt-dlp's fetch request handler:
//   request   GET|HEAD|POST <relay>?url=<percent-encoded target>
//              X-Ytdlp-Headers: JSON object of the upstream request headers
//              X-Ytdlp-Key:    optional access key
//   response  always HTTP 200, the upstream body, and
//              X-Ytdlp-Status, X-Ytdlp-Reason, X-Ytdlp-Response-Headers (JSON [[name, value], ...]).
// Anything else is a relay-level failure: a non-200 status without X-Ytdlp-Status, which yt-dlp
// reports as "CORS proxy error <status>: <body>".

export const DEFAULT_ALLOWED_HOSTS = [
  'youtube.com',
  'youtu.be',
  'googlevideo.com',
  'ytimg.com',
  'googleusercontent.com',
  'youtubei.googleapis.com',
]

const EXPOSED_HEADERS = 'X-Ytdlp-Status, X-Ytdlp-Reason, X-Ytdlp-Response-Headers'
const ALLOWED_REQUEST_HEADERS = 'X-Ytdlp-Headers, X-Ytdlp-Key, Content-Type'
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
// Describes this hop, not the request yt-dlp wants to make.
const HOP_HEADERS = new Set(['accept-encoding', 'host', 'content-length', 'connection', 'transfer-encoding', 'keep-alive'])

const ascii = (text) => text.replace(/[\u0080-\uffff]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)

const plain = (status, body, headers) => new Response(body, {
  status,
  headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
})

async function keyMatches(provided, expected) {
  const left = new TextEncoder().encode(provided || '')
  const right = new TextEncoder().encode(expected)
  let difference = left.length ^ right.length
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    difference |= (left[index] || 0) ^ (right[index] || 0)
  }
  return difference === 0
}

// The runtime's fetch already decoded the body, so a stale Content-Length would make yt-dlp
// wait for bytes that never arrive.
function responseHeaderPairs(response) {
  const pairs = []
  const encoded = (response.headers.get('content-encoding') || 'identity').trim().toLowerCase() !== 'identity'
  for (const [name, value] of response.headers) {
    if (encoded && (name === 'content-length' || name === 'content-encoding')) continue
    if (name === 'set-cookie' && typeof response.headers.getSetCookie === 'function') continue
    pairs.push([name, value])
  }
  if (typeof response.headers.getSetCookie === 'function') {
    for (const cookie of response.headers.getSetCookie()) pairs.push(['set-cookie', cookie])
  }
  return pairs
}

export function createRelayHandler({ allowedOrigins = ['*'], accessKey, allowedHosts = DEFAULT_ALLOWED_HOSTS, fetchUpstream = fetch } = {}) {
  const wildcard = allowedOrigins.includes('*')

  function originAllowed(origin) {
    if (wildcard || !origin) return true
    return allowedOrigins.some((allowed) => allowed.endsWith(':*')
      ? origin === allowed.slice(0, -2) || origin.startsWith(allowed.slice(0, -1))
      : allowed === origin)
  }

  function cors(origin) {
    const headers = { Vary: 'Origin' }
    if (wildcard) headers['Access-Control-Allow-Origin'] = '*'
    else if (origin && originAllowed(origin)) headers['Access-Control-Allow-Origin'] = origin
    return headers
  }

  function hostAllowed(hostname) {
    return allowedHosts.some((allowed) => hostname === allowed || hostname.endsWith(`.${allowed}`))
  }

  return async function relay(request) {
    const origin = request.headers.get('Origin')
    const headers = cors(origin)

    if (request.method === 'OPTIONS') {
      if (!originAllowed(origin)) return plain(403, 'Origin not allowed', headers)
      // A public page that calls a relay on the visitor's own machine asks permission first; the answer permits it.
      const privateNetwork = request.headers.get('Access-Control-Request-Private-Network') === 'true'
      return new Response(null, {
        status: 204,
        headers: {
          ...headers,
          'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
          'Access-Control-Allow-Headers': ALLOWED_REQUEST_HEADERS,
          'Access-Control-Max-Age': '86400',
          ...(privateNetwork && { 'Access-Control-Allow-Private-Network': 'true' }),
        },
      })
    }
    if (!originAllowed(origin)) return plain(403, 'Origin not allowed', headers)
    if (accessKey && !(await keyMatches(request.headers.get('X-Ytdlp-Key'), accessKey))) {
      return plain(403, 'Missing or invalid access key', headers)
    }

    let target
    try {
      target = new URL(new URL(request.url).searchParams.get('url'))
    } catch {
      return plain(400, 'Missing or invalid target URL', headers)
    }
    if (target.protocol !== 'https:' && target.protocol !== 'http:') return plain(400, 'Unsupported target scheme', headers)
    if (!hostAllowed(target.hostname.toLowerCase())) return plain(403, 'Target host is not allowed', headers)

    let requested = {}
    const raw = request.headers.get('X-Ytdlp-Headers')
    if (raw) {
      try {
        requested = JSON.parse(raw)
      } catch {
        return plain(400, 'Invalid X-Ytdlp-Headers', headers)
      }
      if (!requested || typeof requested !== 'object' || Array.isArray(requested)) return plain(400, 'Invalid X-Ytdlp-Headers', headers)
    }
    const forward = new Headers()
    for (const [name, value] of Object.entries(requested)) {
      if (typeof value !== 'string' || !HEADER_NAME.test(name) || /[\r\n]/.test(value)) return plain(400, 'Invalid upstream header', headers)
      if (!HOP_HEADERS.has(name.toLowerCase())) forward.set(name, value)
    }

    const body = request.method === 'GET' || request.method === 'HEAD' ? null : await request.arrayBuffer()
    let upstream
    try {
      upstream = await fetchUpstream(target, {
        method: request.method,
        headers: forward,
        body: body?.byteLength ? body : null,
        redirect: 'manual',
      })
    } catch {
      return plain(502, 'Upstream request failed', headers)
    }

    return new Response(request.method === 'HEAD' || !upstream.body ? null : upstream.body, {
      status: 200,
      headers: {
        ...headers,
        'Access-Control-Expose-Headers': EXPOSED_HEADERS,
        'X-Ytdlp-Status': String(upstream.status),
        'X-Ytdlp-Reason': upstream.statusText,
        'X-Ytdlp-Response-Headers': ascii(JSON.stringify(responseHeaderPairs(upstream))),
      },
    })
  }
}
