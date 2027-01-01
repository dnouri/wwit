declare module 'signalsmith-stretch' {
  interface StretchSchedule {
    active?: boolean
    input?: number
    output?: number
    outputTime?: number
    rate?: number
    semitones?: number
    loopStart?: number
    loopEnd?: number
  }

  export interface StretchNode extends AudioWorkletNode {
    inputTime: number
    /** With a transfer list, the samples move to the audio thread instead of being copied. */
    addBuffers(buffers: Float32Array[], transfer?: ArrayBuffer[]): Promise<number>
    dropBuffers(toSeconds?: number): Promise<{ start: number; end: number }>
    start(when?: number | StretchSchedule, offset?: number, duration?: number, rate?: number, semitones?: number): Promise<StretchSchedule>
    stop(when?: number): Promise<StretchSchedule>
    schedule(change: StretchSchedule): Promise<StretchSchedule>
    setUpdateInterval(seconds: number, callback?: (time: number) => void): Promise<void>
    latency(): Promise<number>
  }

  export default function SignalsmithStretch(
    context: AudioContext,
    options?: AudioWorkletNodeOptions,
  ): Promise<StretchNode>
}
