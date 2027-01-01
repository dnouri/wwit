// Sample-level checks of the mixer engine. Each scenario renders the real MixerAudioEngine at 48 kHz in an
// OfflineAudioContext (in real time where an offline context cannot pause), reads the samples that reach the
// destination, and analyses them with closed-form methods. The numbers are reported raw; scripts/audio-checks.mjs
// judges them.
import { LIMITER_SETTINGS, MixerAudioEngine } from '../audio/engine'

const SAMPLE_RATE = 48000
const CYCLE = Math.PI * 2
const SAMPLE_TOLERANCE = 1.5

/** One pure tone that fills a whole input buffer. Its phase is fixed to the buffer index, so a seek to
 * an integer number of cycles lands on a phase-continuous position. */
interface Tone { hz: number; amplitude: number }

/** A range of the rendered output, in seconds. */
interface Window { from: number; to: number }

const samples = (seconds: number) => Math.round(seconds * SAMPLE_RATE)
const db = (ratio: number) => 20 * Math.log10(ratio)
const round = (value: number, digits = 4) => Number.isFinite(value) ? Number(value.toFixed(digits)) : value
const fail = (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) })

/** Slope of a sine per sample at this frequency: the largest step a band-limited signal can take. */
const slopePerSample = (amplitude: number, hz: number) => amplitude * CYCLE * hz / SAMPLE_RATE

function signalBuffer(context: BaseAudioContext, seconds: number, tone: Tone): AudioBuffer {
  const buffer = context.createBuffer(1, samples(seconds), SAMPLE_RATE)
  const data = buffer.getChannelData(0)
  for (let i = 0; i < data.length; i += 1) data[i] = tone.amplitude * Math.sin(CYCLE * tone.hz * i / SAMPLE_RATE)
  return buffer
}

/** Complex DFT of the window at `hz`, over an integer number of cycles of that frequency, scaled so a sine of
 * amplitude A at exactly `hz` reads A. Its phase is the phase of `sin(2π·hz·n/fs + φ)` at sample 0. */
function dftAt(x: Float32Array, hz: number, { from, to }: Window): { magnitude: number; phase: number } {
  const cycles = Math.max(1, Math.floor((to - from) * hz))
  const count = Math.round(cycles * SAMPLE_RATE / hz)
  const start = samples(from)
  let re = 0
  let im = 0
  let weight = 0
  // A Hann taper keeps a loud tone elsewhere from leaking into a quiet one's reading.
  for (let i = 0; i < count; i += 1) {
    const w = 0.5 - 0.5 * Math.cos(CYCLE * i / count)
    const angle = CYCLE * hz * (start + i) / SAMPLE_RATE
    re += w * x[start + i] * Math.cos(angle)
    im -= w * x[start + i] * Math.sin(angle)
    weight += w
  }
  return { magnitude: Math.hypot(re, im) / (weight / 2), phase: 90 - Math.atan2(-im, re) * 180 / Math.PI }
}

interface ToneReading { amplitude: number; hz: number; phase: number }

/** Amplitude, exact frequency, and phase of the tone nearest `hz`. The engine shifts every tone by a fraction of a
 * hertz, and a DFT at the nominal frequency loses several percent of a tone that far off, so the frequency is found
 * first: a coarse search of ±2 Hz, then a parabolic refinement of the peak. */
function tone(x: Float32Array, hz: number, window: Window): ToneReading {
  const SEARCH_STEP = 0.25
  let best = { hz, magnitude: 0 }
  for (let f = hz - 2; f <= hz + 2; f += SEARCH_STEP) {
    const { magnitude } = dftAt(x, f, window)
    if (magnitude > best.magnitude) best = { hz: f, magnitude }
  }
  const lower = dftAt(x, best.hz - SEARCH_STEP, window).magnitude
  const upper = dftAt(x, best.hz + SEARCH_STEP, window).magnitude
  const curvature = lower - 2 * best.magnitude + upper
  let delta = curvature === 0 ? 0 : 0.5 * (lower - upper) / curvature * SEARCH_STEP
  if (Math.abs(delta) > SEARCH_STEP) delta = 0
  const reading = dftAt(x, best.hz + delta, window)
  return { amplitude: reading.magnitude, hz: best.hz + delta, phase: reading.phase }
}

function amplitudeAt(x: Float32Array, hz: number, window: Window): number {
  return tone(x, hz, window).amplitude
}

/** Frequency from rising zero crossings with linear interpolation between the two samples of each one. */
function frequencyAt(x: Float32Array, { from, to }: Window): { hz: number; crossings: number } {
  let first = -1
  let last = -1
  let crossings = 0
  for (let i = samples(from) + 1; i < samples(to); i += 1) {
    if (x[i - 1] < 0 && x[i] >= 0) {
      const crossing = i - 1 - x[i - 1] / (x[i] - x[i - 1])
      if (first < 0) first = crossing
      last = crossing
      crossings += 1
    }
  }
  if (crossings < 2) return { hz: NaN, crossings }
  return { hz: (crossings - 1) * SAMPLE_RATE / (last - first), crossings }
}

function maxStep(x: Float32Array, { from, to }: Window): number {
  let worst = 0
  for (let i = samples(from) + 1; i < samples(to); i += 1) worst = Math.max(worst, Math.abs(x[i] - x[i - 1]))
  return worst
}

function peak(x: Float32Array, { from, to }: Window): number {
  let worst = 0
  for (let i = samples(from); i < samples(to); i += 1) worst = Math.max(worst, Math.abs(x[i]))
  return worst
}

function rms(x: Float32Array, { from, to }: Window): number {
  let sum = 0
  const count = samples(to) - samples(from)
  for (let i = samples(from); i < samples(to); i += 1) sum += x[i] * x[i]
  return Math.sqrt(sum / count)
}

/** First sample in the window that satisfies `test`, or −1. */
function onset(x: Float32Array, { from, to }: Window, threshold: number, test: (value: number) => boolean = (value) => Math.abs(value) >= threshold): number {
  for (let i = samples(from); i < samples(to); i += 1) if (test(x[i])) return i
  return -1
}

/** Last sample in the window whose magnitude reaches `threshold`, or −1. */
function lastAbove(x: Float32Array, { from, to }: Window, threshold: number): number {
  for (let i = samples(to) - 1; i >= samples(from); i -= 1) if (Math.abs(x[i]) >= threshold) return i
  return -1
}

const slopeLimit = (...tones: Array<{ amplitude: number; hz: number }>) => SAMPLE_TOLERANCE * tones.reduce((sum, tone) => sum + slopePerSample(tone.amplitude, tone.hz), 0)

/** Phase error after an event that should keep a sine continuous, in degrees within ±180. The tone's own measured
 * frequency carries the phase from one window to the next, so a frequency offset of the engine cannot fake an error. */
function phaseError(x: Float32Array, hz: number, before: Window, after: Window): number {
  const first = tone(x, hz, before)
  const second = tone(x, hz, after)
  const error = second.phase - first.phase
  return ((error + 180) % 360 + 360) % 360 - 180
}

/** Largest deviation of the output from the sine fitted on `reference`, as a fraction of its amplitude. The step
 * detector sees a hard cut; this one also sees a smoothed bump or a drop to silence. */
function waveformError(x: Float32Array, hz: number, reference: Window, around: Window): number {
  const fit = tone(x, hz, reference)
  if (!(fit.amplitude > 0)) return NaN
  const omega = CYCLE * fit.hz / SAMPLE_RATE
  const phase = fit.phase * Math.PI / 180
  let worst = 0
  for (let i = samples(around.from); i < samples(around.to); i += 1) worst = Math.max(worst, Math.abs(x[i] - fit.amplitude * Math.sin(omega * i + phase)))
  return worst / fit.amplitude
}

const CHAIN_GAIN = 0.8 * 0.85

// Firefox's OfflineAudioContext cannot pause, so commands cannot be issued mid-render there. A scenario
// falls back to a real-time AudioContext whose destination is replaced by a recording pass-through node.
const RECORDER = `
class Recorder extends AudioWorkletProcessor {
  process(inputs, outputs) {
    const frame = outputs[0][0]
    const input = inputs[0] && inputs[0][0]
    if (input) frame.set(input)
    else frame.fill(0)
    this.port.postMessage({ time: currentTime, samples: frame.slice() })
    return true
  }
}
registerProcessor('wwit-recorder', Recorder)
`

/**
 * Renders one scenario through the real engine in a fresh context. Commands are issued before rendering starts,
 * or when the render clock reaches a scheduled time, as a listener would hear them. Output samples come from
 * the node the engine treats as the destination.
 */
class Scenario {
  readonly context: BaseAudioContext
  readonly engine: MixerAudioEngine
  private readonly pauses: Array<{ time: number; action: () => void }> = []
  private readonly pending: Promise<unknown>[] = []
  private readonly chunks: Array<{ time: number; samples: Float32Array }> = []
  private faults: string[] = []
  private readonly live: boolean
  private readonly seconds: number

  private constructor(context: BaseAudioContext, live: boolean, seconds: number) {
    this.context = context
    this.live = live
    this.seconds = seconds
    this.engine = new MixerAudioEngine({ context: () => context })
  }

  /** `graph` replaces the engine as the source of sound, for a control that must render the same way. It connects
   * to the node the output is read from, which a live context only has once its recorder exists. */
  static async create(seconds: number, graph?: (context: BaseAudioContext, destination: AudioNode) => void): Promise<Scenario> {
    if (typeof OfflineAudioContext.prototype.suspend === 'function') {
      const scenario = new Scenario(new OfflineAudioContext(1, samples(seconds), SAMPLE_RATE), false, seconds)
      graph?.(scenario.context, scenario.context.destination)
      return scenario
    }
    const context = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'interactive' })
    const destination = context.destination
    const moduleUrl = URL.createObjectURL(new Blob([RECORDER], { type: 'text/javascript' }))
    await context.audioWorklet.addModule(moduleUrl)
    const recorder = new AudioWorkletNode(context, 'wwit-recorder', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] })
    recorder.connect(destination)
    const scenario = new Scenario(context, true, seconds)
    recorder.port.onmessage = (event: MessageEvent<{ time: number; samples: Float32Array }>) => {
      const { time, samples } = event.data

      scenario.chunks.push({ time, samples })
    }
    // The engine connects its limiter to context.destination, which now records and passes the signal on.
    Object.defineProperty(context, 'destination', { get: () => recorder })
    graph?.(context, recorder)
    await context.resume()
    return scenario
  }

  /** Issues an engine command. It settles once the render has passed it. */
  issue(command: unknown) {
    if (command instanceof Promise) this.pending.push(command)
  }

  /** Runs `action` when the render clock reaches `time`, in seconds from the start of the render. */
  at(time: number, action: () => void) {
    const same = this.pauses.find((pause) => pause.time === time)
    if (same) {
      const earlier = same.action
      same.action = () => { earlier(); action() }
    } else {
      this.pauses.push({ time, action })
    }
  }

  /** Lets the commands issued so far settle, and returns whether any fault was recorded while they ran. */
  private async settle() {
    const issued = this.pending.splice(0)
    await Promise.race([Promise.all(issued), new Promise((resolve) => setTimeout(resolve, 2000))])
  }

  private async offline(): Promise<Float32Array> {
    // Commands issued up front settle before the render starts: an offline render can outrun them.
    await this.settle()
    for (const { time, action } of this.pauses.splice(0)) {
      (this.context as OfflineAudioContext).suspend(time).then(async () => {
        try {
          action()
          // The worklet services messages only while the render is paused, so the commands the action issued
          // are awaited before it continues. A command that needs the render to advance is released after a wait.
          await this.settle()
        } catch (error) {
          this.faults.push(fail(error).error)
        }
        void (this.context as OfflineAudioContext).resume()
      }, (error) => { this.faults.push(fail(error).error) })
    }
    const rendered = await (this.context as OfflineAudioContext).startRendering()
    await this.settle()
    if (this.faults.length) throw new Error(this.faults.join('; '))
    return rendered.getChannelData(0)
  }

  private async realTime(seconds: number): Promise<Float32Array> {
    // The engine's play lands 25 ms after it runs, so the clock starts when the first scheduled action runs.
    await this.settle()
    await new Promise((resolve) => setTimeout(resolve, 200))
    const origin = this.context.currentTime
    const timers = this.pauses.splice(0).map(({ time, action }) => new Promise<void>((resolve) => {
      const wait = Math.max(0, (origin + time - this.context.currentTime) * 1000)
      setTimeout(async () => {
        try {
          action()
          await this.settle()
        } catch (error) {
          this.faults.push(fail(error).error)
        }
        resolve()
      }, wait)
    }))
    // Actions settle once their commands are acknowledged; the recording then runs to the scenario's end.
    await Promise.race([Promise.all(timers), new Promise((resolve) => setTimeout(resolve, (seconds + 1) * 1000))])
    const until = origin + seconds
    while (this.context.currentTime < until && this.context.state === 'running') await new Promise((resolve) => setTimeout(resolve, 20))
    await new Promise((resolve) => setTimeout(resolve, 100))
    await (this.context as AudioContext).close()
    if (this.faults.length) throw new Error(this.faults.join('; '))
    const output = new Float32Array(samples(seconds))
    for (const { time, samples: chunk } of this.chunks) {
      const start = samples(time - origin)
      for (let i = 0; i < chunk.length; i += 1) {
        const index = start + i
        if (index >= 0 && index < output.length) output[index] = chunk[i]
      }
    }
    return output
  }

  render(): Promise<Float32Array> {
    return this.live ? this.realTime(this.seconds) : this.offline()
  }
}

async function startStop(): Promise<object> {
  const scenario = await Scenario.create(4)
  const tone = { hz: 1000, amplitude: 0.5 }
  scenario.issue(scenario.engine.loadBuffer('A', signalBuffer(scenario.context, 4, tone)))
  scenario.at(0, () => { scenario.issue(scenario.engine.play('A')) })
  scenario.at(2, () => { scenario.issue(scenario.engine.pause('A')) })
  const x = await scenario.render()
  const steady = amplitudeAt(x, 1000, { from: 1, to: 1.5 })
  const limit = slopeLimit({ amplitude: steady, hz: 1000 })
  const begin = onset(x, { from: 0, to: 1 }, steady * 0.01)
  const full = onset(x, { from: begin / SAMPLE_RATE, to: 1.5 }, steady * 0.9)
  const lastLoud = lastAbove(x, { from: 2, to: 3.5 }, steady * 0.9)
  const firstQuiet = lastLoud < 0 ? -1 : onset(x, { from: (lastLoud + 1) / SAMPLE_RATE, to: 3.5 }, 0, (value) => Math.abs(value) < steady * 0.01)
  return {
    amplitude: round(steady, 5),
    limit: round(limit, 6),
    start: {
      onsetSeconds: round(begin / SAMPLE_RATE, 5),
      riseMs: round((full - begin) / SAMPLE_RATE * 1000, 2),
      maxStep: round(maxStep(x, { from: 0, to: 1 }), 6),
    },
    stop: {
      scheduledSeconds: 2,
      lastLoudSeconds: round(lastLoud / SAMPLE_RATE, 5),
      fallMs: round((firstQuiet - lastLoud) / SAMPLE_RATE * 1000, 2),
      maxStep: round(maxStep(x, { from: 2, to: 3 }), 6),
      residualPeak: round(peak(x, { from: 2.3, to: 3.5 }), 8),
    },
  }
}

/** Seeks from 1.5 s to 5 s on a 1 kHz sine, and runs the same cut through a raw AudioBufferSourceNode. */
async function seek(): Promise<object> {
  const scenario = await Scenario.create(3)
  const tone = { hz: 1000, amplitude: 0.5 }
  scenario.issue(scenario.engine.loadBuffer('A', signalBuffer(scenario.context, 8, tone)))
  scenario.at(0, () => { scenario.issue(scenario.engine.play('A')) })
  scenario.at(1.5, () => { scenario.issue(scenario.engine.seek('A', 5)) })
  const x = await scenario.render()
  const before = { from: 0.8, to: 1.4 }
  const amplitude = amplitudeAt(x, 1000, before)
  const limit = slopeLimit({ amplitude, hz: 1000 })
  const control = await rawSeekControl()
  return {
    amplitude: round(amplitude, 5),
    limit: round(limit, 6),
    maxStep: round(maxStep(x, { from: 1.5, to: 2.2 }), 6),
    phaseErrorDegrees: round(phaseError(x, 1000, before, { from: 1.8, to: 2.4 }), 3),
    waveformErrorReference: round(waveformError(x, 1000, before, { from: 0.3, to: 0.8 }), 5),
    waveformError: round(waveformError(x, 1000, before, { from: 1.45, to: 1.75 }), 5),
    control,
  }
}

async function rawSeekControl(): Promise<object> {
  const context = new OfflineAudioContext(1, samples(5.2), SAMPLE_RATE)
  const buffer = signalBuffer(context, 10, { hz: 1000, amplitude: 0.5 })
  for (const [start, target] of [[0.025, 5], [2.5, 5.00025]]) {
    const first = context.createBufferSource()
    first.buffer = buffer
    first.connect(context.destination)
    first.start(start, 0)
    first.stop(start + 1.483)
    const second = context.createBufferSource()
    second.buffer = buffer
    second.connect(context.destination)
    second.start(start + 1.483, target)
    second.stop(start + 2.3)
  }
  const x = (await context.startRendering()).getChannelData(0)
  const amplitude = amplitudeAt(x, 1000, { from: 0.5, to: 1 })
  const limit = slopeLimit({ amplitude, hz: 1000 })
  return {
    amplitude: round(amplitude, 5),
    limit: round(limit, 6),
    // The first cut lands on a zero crossing of the input, so a raw source splices it without a step.
    continuousStep: round(maxStep(x, { from: 1.4, to: 1.7 }), 6),
    // The second cut lands a quarter cycle into the input, which is a discontinuity by construction.
    brokenStep: round(maxStep(x, { from: 3.9, to: 4.2 }), 6),
  }
}

/** Loops 1.0 s to 2.0 s on a 1 kHz sine, then loops of a half and a quarter cycle more, whose wraps are
 * discontinuous by construction. The same loops run through a raw AudioBufferSourceNode as a control: the
 * stretcher re-synchronises its output to the input's phase, so it smooths a wrap instead of passing it on. */
async function loop(): Promise<object> {
  const tone = { hz: 1000, amplitude: 0.5 }
  const measure = async (loopEnd: number) => {
    const scenario = await Scenario.create(3.5)
    scenario.issue(scenario.engine.loadBuffer('A', signalBuffer(scenario.context, 3, tone)))
    scenario.issue(scenario.engine.setLoop('A', 1, loopEnd))
    scenario.at(0, () => {
      scenario.issue(scenario.engine.play('A', 1, true))
      scenario.issue(scenario.engine.seek('A', 0.5))
    })
    const x = await scenario.render()
    const before = { from: 0.8, to: 1.4 }
    const amplitude = amplitudeAt(x, 1000, before)
    // Input starts at 0.5 s at output 0.025 s and wraps when it reaches the loop end, near output 1.525 s.
    return {
      loopEnd,
      amplitude: round(amplitude, 5),
      limit: round(slopeLimit({ amplitude, hz: 1000 }), 6),
      waveformLimit: Math.max(0.02, round(2 * waveformError(x, 1000, before, { from: 0.3, to: 0.8 }), 5)),
      maxStep: round(maxStep(x, { from: 1.45, to: 1.8 }), 6),
      phaseErrorDegrees: round(phaseError(x, 1000, before, { from: 1.8, to: 2.4 }), 3),
      waveformError: round(waveformError(x, 1000, before, { from: 1.45, to: 1.75 }), 5),
    }
  }
  const rawControl = async (loopEnd: number) => {
    const context = new OfflineAudioContext(1, samples(2), SAMPLE_RATE)
    const source = context.createBufferSource()
    source.buffer = signalBuffer(context, 3, tone)
    source.loop = true
    source.loopStart = 1
    source.loopEnd = loopEnd
    source.connect(context.destination)
    source.start(0.025, 0.5)
    const x = (await context.startRendering()).getChannelData(0)
    const amplitude = amplitudeAt(x, 1000, { from: 0.8, to: 1.4 })
    return {
      loopEnd,
      amplitude: round(amplitude, 5),
      limit: round(slopeLimit({ amplitude, hz: 1000 }), 6),
      waveformLimit: 0.02,
      maxStep: round(maxStep(x, { from: 1.45, to: 1.8 }), 6),
      phaseErrorDegrees: round(phaseError(x, 1000, { from: 0.8, to: 1.4 }, { from: 1.8, to: 2 }), 3),
      waveformError: round(waveformError(x, 1000, { from: 0.8, to: 1.4 }, { from: 1.45, to: 1.75 }), 5),
    }
  }
  return {
    main: await measure(2),
    // Half a cycle past the continuous point: the sample values line up, the slope flips.
    halfCycleControl: await measure(2.0005),
    // A quarter cycle past it: the input jumps from its peak to a zero crossing.
    quarterCycleControl: await measure(2.00025),
    rawHalfCycle: await rawControl(2.0005),
    rawQuarterCycle: await rawControl(2.00025),
  }
}

async function pitch(): Promise<object> {
  const cases = []
  for (const rate of [0.65, 0.8, 1.25, 1.5]) {
    for (const keyLock of [true, false]) {
      for (const hz of [440, 1000]) {
        const scenario = await Scenario.create(3)
        scenario.issue(scenario.engine.loadBuffer('A', signalBuffer(scenario.context, 6, { hz, amplitude: 0.5 }), rate, keyLock))
        scenario.at(0, () => { scenario.issue(scenario.engine.play('A', rate, keyLock)) })
        const x = await scenario.render()
        const { hz: measured, crossings } = frequencyAt(x, { from: 1, to: 3 })
        const expectedCents = keyLock ? 0 : 1200 * Math.log2(rate)
        cases.push({
          rate,
          keyLock,
          inputHz: hz,
          measuredHz: round(measured, 3),
          crossings,
          measuredCents: round(1200 * Math.log2(measured / hz), 2),
          expectedCents: round(expectedCents, 2),
          limitCents: 25,
        })
      }
    }
  }
  // Reported, not judged: the same measurement at rate 1 across the audible range shows where the engine's
  // constant offset in hertz becomes large in cents.
  const sweep = []
  for (const hz of [55, 110, 220, 440, 1000, 2000, 4000, 8000]) {
    const scenario = await Scenario.create(4)
    scenario.issue(scenario.engine.loadBuffer('A', signalBuffer(scenario.context, 10, { hz, amplitude: 0.5 })))
    scenario.at(0, () => { scenario.issue(scenario.engine.play('A')) })
    const x = await scenario.render()
    const { hz: measured } = frequencyAt(x, { from: 0.3, to: 3.8 })
    sweep.push({ inputHz: hz, measuredHz: round(measured, 3), offsetHz: round(measured - hz, 3), cents: round(1200 * Math.log2(measured / hz), 2) })
  }
  return { method: 'rising zero crossings with linear interpolation, 2 s window', cases, rateOneSweep: sweep }
}

async function crossfader(): Promise<object> {
  const positions = [0, 0.25, 0.5, 0.75, 1]
  const uncorrelated = await Scenario.create(2.6)
  uncorrelated.issue(uncorrelated.engine.loadBuffer('A', signalBuffer(uncorrelated.context, 6, { hz: 440, amplitude: 0.25 })))
  uncorrelated.issue(uncorrelated.engine.loadBuffer('B', signalBuffer(uncorrelated.context, 6, { hz: 1000, amplitude: 0.25 })))
  positions.forEach((position, index) => {
    if (index === 0) uncorrelated.issue(uncorrelated.engine.setCrossfader(position))
    else uncorrelated.at(index * 0.5, () => { uncorrelated.issue(uncorrelated.engine.setCrossfader(position)) })
  })
  uncorrelated.at(0, () => { uncorrelated.issue(uncorrelated.engine.play('A')) })
  uncorrelated.at(0, () => { uncorrelated.issue(uncorrelated.engine.play('B')) })
  const x = await uncorrelated.render()
  const read = (hz: number, index: number) => amplitudeAt(x, hz, { from: index * 0.5 + 0.15, to: index * 0.5 + 0.5 })
  const fullA = read(440, 0)
  const fullB = read(1000, 4)
  const curve = positions.map((position, index) => ({
    position,
    deckA: {
      measuredDb: round(db(read(440, index) / fullA), 3),
      expectedDb: Math.cos(position * Math.PI / 2) < 1e-6 ? null : round(db(Math.cos(position * Math.PI / 2)), 3),
      amplitude: round(read(440, index), 5),
    },
    deckB: {
      measuredDb: round(db(read(1000, index) / fullB), 3),
      expectedDb: Math.sin(position * Math.PI / 2) < 1e-6 ? null : round(db(Math.sin(position * Math.PI / 2)), 3),
      amplitude: round(read(1000, index), 5),
    },
  }))

  const correlated = await Scenario.create(1.7)
  const tone = { hz: 1000, amplitude: 0.25 }
  correlated.issue(correlated.engine.loadBuffer('A', signalBuffer(correlated.context, 4, tone)))
  correlated.issue(correlated.engine.loadBuffer('B', signalBuffer(correlated.context, 4, tone)))
  correlated.issue(correlated.engine.setCrossfader(0))
  correlated.at(0.5, () => { correlated.issue(correlated.engine.setCrossfader(0.5)) })
  correlated.at(1, () => { correlated.issue(correlated.engine.setCrossfader(1)) })
  correlated.at(0, () => { correlated.issue(correlated.engine.play('A')) })
  correlated.at(0, () => { correlated.issue(correlated.engine.play('B')) })
  const y = await correlated.render()
  const power = (index: number) => rms(y, { from: index * 0.5 + 0.15, to: index * 0.5 + 0.5 }) ** 2
  return {
    limitDb: 0.2,
    silenceDb: -60,
    positions: curve,
    // Both decks carry the same signal, so at the centre the equal-power curve sums them 3 dB above one deck alone.
    correlatedSumDb: round(10 * Math.log10(power(1) / power(0)), 3),
    correlatedExpectedDb: round(10 * Math.log10(2), 3),
  }
}

const CROSSFADER_INCREMENT = 0.03

/** Moves the crossfader through the increments a key press makes, then steps one EQ band by 12 dB. */
async function gainSteps(): Promise<object> {
  const scenario = await Scenario.create(2.4)
  scenario.issue(scenario.engine.loadBuffer('A', signalBuffer(scenario.context, 6, { hz: 440, amplitude: 0.25 })))
  scenario.issue(scenario.engine.loadBuffer('B', signalBuffer(scenario.context, 6, { hz: 1000, amplitude: 0.25 })))
  scenario.issue(scenario.engine.setCrossfader(0))
  const steps = Math.ceil(1 / CROSSFADER_INCREMENT)
  for (let step = 1; step <= steps; step += 1) {
    const value = Math.min(1, step * CROSSFADER_INCREMENT)
    scenario.at(0.5 + (step - 1) * 0.025, () => { scenario.issue(scenario.engine.setCrossfader(value)) })
  }
  scenario.at(1.5, () => { scenario.issue(scenario.engine.setEq('B', 'mid', 12)) })
  scenario.at(0, () => { scenario.issue(scenario.engine.play('A')) })
  scenario.at(0, () => { scenario.issue(scenario.engine.play('B')) })
  const x = await scenario.render()
  const deckA = amplitudeAt(x, 440, { from: 0.2, to: 0.5 })
  const deckB = amplitudeAt(x, 1000, { from: 1.2, to: 1.5 })
  const deckBBoosted = amplitudeAt(x, 1000, { from: 1.9, to: 2.3 })
  return {
    increment: CROSSFADER_INCREMENT,
    incrementIntervalSeconds: 0.025,
    fader: {
      limit: round(slopeLimit({ amplitude: deckA, hz: 440 }, { amplitude: deckB, hz: 1000 }), 6),
      maxStep: round(maxStep(x, { from: 0.5, to: 1.4 }), 6),
    },
    eq: {
      band: 'mid',
      changeDb: 12,
      gainDb: round(db(deckBBoosted / deckB), 3),
      limit: round(slopeLimit({ amplitude: deckA, hz: 440 }, { amplitude: deckBBoosted, hz: 1000 }), 6),
      maxStep: round(maxStep(x, { from: 1.5, to: 2.3 }), 6),
    },
  }
}

/** Magnitude of a Web Audio biquad, from the coefficients the specification gives, at `hz`. */
function biquadDb(type: string, frequency: number, gainDb: number, q: number, hz: number): number {
  const a = 10 ** (gainDb / 40)
  const w0 = CYCLE * frequency / SAMPLE_RATE
  const cw = Math.cos(w0)
  const sw = Math.sin(w0)
  let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number
  if (type === 'lowshelf' || type === 'highshelf') {
    const alpha = sw / 2 * Math.sqrt(2)
    const sqrtA = Math.sqrt(a)
    if (type === 'lowshelf') {
      b0 = a * ((a + 1) - (a - 1) * cw + 2 * sqrtA * alpha)
      b1 = 2 * a * ((a - 1) - (a + 1) * cw)
      b2 = a * ((a + 1) - (a - 1) * cw - 2 * sqrtA * alpha)
    } else {
      b0 = a * ((a + 1) + (a - 1) * cw + 2 * sqrtA * alpha)
      b1 = -2 * a * ((a - 1) + (a + 1) * cw)
      b2 = a * ((a + 1) + (a - 1) * cw - 2 * sqrtA * alpha)
    }
    a0 = (a + 1) + (a - 1) * cw + 2 * sqrtA * alpha
    a1 = -2 * ((a - 1) + (a + 1) * cw)
    a2 = (a + 1) + (a - 1) * cw - 2 * sqrtA * alpha
  } else {
    const alpha = sw / (2 * q)
    if (type === 'peaking') {
      b0 = 1 + alpha * a
      b1 = -2 * cw
      b2 = 1 - alpha * a
      a0 = 1 + alpha / a
      a1 = -2 * cw
      a2 = 1 - alpha / a
    } else if (type === 'lowpass') {
      b0 = (1 - cw) / 2
      b1 = 1 - cw
      b2 = (1 - cw) / 2
      a0 = 1 + alpha
      a1 = -2 * cw
      a2 = 1 - alpha
    } else {
      b0 = (1 + cw) / 2
      b1 = -(1 + cw)
      b2 = (1 + cw) / 2
      a0 = 1 + alpha
      a1 = -2 * cw
      a2 = 1 - alpha
    }
  }
  const w = CYCLE * hz / SAMPLE_RATE
  const c1 = Math.cos(w)
  const s1 = Math.sin(w)
  const c2 = Math.cos(2 * w)
  const s2 = Math.sin(2 * w)
  const numerator = (b0 + b1 * c1 + b2 * c2) ** 2 + (b1 * s1 + b2 * s2) ** 2
  const denominator = (a0 + a1 * c1 + a2 * c2) ** 2 + (a1 * s1 + a2 * s2) ** 2
  return db(Math.sqrt(numerator / denominator))
}

/** The response of one setting at `hz` against the open chain: on over off, in dB. */
async function responseThrough(tone: Tone, apply: (engine: MixerAudioEngine) => void, seconds = 2.2): Promise<number> {
  const scenario = await Scenario.create(seconds)
  scenario.issue(scenario.engine.loadBuffer('A', signalBuffer(scenario.context, seconds + 1, tone)))
  scenario.at(0, () => { scenario.issue(scenario.engine.play('A')) })
  scenario.at(1, () => { apply(scenario.engine) })
  const x = await scenario.render()
  const off = amplitudeAt(x, tone.hz, { from: 0.3, to: 0.9 })
  const on = amplitudeAt(x, tone.hz, { from: 1.3, to: seconds })
  return db(on / off)
}

/** The gain of one biquad filter alone, rendered in this browser. The engine's filters are measured against it,
 * because a browser's low-pass at its cutoff does not follow the textbook curve the Q value implies. */
async function filterAlone(type: BiquadFilterType, frequency: number, q: number, hz: number): Promise<number> {
  const context = new OfflineAudioContext(1, samples(1), SAMPLE_RATE)
  const source = context.createBufferSource()
  source.buffer = signalBuffer(context, 1, { hz, amplitude: 0.5 })
  source.loop = true
  const filter = context.createBiquadFilter()
  filter.type = type
  filter.frequency.value = frequency
  filter.Q.value = q
  source.connect(filter).connect(context.destination)
  source.start(0)
  const x = (await context.startRendering()).getChannelData(0)
  return db(amplitudeAt(x, hz, { from: 0.5, to: 0.95 }) / 0.5)
}

/** Low shelf at −28 dB and +8 dB at 50 Hz against 1 kHz; the filter fully closed at 10 kHz against 200 Hz. */
async function eqFilter(): Promise<object> {
  const shelf = async (gain: number) => {
    const low = await responseThrough({ hz: 50, amplitude: 0.5 }, (engine) => { engine.setEq('A', 'low', gain) })
    const reference = await responseThrough({ hz: 1000, amplitude: 0.5 }, (engine) => { engine.setEq('A', 'low', gain) })
    const ideal = biquadDb('lowshelf', 220, gain, 1, 50) - biquadDb('lowshelf', 220, gain, 1, 1000)
    return {
      gainDb: gain,
      measuredDb: round(low - reference, 3),
      expectedDb: gain,
      idealBiquadDb: round(ideal, 3),
    }
  }
  const CLOSED_CUTOFF = 100
  const high = await responseThrough({ hz: 10000, amplitude: 0.5 }, (engine) => { engine.setFilter('A', -1) })
  const reference = await responseThrough({ hz: 200, amplitude: 0.5 }, (engine) => { engine.setFilter('A', -1) })
  const highAlone = await filterAlone('lowpass', CLOSED_CUTOFF, 0.72, 10000)
  const referenceAlone = await filterAlone('lowpass', CLOSED_CUTOFF, 0.72, 200)
  return {
    limitDb: 1.5,
    lowShelfMinus28: await shelf(-28),
    lowShelfPlus8: await shelf(8),
    filterClosed: {
      filter: -1,
      cutoffHz: CLOSED_CUTOFF,
      measuredDb: round(high - reference, 3),
      platformFilterDb: round(highAlone - referenceAlone, 3),
      textbookDb: round(biquadDb('lowpass', CLOSED_CUTOFF, 0, 0.72, 10000) - biquadDb('lowpass', CLOSED_CUTOFF, 0, 0.72, 200), 3),
      attenuationAt10kHzDb: round(high, 3),
      attenuationAt200HzDb: round(reference, 3),
    },
  }
}

/** Both decks carry the same 1 kHz sine at the centre of the crossfader, so their sum reaches the limiter. */
async function limiterRender(amplitude: number): Promise<Float32Array> {
  const scenario = await Scenario.create(1.5)
  const tone = { hz: 1000, amplitude }
  scenario.issue(scenario.engine.setMaster(1))
  scenario.issue(scenario.engine.loadBuffer('A', signalBuffer(scenario.context, 4, tone)))
  scenario.issue(scenario.engine.loadBuffer('B', signalBuffer(scenario.context, 4, tone)))
  scenario.issue(scenario.engine.setCrossfader(0.5))
  scenario.at(0, () => { scenario.issue(scenario.engine.play('A')) })
  scenario.at(0, () => { scenario.issue(scenario.engine.play('B')) })
  return scenario.render()
}

/** The engine's limiter settings on a platform DynamicsCompressorNode alone, fed the same 1 kHz drive as the
 * engine's two decks sum to. Browsers add their own makeup gain to the compressor, so the engine is judged
 * against this control and not against the textbook curve. */
async function limiterControl(inputPeak: number): Promise<Float32Array> {
  const scenario = await Scenario.create(1.5, (context, destination) => {
    const source = context.createBufferSource()
    source.buffer = signalBuffer(context, 4, { hz: 1000, amplitude: inputPeak })
    const compressor = context.createDynamicsCompressor()
    compressor.threshold.value = LIMITER_SETTINGS.threshold
    compressor.knee.value = LIMITER_SETTINGS.knee
    compressor.ratio.value = LIMITER_SETTINGS.ratio
    compressor.attack.value = LIMITER_SETTINGS.attack
    compressor.release.value = LIMITER_SETTINGS.release
    source.connect(compressor).connect(destination)
    source.start(0.025)
  })
  return scenario.render()
}

async function limiter(): Promise<object> {
  const steadyWindow = { from: 0.5, to: 1.2 }
  // Below the threshold the chain must scale by exactly the ratio of the two drives.
  const low = amplitudeAt(await limiterRender(0.25), 1000, steadyWindow)
  const high = amplitudeAt(await limiterRender(0.5), 1000, steadyWindow)
  // A drive of about 3.0 into the limiter: both decks sum to `amplitude` × CHAIN_GAIN × √2 at master 1.
  const driveAmplitude = 3 / (CHAIN_GAIN * Math.SQRT2)
  const x = await limiterRender(driveAmplitude)
  const begin = onset(x, { from: 0, to: 1 }, 0.001)
  const attack = peak(x, { from: begin / SAMPLE_RATE, to: (begin + samples(0.005)) / SAMPLE_RATE })
  const steady = peak(x, { from: (begin + samples(0.05)) / SAMPLE_RATE, to: 1.2 })
  const steadyTone = amplitudeAt(x, 1000, steadyWindow)
  const inputPeak = driveAmplitude * CHAIN_GAIN * Math.SQRT2
  const control = await limiterControl(inputPeak)
  const controlSteady = peak(control, { from: 0.5, to: 1.2 })
  const thresholdDb = -3
  const expectedOutputDb = thresholdDb + (db(inputPeak) - thresholdDb) / 20
  const reduction = db(inputPeak) - expectedOutputDb
  // The ratio is the slope of the curve above the threshold. A second drive finds it, free of the curve's offset.
  const halfSteady = peak(await limiterRender(driveAmplitude / 2), steadyWindow)
  return {
    linear: {
      limitDb: 0.1,
      drives: [0.25, 0.5],
      measuredDb: round(db(high / low), 3),
      expectedDb: round(db(2), 3),
      smallSignalGainDb: round(db(high / 0.5) - db(CHAIN_GAIN * Math.SQRT2), 3),
      smallSignalGain: round(high / 0.5, 5),
    },
    drive: {
      inputPeak: round(inputPeak, 3),
      outputDb: round(db(steady / inputPeak), 2),
      expectedOutputDb: round(expectedOutputDb, 2),
      steadyPeak: round(steady, 4),
      steadyTone: round(steadyTone, 4),
      attackPeakFirst5Ms: round(attack, 4),
      limitPeak: 1,
      gainReductionDb: round(db(inputPeak) - db(steady), 2),
      expectedGainReductionDb: round(reduction, 2),
      limitDb: 1.5,
      controlSteadyPeak: round(controlSteady, 4),
      controlGainReductionDb: round(db(inputPeak) - db(controlSteady), 2),
      measuredRatio: round(db(0.5) / db(halfSteady / steady), 1),
      expectedRatio: 20,
    },
  }
}

/** Level, trim, and master each at three settings; the output must follow the setting within 0.1 dB. */
async function levels(): Promise<object> {
  const run = async (name: 'level' | 'trim' | 'master', apply: (engine: MixerAudioEngine, value: number) => void) => {
    const settings = [1, 0.5, 0.25]
    const scenario = await Scenario.create(1.9)
    scenario.issue(scenario.engine.setCrossfader(0))
    scenario.issue(scenario.engine.setMaster(1))
    scenario.issue(scenario.engine.loadBuffer('A', signalBuffer(scenario.context, 4, { hz: 1000, amplitude: 0.25 })))
    settings.forEach((value, index) => {
      scenario.at(index * 0.6, () => { apply(scenario.engine, value) })
    })
    scenario.at(0, () => { scenario.issue(scenario.engine.play('A')) })
    const x = await scenario.render()
    const read = (index: number) => amplitudeAt(x, 1000, { from: index * 0.6 + 0.25, to: index * 0.6 + 0.6 })
    const reference = read(0)
    return {
      name,
      settings,
      measuredDb: settings.map((_, index) => round(db(read(index) / reference), 3)),
      expectedDb: settings.map((value) => round(db(value), 3)),
      absoluteGain: round(reference / (0.25 * CHAIN_GAIN), 4),
    }
  }
  return {
    limitDb: 0.1,
    cases: [
      await run('level', (engine, value) => { engine.setLevel('A', value) }),
      await run('trim', (engine, value) => { engine.setTrim('A', value) }),
      await run('master', (engine, value) => { engine.setMaster(value) }),
    ],
  }
}

type Check = () => Promise<object>
const checks: Record<string, Check> = { startStop, seek, loop, pitch, crossfader, gainSteps, eqFilter, limiter, levels }

async function runAudioChecks(): Promise<Record<string, unknown>> {
  const report: Record<string, unknown> = { sampleRate: SAMPLE_RATE, method: 'MixerAudioEngine rendered in OfflineAudioContexts, read from destination' }
  for (const [name, check] of Object.entries(checks)) {
    try { report[name] = await check() } catch (error) { report[name] = fail(error) }
  }
  return report
}

declare global {
  interface Window { runAudioChecks: typeof runAudioChecks }
}

window.runAudioChecks = runAudioChecks
