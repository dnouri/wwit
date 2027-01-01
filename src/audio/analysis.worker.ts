import { analyzeChannelData } from 'realtime-bpm-analyzer/node'

interface AnalyzeMessage {
  id: string
  samples: Float32Array
  sampleRate: number
}

function estimateBeatOffset(samples: Float32Array, sampleRate: number, bpm: number) {
  const hop = 512
  const frame = 1024
  const period = 60 / bpm
  const filtered = new Float32Array(samples.length)
  const alpha = 1 - Math.exp((-2 * Math.PI * 180) / sampleRate)
  let previous = 0
  for (let i = 0; i < samples.length; i += 1) {
    previous += alpha * (samples[i] - previous)
    filtered[i] = previous
  }

  const frames = Math.max(0, Math.floor((samples.length - frame) / hop))
  if (frames < 8) return 0
  const energy = new Float32Array(frames)
  for (let i = 0; i < frames; i += 1) {
    const start = i * hop
    let sum = 0
    for (let j = 0; j < frame; j += 4) sum += filtered[start + j] ** 2
    energy[i] = Math.sqrt(sum / (frame / 4))
  }

  const flux = new Float32Array(frames)
  for (let i = 2; i < frames; i += 1) {
    const localAverage = (energy[i - 1] + energy[i - 2] + energy[i - 3] + 1e-8) / 3
    flux[i] = Math.max(0, energy[i] - localAverage)
  }

  const candidates: Array<{ time: number; strength: number }> = []
  for (let i = 2; i < frames - 2; i += 1) {
    if (flux[i] > flux[i - 1] && flux[i] >= flux[i + 1] && flux[i] > 0.00005) {
      candidates.push({ time: (i * hop + frame / 2) / sampleRate, strength: flux[i] })
    }
  }
  if (!candidates.length) return 0

  const strengths = candidates.map((candidate) => candidate.strength).sort((a, b) => a - b)
  const threshold = strengths[Math.floor(strengths.length * 0.55)]
  const onsets = candidates.filter((candidate) => candidate.strength >= threshold).slice(0, 1400)
  const anchors = [...candidates].sort((a, b) => b.strength - a.strength).slice(0, 72)
  let bestPhase = 0
  let bestScore = -Infinity

  for (const anchor of anchors) {
    const phase = ((anchor.time % period) + period) % period
    let score = 0
    for (const onset of onsets) {
      const angle = (2 * Math.PI * (onset.time - phase)) / period
      score += onset.strength * (0.35 + 0.65 * Math.cos(angle))
    }
    // Prefer an early grid when two phases are effectively identical.
    score -= phase * 1e-7
    if (score > bestScore) {
      bestScore = score
      bestPhase = phase
    }
  }
  return bestPhase
}

self.onmessage = async (event: MessageEvent<AnalyzeMessage>) => {
  const { id, samples, sampleRate } = event.data
  try {
    const reading = await analyzeChannelData(samples, sampleRate)
    if (!reading) {
      self.postMessage({ id, error: 'No steady tempo found. Tap BPM or enter it manually.' })
      return
    }
    self.postMessage({
      id,
      result: {
        bpm: reading.bpm,
        bpmExact: reading.bpmExact,
        confidence: reading.confidence,
        beatOffset: estimateBeatOffset(samples, sampleRate, reading.bpmExact),
      },
    })
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : 'Tempo analysis failed.' })
  }
}
