import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const FIREFOX = process.env.FIREFOX_PATH || '/usr/bin/firefox'
const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

function openSocket(url, timeoutMs = 1000) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url)
    let settled = false
    const finish = (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) {
        try { socket.close() } catch { /* already closed */ }
        reject(error)
      } else {
        resolve(socket)
      }
    }
    const timer = setTimeout(() => finish(new Error(`Timed out connecting to ${url}`)), timeoutMs)
    socket.addEventListener('open', () => finish(), { once: true })
    socket.addEventListener('error', () => finish(new Error(`Could not connect to ${url}`)), { once: true })
    socket.addEventListener('close', () => finish(new Error(`Socket closed before opening ${url}`)), { once: true })
  })
}

function deserialize(value) {
  if (!value || typeof value !== 'object') return value
  switch (value.type) {
    case 'undefined': return undefined
    case 'null': return null
    case 'string':
    case 'boolean':
    case 'number': return value.value
    case 'bigint': return BigInt(value.value)
    case 'array':
    case 'set': return (value.value || []).map(deserialize)
    case 'object':
    case 'map': {
      const result = {}
      for (const pair of value.value || []) {
        const [key, entry] = Array.isArray(pair) ? pair : [pair.key, pair.value]
        result[key] = deserialize(entry)
      }
      return result
    }
    default: return value.value
  }
}

function describeException(details) {
  const exception = details.exception ? deserialize(details.exception) : undefined
  const detail = exception && typeof exception === 'object' && typeof exception.message === 'string' ? exception.message : details.text
  return [detail || 'Script threw', details.lineNumber !== undefined ? `line ${details.lineNumber}:${details.columnNumber}` : ''].filter(Boolean).join(' ')
}

/**
 * Starts the system Firefox with WebDriver BiDi on a free loopback port and opens a session.
 * The returned client owns the browser process and its temporary profile.
 */
export async function launchFirefox() {
  const profile = await mkdtemp(join(tmpdir(), 'wwit-firefox-'))
  const port = await freePort()
  let output = ''
  const child = spawn(FIREFOX, [
    '-no-remote',
    '-headless',
    '--remote-debugging-port', String(port),
    '--remote-allow-hosts', '127.0.0.1',
    '--remote-allow-origins', 'http://127.0.0.1',
    '-profile', profile,
  ], { stdio: ['ignore', 'pipe', 'pipe'] })
  const capture = (chunk) => { output = `${output}${chunk}`.slice(-8000) }
  child.stdout.on('data', capture)
  child.stderr.on('data', capture)
  const exited = new Promise((resolve) => { child.once('exit', resolve) })

  let socket
  let nextId = 1
  const pending = new Map()
  const errors = []
  let context
  let realm
  let sessionId
  let capabilities = {}
  let closing

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    if (!socket || socket.readyState !== WebSocket.OPEN) return reject(new Error(`BiDi socket is not open (${method})`))
    const id = nextId++
    const timer = setTimeout(() => {
      if (!pending.has(id)) return
      pending.delete(id)
      reject(new Error(`BiDi command ${method} timed out`))
    }, 60000)
    pending.set(id, {
      resolve: (value) => { clearTimeout(timer); resolve(value) },
      reject: (error) => { clearTimeout(timer); reject(error) },
    })
    socket.send(JSON.stringify({ id, method, params }))
  })

  const handleEvent = (message) => {
    const { method, params } = message
    if (method === 'log.entryAdded') {
      const entry = params.entry || {}
      if (entry.level !== 'error') return
      errors.push(`${entry.type === 'javascript' ? 'pageerror' : 'console'} ${entry.text}`)
    } else if (method === 'network.responseCompleted') {
      const status = params.response?.status
      if (status >= 400) errors.push(`${status} ${params.response?.url || params.request?.url || ''}`)
    } else if (method === 'network.fetchError') {
      const url = params.request?.url || ''
      errors.push(`${params.errorText || 'network error'} ${url}`)
    }
  }

  const cleanup = async () => {
    if (socket && socket.readyState === WebSocket.OPEN && sessionId) {
      await Promise.race([send('session.end').catch(() => {}), delay(1500)])
    }
    try { socket?.close() } catch { /* already closed */ }
    if (child.exitCode === null && child.signalCode === null) {
      const killed = new Promise((resolve) => {
        const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch { /* gone */ } resolve() }, 3000)
        child.once('exit', () => { clearTimeout(timer); resolve() })
        try { child.kill('SIGTERM') } catch { clearTimeout(timer); resolve() }
      })
      await killed
    }
    await rm(profile, { recursive: true, force: true }).catch(() => {})
  }

  try {
    const url = `ws://127.0.0.1:${port}/session`
    const deadline = Date.now() + 30000
    let lastError = null
    while (!socket) {
      if (child.exitCode !== null) throw new Error(`Firefox exited before listening (${child.exitCode}).\n${output}`)
      if (Date.now() >= deadline) throw new Error(`Firefox did not listen on ${url}: ${lastError?.message || 'no connection'}\n${output}`)
      try {
        socket = await openSocket(url)
      } catch (error) {
        lastError = error
        await delay(250)
      }
    }

    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data)
      if (message.id !== undefined) {
        const waiter = pending.get(message.id)
        if (!waiter) return
        pending.delete(message.id)
        if (message.type === 'success') waiter.resolve(message.result)
        else waiter.reject(new Error(`${message.error || 'BiDi error'}: ${message.message || 'unknown error'}`))
      } else if (message.type === 'event') {
        handleEvent(message)
      }
    })
    socket.addEventListener('close', () => {
      for (const waiter of pending.values()) waiter.reject(new Error('BiDi socket closed'))
      pending.clear()
    })

    const session = await send('session.new', { capabilities: {} })
    sessionId = session.sessionId
    capabilities = session.capabilities || {}
    await send('session.subscribe', { events: ['log.entryAdded', 'network.responseCompleted', 'network.fetchError'] })

    const refreshContext = async () => {
      const tree = await send('browsingContext.getTree', {})
      const top = (tree.contexts || []).find((candidate) => !candidate.parent) || tree.contexts?.[0]
      if (!top) throw new Error('Firefox returned no top-level browsing context')
      context = top.context
      realm = top.realm
      if (!realm) {
        // Firefox 153 omits the realm from getTree, but script.evaluate reports it for a context target.
        const probe = await send('script.evaluate', { expression: 'null', awaitPromise: true, target: { context }, resultOwnership: 'none' })
        realm = probe.realm
      }
      if (!realm) throw new Error('Firefox returned no realm for the top-level browsing context')
      return top
    }
    await refreshContext()

    const evaluate = async (expression) => {
      const evaluateOnce = () => send('script.evaluate', {
        expression,
        awaitPromise: true,
        target: { realm },
        resultOwnership: 'none',
        serializationOptions: { maxObjectDepth: null, maxDomDepth: 0 },
      })
      let response
      try {
        response = await evaluateOnce()
      } catch (error) {
        if (!/no such realm|stale|discarded|not found/i.test(error.message)) throw error
        await refreshContext()
        response = await evaluateOnce()
      }
      if (response.exceptionDetails) throw new Error(describeException(response.exceptionDetails))
      return deserialize(response.result)
    }

    const navigate = async (url) => {
      const result = await send('browsingContext.navigate', { context, url, wait: 'complete' })
      await refreshContext()
      return result
    }

    const setViewport = (width, height) => send('browsingContext.setViewport', {
      context,
      viewport: { width, height },
      devicePixelRatio: 1,
    })

    // A scripted element.click() is not a user gesture, and Firefox keeps AudioContext suspended without one.
    const click = async (selector) => {
      const point = await evaluate(`(() => {
        const element = document.querySelector(${JSON.stringify(selector)})
        if (!element) return null
        element.scrollIntoView({ block: 'center', inline: 'center' })
        const rect = element.getBoundingClientRect()
        return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2), width: rect.width, height: rect.height }
      })()`)
      if (!point || point.width <= 0 || point.height <= 0) throw new Error(`Cannot click missing or hidden element: ${selector}`)
      await send('input.performActions', {
        context,
        actions: [{
          type: 'pointer',
          id: 'mouse',
          parameters: { pointerType: 'mouse' },
          actions: [
            { type: 'pointerMove', x: point.x, y: point.y, duration: 0, origin: 'viewport' },
            { type: 'pointerDown', button: 0 },
            { type: 'pointerUp', button: 0 },
          ],
        }],
      })
      return point
    }

    const screenshot = async (path) => {
      const { data } = await send('browsingContext.captureScreenshot', { context })
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, Buffer.from(data, 'base64'))
      return path
    }

    const close = () => {
      if (!closing) closing = cleanup()
      return closing
    }

    return {
      capabilities,
      errors,
      evaluate,
      navigate,
      setViewport,
      click,
      screenshot,
      close,
    }
  } catch (error) {
    if (socket) {
      try { socket.close() } catch { /* already closed */ }
    }
    if (child.exitCode === null && child.signalCode === null) {
      const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch { /* gone */ } }, 3000)
      child.once('exit', () => clearTimeout(timer))
      try { child.kill('SIGTERM') } catch { /* gone */ }
      await Promise.race([exited, delay(3000)])
      clearTimeout(timer)
    }
    await rm(profile, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}
