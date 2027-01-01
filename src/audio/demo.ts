export type DemoId = 'midnight' | 'chrome'

const seededRandom = (seed: number) => () => {
  seed |= 0
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

export function createDemoBuffer(context: BaseAudioContext, id: DemoId): AudioBuffer {
  const bpm = id === 'midnight' ? 120 : 126
  const beat = 60 / bpm
  const beats = 64
  const sampleRate = context.sampleRate
  const length = Math.ceil(beats * beat * sampleRate)
  const buffer = context.createBuffer(2, length, sampleRate)
  const left = buffer.getChannelData(0)
  const right = buffer.getChannelData(1)
  const random = seededRandom(id === 'midnight' ? 41 : 73)
  const roots = id === 'midnight' ? [55, 55, 65.41, 49] : [61.74, 73.42, 55, 55]

  for (let i = 0; i < length; i += 1) {
    const time = i / sampleRate
    const beatPosition = time / beat
    const beatIndex = Math.floor(beatPosition)
    const withinBeat = time - beatIndex * beat
    const bar = Math.floor(beatIndex / 4)
    const root = roots[bar % roots.length]
    const sectionEnergy = beatIndex < 8 ? 0.55 : beatIndex >= 56 ? 0.68 : 1

    // Four-on-the-floor kick with a fast downward pitch envelope.
    const kickAmp = Math.exp(-withinBeat * 15)
    const kickPhase = 2 * Math.PI * (47 * withinBeat + (112 * (1 - Math.exp(-withinBeat * 34))) / 34)
    const kick = Math.sin(kickPhase) * kickAmp * 0.82 * sectionEnergy

    // Snare on beats two and four.
    const snareBeat = beatIndex % 4 === 1 || beatIndex % 4 === 3
    const snare = snareBeat
      ? ((random() * 2 - 1) * 0.52 + Math.sin(2 * Math.PI * 184 * withinBeat) * 0.25) *
        Math.exp(-withinBeat * 23) * sectionEnergy
      : 0

    // Off-beat open hat and quieter eighth-note closed hats.
    const eighth = beat / 2
    const eighthIndex = Math.floor(time / eighth)
    const withinEighth = time - eighthIndex * eighth
    const open = eighthIndex % 2 === 1
    const noise = random() * 2 - 1
    const hat = noise * Math.exp(-withinEighth * (open ? 24 : 75)) * (open ? 0.12 : 0.055) * sectionEnergy

    // Minor-key bass sequence; the second demo uses a brighter off-beat pattern.
    const bassStep = id === 'midnight' ? beat / 2 : beat / 4
    const bassIndex = Math.floor(time / bassStep)
    const withinBass = time - bassIndex * bassStep
    const intervals = id === 'midnight' ? [1, 1, 1.1892, 1, 1.3348, 1, 1.4983, 1.1892] : [1, 1.4983, 1.1892, 1.3348]
    const bassFreq = root * 2 * intervals[bassIndex % intervals.length]
    const bassEnv = Math.min(1, withinBass * 90) * Math.exp(-withinBass * (id === 'midnight' ? 5 : 8))
    const bass = (Math.sin(2 * Math.PI * bassFreq * withinBass) + Math.sin(2 * Math.PI * bassFreq * 2 * withinBass) * 0.2) * bassEnv * 0.2

    // A quiet detuned pad gives the loops some harmonic identity.
    const chordRoot = root * 4
    const padEnv = 0.055 * (0.65 + 0.35 * Math.sin(Math.PI * (beatIndex % 4) / 4))
    const pad = (
      Math.sin(2 * Math.PI * chordRoot * time) +
      Math.sin(2 * Math.PI * chordRoot * 1.1892 * time + 0.4) * 0.65 +
      Math.sin(2 * Math.PI * chordRoot * 1.4983 * time + 0.8) * 0.55
    ) * padEnv * sectionEnergy

    const signal = kick + snare + hat + bass + pad
    const width = (hat + pad) * (id === 'midnight' ? 0.13 : 0.2)
    left[i] = Math.tanh((signal + width) * 1.05) * 0.82
    right[i] = Math.tanh((signal - width) * 1.05) * 0.82
  }

  return buffer
}

export function makeWaveformPeaks(buffer: AudioBuffer, count = 1400): Float32Array {
  const peaks = new Float32Array(count)
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) => buffer.getChannelData(index))
  const block = Math.max(1, Math.floor(buffer.length / count))
  for (let bin = 0; bin < count; bin += 1) {
    const start = bin * block
    const end = Math.min(buffer.length, start + block)
    let peak = 0
    const stride = Math.max(1, Math.floor((end - start) / 80))
    for (let i = start; i < end; i += stride) {
      for (const channel of channels) peak = Math.max(peak, Math.abs(channel[i]))
    }
    peaks[bin] = Math.min(1, peak)
  }
  return peaks
}
