import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, LoaderCircle, X } from 'lucide-react'
import { toast } from 'sonner'
import { isLoopbackHost, probeRelay, readRelayConfig, readSavedRelayConfig, saveRelayConfig, validateRelayText } from '@/audio/relayConfig'
import { useDialogFocus } from './useDialogFocus'

interface Props {
  open: boolean
  onClose: () => void
  onSaved: () => void
}

type Status = { kind: 'idle' | 'testing' | 'ok' | 'error'; text: string }

function RelayForm({ onClose, onSaved }: Pick<Props, 'onClose' | 'onSaved'>) {
  const panel = useRef<HTMLElement>(null)
  useDialogFocus(true, onClose, panel)
  const effective = readRelayConfig()
  const [url, setUrl] = useState(effective?.url ?? '')
  const [key, setKey] = useState(effective?.key ?? '')
  const [stored, setStored] = useState(() => Boolean(readSavedRelayConfig()))
  const [status, setStatus] = useState<Status>({ kind: 'idle', text: stored ? 'Saved in this browser.' : 'Not saved yet.' })
  const probe = useRef<AbortController | null>(null)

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
    if (!persisted) toast.warning('Relay kept for this session only', { description: 'This browser would not store the setting.' })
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

  return (
    <div className="dialog-backdrop is-relay" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <section ref={panel} className="relay-dialog" role="dialog" aria-modal="true" aria-labelledby="relay-title">
        <div className="relay-drag-handle" aria-hidden="true" />
        <header>
          <div><span>YOUTUBE AUDIO</span><h2 id="relay-title">Audio relay</h2></div>
          <button onClick={onClose} aria-label="Close relay settings"><X size={21} /></button>
        </header>
        <div className="relay-body">
          <p className="relay-lede">WWIT runs yt-dlp inside this browser. A relay forwards its requests to YouTube. Local files never touch it, and whoever runs the relay can see which videos you load. The project's relay is used until you save another.</p>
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
        </div>
      </section>
    </div>
  )
}

export default function RelayDialog({ open, onClose, onSaved }: Props) {
  if (!open) return null
  return <RelayForm onClose={onClose} onSaved={onSaved} />
}
