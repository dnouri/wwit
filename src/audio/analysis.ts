import type { AnalysisResult } from './types'

let worker: Worker | null = null
const pending = new Map<string, { resolve: (result: AnalysisResult) => void; reject: (error: Error) => void }>()

function getWorker() {
  if (!worker) {
    worker = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (event) => {
      const request = pending.get(event.data.id)
      if (!request) return
      pending.delete(event.data.id)
      if (event.data.error) request.reject(new Error(event.data.error))
      else request.resolve(event.data.result)
    }
    worker.onerror = () => {
      for (const request of pending.values()) request.reject(new Error('The analysis worker stopped unexpectedly.'))
      pending.clear()
      worker?.terminate()
      worker = null
    }
  }
  return worker
}

export function analyzeSamples(samples: Float32Array, sampleRate: number): Promise<AnalysisResult> {
  const id = crypto.randomUUID()
  const copy = new Float32Array(samples)
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    getWorker().postMessage({ id, samples: copy, sampleRate }, [copy.buffer])
  })
}
