import SignalsmithStretch, { type StretchNode } from 'signalsmith-stretch'
import type { DeckId, EngineDeckSnapshot } from './types'

interface LocalNodes {
  stretch: StretchNode
  low: BiquadFilterNode
  mid: BiquadFilterNode
  high: BiquadFilterNode
  highpass: BiquadFilterNode
  lowpass: BiquadFilterNode
  trim: GainNode
  level: GainNode
  cross: GainNode
  gate: Gate
  analyser: AnalyserNode
  meter: Uint8Array<ArrayBuffer>
  playing: boolean
  rate: number
  keyLock: boolean
}

/** A deck's output gate, and the value it reaches at `settled`, in context time. The engine keeps these itself
 * because a ramped AudioParam does not report the value it is passing through, and a new ramp starts from the
 * last event's value, not from the value heard now. */
interface Gate {
  node: GainNode
  value: number
  settled: number
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

export const LIMITER_SETTINGS = { threshold: -3, knee: 0, ratio: 20, attack: 0.002, release: 0.16 } as const

/** The stretcher keeps about 126 ms of scheduled audio after `stop()` and then cuts the waveform. Closing the gate
 * well inside that margin removes the cut. During the ramp the gain moves by 0.001 per sample per unit of
 * amplitude, the slope of a full-scale sine near 8 Hz, so it adds nothing a step detector would call a click. */
const GATE_SECONDS = 0.02

export interface MixerAudioEngineOptions {
  /** Supplies the audio context, at once or as a promise. Offline checks pass an OfflineAudioContext here. */
  context?: () => BaseAudioContext | Promise<BaseAudioContext>
}

export class MixerAudioEngine {
  private contextFactory: (() => BaseAudioContext | Promise<BaseAudioContext>) | undefined
  // Every member the engine uses is on BaseAudioContext; resume and close are guarded by `instanceof` below.
  private context: AudioContext | null = null
  private master: GainNode | null = null
  private decks = new Map<DeckId, LocalNodes>()
  private transport: Record<DeckId, Promise<void>> = { A: Promise.resolve(), B: Promise.resolve() }
  private crossfader = 0.5
  private masterLevel = 0.9

  constructor(options: MixerAudioEngineOptions = {}) {
    this.contextFactory = options.context
  }

  get audioContext() {
    return this.context
  }

  async ensureContext() {
    if (!this.context) {
      this.context = this.contextFactory ? (await this.contextFactory()) as AudioContext : new AudioContext({ latencyHint: 'interactive' })
      this.master = this.context.createGain()
      const limiter = this.context.createDynamicsCompressor()
      limiter.threshold.value = LIMITER_SETTINGS.threshold
      limiter.knee.value = LIMITER_SETTINGS.knee
      limiter.ratio.value = LIMITER_SETTINGS.ratio
      limiter.attack.value = LIMITER_SETTINGS.attack
      limiter.release.value = LIMITER_SETTINGS.release
      this.master.gain.value = this.masterLevel
      this.master.connect(limiter)
      limiter.connect(this.context.destination)
    }
    // An offline context starts suspended and resumes by rendering, so only a live context is resumed here.
    if (this.context.state === 'suspended' && this.context instanceof AudioContext) await this.context.resume()
    return this.context
  }

  private async ensureDeck(id: DeckId) {
    const existing = this.decks.get(id)
    if (existing) return existing
    const context = await this.ensureContext()
    if (!this.master) throw new Error('Master audio bus is unavailable.')
    const stretch = await SignalsmithStretch(context)
    const low = context.createBiquadFilter()
    low.type = 'lowshelf'
    low.frequency.value = 220
    const mid = context.createBiquadFilter()
    mid.type = 'peaking'
    mid.frequency.value = 1200
    mid.Q.value = 0.75
    const high = context.createBiquadFilter()
    high.type = 'highshelf'
    high.frequency.value = 4200
    const highpass = context.createBiquadFilter()
    highpass.type = 'highpass'
    highpass.frequency.value = 20
    highpass.Q.value = 0.72
    const lowpass = context.createBiquadFilter()
    lowpass.type = 'lowpass'
    lowpass.frequency.value = 20000
    lowpass.Q.value = 0.72
    const trim = context.createGain()
    const level = context.createGain()
    const cross = context.createGain()
    const gate = context.createGain()
    gate.gain.value = 0
    const analyser = context.createAnalyser()
    analyser.fftSize = 256
    analyser.smoothingTimeConstant = 0.55
    trim.gain.value = 0.8
    level.gain.value = 0.85
    cross.gain.value = this.crossGain(id)

    stretch.connect(low).connect(mid).connect(high).connect(highpass).connect(lowpass).connect(trim).connect(level).connect(cross).connect(gate).connect(analyser).connect(this.master)
    await stretch.setUpdateInterval(0.04)
    const nodes: LocalNodes = {
      stretch,
      low,
      mid,
      high,
      highpass,
      lowpass,
      trim,
      level,
      cross,
      gate: { node: gate, value: 0, settled: 0 },
      analyser,
      meter: new Uint8Array(analyser.fftSize),
      playing: false,
      rate: 1,
      keyLock: true,
    }
    this.decks.set(id, nodes)
    return nodes
  }

  // Takes ownership of the bytes: decodeAudioData detaches the buffer it is given.
  async decode(encoded: Blob | ArrayBuffer) {
    const context = await this.ensureContext()
    return context.decodeAudioData(encoded instanceof Blob ? await encoded.arrayBuffer() : encoded)
  }

  /** Moves the gate to `value` over `GATE_SECONDS`. A ramp still in progress runs to its end first, so the two
 * never disagree about where the gain is. */
  private rampGate(deck: LocalNodes, value: number) {
    const context = this.context
    if (!context) return
    const start = Math.max(context.currentTime, deck.gate.settled)
    deck.gate.node.gain.setValueAtTime(deck.gate.value, start)
    deck.gate.node.gain.linearRampToValueAtTime(value, start + GATE_SECONDS)
    deck.gate.value = value
    deck.gate.settled = start + GATE_SECONDS
  }

  private enqueue(id: DeckId, command: () => Promise<void>) {
    const next = this.transport[id].then(command, command)
    this.transport[id] = next
    return next
  }

  loadBuffer(id: DeckId, buffer: AudioBuffer, rate = 1, keyLock = true) {
    return this.enqueue(id, async () => {
      const nodes = await this.ensureDeck(id)
      nodes.playing = false
      await nodes.stretch.stop()
      await nodes.stretch.dropBuffers()
      // Transfer the samples in one call. Copying a whole track can stall the audio thread.
      const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) => buffer.getChannelData(index))
      const transfer = [...new Set(channels.map((channel) => channel.buffer))]
      try {
        await nodes.stretch.addBuffers(channels, transfer)
      } catch (error) {
        // A browser that refuses the transfer before detaching the samples gets a copy.
        if (channels.some((channel) => channel.length === 0)) throw error
        await nodes.stretch.addBuffers(channels)
      }
      nodes.rate = rate
      nodes.keyLock = keyLock
      await nodes.stretch.schedule({ active: false, input: 0, rate, semitones: this.pitchCompensation(rate, keyLock), loopStart: 0, loopEnd: 0 })
      nodes.stretch.inputTime = 0
    })
  }

  play(id: DeckId, rate = 1, keyLock = true, delay = 0.025) {
    return this.enqueue(id, async () => {
      const nodes = await this.ensureDeck(id)
      const context = await this.ensureContext()
      nodes.rate = rate
      nodes.keyLock = keyLock
      const when = context.currentTime + Math.max(0.005, delay)
      // The gate is open before the stretcher starts at `when`, so the stretcher's own fade shapes the onset.
      this.rampGate(nodes, 1)
      await nodes.stretch.start({
        active: true,
        input: clamp(nodes.stretch.inputTime || 0, 0, Number.MAX_SAFE_INTEGER),
        output: when,
        outputTime: when,
        rate,
        semitones: this.pitchCompensation(rate, keyLock),
      })
      nodes.playing = true
    })
  }

  pause(id: DeckId) {
    return this.enqueue(id, async () => {
      const nodes = this.decks.get(id)
      if (!nodes) return
      this.rampGate(nodes, 0)
      await nodes.stretch.stop()
      nodes.playing = false
    })
  }

  seek(id: DeckId, seconds: number) {
    return this.enqueue(id, async () => {
      const nodes = this.decks.get(id)
      if (!nodes) return
      const context = await this.ensureContext()
      const when = context.currentTime + 0.008
      await nodes.stretch.schedule({
        active: nodes.playing,
        input: Math.max(0, seconds),
        output: when,
        outputTime: when,
        rate: nodes.rate,
        semitones: this.pitchCompensation(nodes.rate, nodes.keyLock),
      })
      nodes.stretch.inputTime = Math.max(0, seconds)
    })
  }

  setRate(id: DeckId, rate: number, keyLock: boolean, glideSeconds = 0) {
    return this.enqueue(id, async () => {
      const nodes = await this.ensureDeck(id)
      const context = await this.ensureContext()
      rate = clamp(rate, 0.65, 1.5)
      const startRate = nodes.rate
      nodes.rate = rate
      nodes.keyLock = keyLock
      const now = context.currentTime
      const semitones = this.pitchCompensation(rate, keyLock)
      if (glideSeconds <= 0.05 || !nodes.playing) {
        await nodes.stretch.schedule({ rate, semitones, output: now, outputTime: now })
        return
      }
      const steps = Math.max(4, Math.ceil(glideSeconds * 12))
      await Promise.all(Array.from({ length: steps }, (_, index) => {
        const progress = (index + 1) / steps
        const eased = progress * progress * (3 - 2 * progress)
        const stepRate = startRate + (rate - startRate) * eased
        const when = now + glideSeconds * progress
        return nodes.stretch.schedule({
          rate: stepRate,
          semitones: this.pitchCompensation(stepRate, keyLock),
          output: when,
          outputTime: when,
        })
      }))
    })
  }

  setEq(id: DeckId, band: 'low' | 'mid' | 'high', value: number) {
    const nodes = this.decks.get(id)
    const context = this.context
    if (!nodes || !context) return
    nodes[band].gain.setTargetAtTime(clamp(value, -28, 8), context.currentTime, 0.015)
  }

  setFilter(id: DeckId, value: number) {
    const nodes = this.decks.get(id)
    const context = this.context
    if (!nodes || !context) return
    value = clamp(value, -1, 1)
    const hp = value > 0 ? 20 * Math.pow(120, value) : 20
    const lp = value < 0 ? 20000 * Math.pow(0.005, -value) : 20000
    nodes.highpass.frequency.setTargetAtTime(hp, context.currentTime, 0.012)
    nodes.lowpass.frequency.setTargetAtTime(Math.min(lp, context.sampleRate / 2 - 100), context.currentTime, 0.012)
  }

  setTrim(id: DeckId, value: number) {
    const nodes = this.decks.get(id)
    if (nodes && this.context) nodes.trim.gain.setTargetAtTime(clamp(value, 0, 1.5), this.context.currentTime, 0.015)
  }

  setLevel(id: DeckId, value: number) {
    const nodes = this.decks.get(id)
    if (nodes && this.context) nodes.level.gain.setTargetAtTime(clamp(value, 0, 1), this.context.currentTime, 0.015)
  }

  setMaster(value: number) {
    this.masterLevel = clamp(value, 0, 1)
    if (this.master && this.context) this.master.gain.setTargetAtTime(this.masterLevel, this.context.currentTime, 0.02)
  }

  private crossGain(id: DeckId) {
    return id === 'A'
      ? Math.cos(this.crossfader * Math.PI * 0.5)
      : Math.sin(this.crossfader * Math.PI * 0.5)
  }

  setCrossfader(value: number) {
    this.crossfader = clamp(value, 0, 1)
    for (const id of ['A', 'B'] as DeckId[]) {
      const nodes = this.decks.get(id)
      if (nodes && this.context) nodes.cross.gain.setTargetAtTime(this.crossGain(id), this.context.currentTime, 0.012)
    }
  }

  setLoop(id: DeckId, start: number, end: number) {
    return this.enqueue(id, async () => {
      const nodes = this.decks.get(id)
      if (!nodes) return
      await nodes.stretch.schedule({ loopStart: Math.max(0, start), loopEnd: Math.max(0, end) })
    })
  }

  getSnapshot(id: DeckId): EngineDeckSnapshot {
    const nodes = this.decks.get(id)
    if (!nodes) return { position: 0, level: 0, playing: false }
    nodes.analyser.getByteTimeDomainData(nodes.meter)
    let peak = 0
    for (let i = 0; i < nodes.meter.length; i += 1) {
      peak = Math.max(peak, Math.abs(nodes.meter[i] - 128) / 128)
    }
    return { position: nodes.stretch.inputTime || 0, level: peak, playing: nodes.playing }
  }

  getBufferedDuration(id: DeckId) {
    return this.decks.get(id)?.stretch.inputTime ?? 0
  }

  private pitchCompensation(rate: number, keyLock: boolean) {
    return keyLock ? 0 : 12 * Math.log2(rate)
  }

  async dispose() {
    if (this.context instanceof AudioContext) await this.context.close()
    this.context = null
    this.master = null
    this.decks.clear()
  }
}
