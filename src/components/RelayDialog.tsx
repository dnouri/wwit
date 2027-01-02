import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, LoaderCircle, X } from 'lucide-react'
import { isLoopbackHost, probeRelay, readRelayConfig, readSavedRelayConfig, saveRelayConfig, validateRelayText } from '@/audio/relayConfig'
import { connectorAvailable, requestConnectorCookies } from '@/audio/youtubeConnector'
import { parseYouTubeSession, readYouTubeSession, sessionSummary } from '@/audio/youtubeSession'
import type { YouTubeSession } from '@/audio/types'
import { useDialogFocus } from './useDialogFocus'

interface Props {
  open: boolean
  onClose: () => void
  onSaved: () => void
  onSession: (session: YouTubeSession | null) => void
  notify: (text: string, kind?: 'info' | 'warning') => void
}

type Status = { kind: 'idle' | 'testing' | 'ok' | 'error'; text: string }
type SessionStatus = { kind: 'empty' | 'ok' | 'warn' | 'error'; text: string }

// The status line of the active session, read again each time the dialog opens. It names the file or the
// extension and counts the cookies; a cookie value never reaches the interface.
function storedSessionStatus(): SessionStatus {
  const session = readYouTubeSession()
  if (!session) return { kind: 'empty', text: 'No session loaded.' }
  const { signedIn, count } = sessionSummary(session)
  const from = session.source === 'extension' ? 'the browser extension' : session.name
  // The connector could not be reached before the last load, so the job used the earlier answer.
  const stale = session.stale ? '. The extension could not be reached before the last load, so this is the session from the time it was used.' : ''
  return {
    kind: signedIn ? 'ok' : 'warn',
    text: signedIn
      ? `Session from ${from}, ${count} cookies, signed in${stale}`
      : `Session from ${from}, ${count} cookies, not signed in: this ${session.source === 'extension' ? 'browser' : 'file'} has no YouTube login, so YouTube may still ask you to sign in.${stale}`,
  }
}

// The one sentence that tells a visitor without the connector how to get it. Its link is left for the
// coordinator to fill in once the extension's repository exists.
const CONNECTOR_INSTALL_STEPS = 'Install the WWIT Connector from https://github.com/dnouri/wwit-connector/releases, then reload this page.' 

function RelayForm({ onClose, onSaved, onSession, notify }: Pick<Props, 'onClose' | 'onSaved' | 'onSession' | 'notify'>) {
  const panel = useRef<HTMLElement>(null)
  useDialogFocus(true, onClose, panel)
  const effective = readRelayConfig()
  const [url, setUrl] = useState(effective?.url ?? '')
  const [key, setKey] = useState(effective?.key ?? '')
  const [stored, setStored] = useState(() => Boolean(readSavedRelayConfig()))
  const [status, setStatus] = useState<Status>({ kind: 'idle', text: stored ? 'Saved in this browser.' : 'Not saved yet.' })
  const [sessionStatus, setSessionStatus] = useState<SessionStatus>(storedSessionStatus)
  const [dragging, setDragging] = useState(false)
  // null while the page is still asking whether the connector is installed.
  const [connector, setConnector] = useState<boolean | null>(null)
  const [usingExtension, setUsingExtension] = useState(false)
  const probe = useRef<AbortController | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const dragDepth = useRef(0)

  useEffect(() => {
    let current = true
    // Any answer from the connector proves it is installed, so the dialog can offer it.
    void connectorAvailable().then((available) => { if (current) setConnector(available) })
    return () => { current = false }
  }, [])

  useEffect(() => () => probe.current?.abort(), [])

  const validated = () => {
    const result = validateRelayText(url, key)
    if (!result.ok) setStatus({ kind: 'error', text: result.message })
    return result.ok ? result.config : null
  }

  const test = async () => {
    const config = validated()
    if (!config) return
    probe.current?.abort()
    const controller = new AbortController()
    probe.current = controller
    setStatus({ kind: 'testing', text: 'Contacting YouTube through the relay…' })
    const verdict = await probeRelay(config, controller.signal)
    if (controller.signal.aborted) return
    setStatus(verdict.ok ? { kind: 'ok', text: 'Relay reachable. YouTube answered.' } : { kind: 'error', text: verdict.message })
  }

  const save = () => {
    const config = validated()
    if (!config) return
    const persisted = saveRelayConfig(config)
    onSaved()
    if (!persisted) notify('Relay kept for this session only.', 'warning')
    onClose()
  }

  const clear = () => {
    probe.current?.abort()
    saveRelayConfig(null)
    const next = readRelayConfig()
    setUrl(next?.url ?? '')
    setKey(next?.key ?? '')
    setStored(false)
    setStatus({ kind: 'idle', text: 'Saved relay removed. The default for this page is shown.' })
    onSaved()
  }

  // One cookies.txt per session. The text is read, judged, and handed on; it is not kept in the dialog.
  const loadCookies = async (file: File | undefined) => {
    if (!file) return
    if (!/\.txt$/i.test(file.name)) {
      setSessionStatus({ kind: 'error', text: 'Load a cookies.txt file.' })
      return
    }
    const result = parseYouTubeSession(await file.text(), file.name)
    if (!result.ok) {
      setSessionStatus({ kind: 'error', text: result.message })
      return
    }
    onSession(result.session)
    setSessionStatus(storedSessionStatus())
  }

  // The visitor chooses the extension; the page then asks it for the browser's cookies and adopts the answer.
  const adoptExtension = async () => {
    setUsingExtension(true)
    const result = await requestConnectorCookies()
    if (!result.ok) setSessionStatus({ kind: 'error', text: result.message })
    else {
      onSession(result.session)
      setSessionStatus(storedSessionStatus())
    }
    setUsingExtension(false)
  }

  const removeSession = () => {
    onSession(null)
    setSessionStatus({ kind: 'empty', text: 'Session removed. YouTube is asked anonymously again.' })
    fileInput.current?.focus()
  }

  const hasSession = sessionStatus.kind === 'ok' || sessionStatus.kind === 'warn'

  return (
    <div className="dialog-backdrop is-relay" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <section ref={panel} className="relay-dialog" role="dialog" aria-modal="true" aria-labelledby="relay-title">
        <div className="relay-drag-handle" aria-hidden="true" />
        <header>
          <div><span>YOUTUBE AUDIO</span><h2 id="relay-title">Audio relay</h2></div>
          <button onClick={onClose} aria-label="Close relay settings"><X size={21} /></button>
        </header>
        <div className="relay-body">
          <p className="relay-lede">WWIT runs yt-dlp inside this browser. A relay forwards its requests to YouTube. Local files never touch it, and whoever runs the relay can see which videos you load.</p>
          <label className="relay-field">RELAY ADDRESS
            <input data-autofocus value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://party.example/ytdlp-proxy" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
          </label>
          <label className="relay-field">ACCESS KEY <small>OPTIONAL</small>
            <input type="password" value={key} onChange={(event) => setKey(event.target.value)} autoComplete="off" placeholder="Only if your relay asks for one" />
          </label>
          <p className="relay-hint">
            {isLoopbackHost(location.hostname)
              ? <>This machine serves one under <code>npm run dev</code> and <code>npm run preview</code>. A hosted site needs its own.</>
              : <>Run <code>npm run relay</code> on a machine you trust, or deploy <code>server/worker.mjs</code>, then enter its address.</>}
          </p>
          <p className={`relay-status is-${status.kind}`} role={status.kind === 'error' ? 'alert' : 'status'}>
            {status.kind === 'testing' && <LoaderCircle size={13} className="spin" />}
            {status.kind === 'error' && <AlertTriangle size={15} aria-hidden="true" />}
            <span>{status.text}</span>
          </p>
          <div className="relay-actions">
            {stored && <button className="relay-clear" onClick={clear}>CLEAR</button>}
            <button className="relay-test" onClick={() => void test()} disabled={status.kind === 'testing' || !url.trim()}>TEST RELAY</button>
            <button className="relay-save" onClick={save} disabled={!url.trim()}>SAVE</button>
          </div>

          <section
            className={`relay-session${dragging ? ' is-dragging' : ''}`}
            aria-labelledby="relay-session-title"
            onDragEnter={(event) => { event.preventDefault(); dragDepth.current += 1; setDragging(true) }}
            onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'copy' }}
            onDragLeave={() => { dragDepth.current = Math.max(0, dragDepth.current - 1); if (dragDepth.current === 0) setDragging(false) }}
            onDrop={(event) => {
              event.preventDefault()
              dragDepth.current = 0
              setDragging(false)
              void loadCookies(event.dataTransfer.files[0])
            }}
          >
            <h3 id="relay-session-title" className="relay-session-title">YOUTUBE SESSION</h3>
            <p className="relay-hint relay-session-help">YouTube asks some networks to sign in. Use the WWIT Connector if it is installed, or export the cookies of a signed-in YouTube window as cookies.txt and load them here. The cookies travel through your relay, and whoever runs the relay can use your YouTube session. Remove them when you are done.</p>
            <div className="relay-extension" data-installed={connector === null ? 'unknown' : connector}>
              <span className="relay-extension-label">BROWSER EXTENSION</span>
              {connector === null && <span className="relay-hint">Checking for the WWIT Connector…</span>}
              {connector === false && <span className="relay-hint">{CONNECTOR_INSTALL_STEPS}</span>}
              {connector === true && (
                <button className="relay-extension-use" onClick={() => void adoptExtension()} disabled={usingExtension}>
                  {usingExtension ? 'ASKING…' : 'USE THE EXTENSION'}
                </button>
              )}
            </div>
            <div className="relay-session-actions">
              <label className="relay-file">LOAD COOKIES.TXT
                <input ref={fileInput} type="file" accept=".txt" aria-label="Load cookies.txt" onChange={(event) => { void loadCookies(event.target.files?.[0]); event.target.value = '' }} />
              </label>
              {hasSession && <button className="relay-session-remove" onClick={removeSession}>REMOVE</button>}
            </div>
            <p className={`session-status is-${sessionStatus.kind === 'empty' ? 'idle' : sessionStatus.kind}`} role={sessionStatus.kind === 'error' || sessionStatus.kind === 'warn' ? 'alert' : 'status'}>
              {(sessionStatus.kind === 'error' || sessionStatus.kind === 'warn') && <AlertTriangle size={15} aria-hidden="true" />}
              <span>{sessionStatus.text}</span>
            </p>
          </section>
        </div>
      </section>
    </div>
  )
}

export default function RelayDialog({ open, onClose, onSaved, onSession, notify }: Props) {
  if (!open) return null
  return <RelayForm onClose={onClose} onSaved={onSaved} onSession={onSession} notify={notify} />
}
