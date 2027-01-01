// Judges the raw numbers that src/audio-checks/main.ts measures. Every rule quotes what it measured next to what it
// expected, so a failure explains itself. A positive control that does not register makes its check inconclusive.

const percent = (value) => Number.isFinite(value) ? `${value > 0 ? '+' : ''}${value}` : String(value)
const within = (measured, expected, limit, silenceDb = -60) => expected == null || expected === -Infinity ? measured <= silenceDb : Math.abs(measured - expected) <= limit

/** A rule passes when `ok`; otherwise it records `reason` with the numbers in it. */
function judgeRules(rules) {
  const failures = []
  const summary = {}
  for (const [name, ok, reason, numbers] of rules) {
    const verdict = ok ? 'pass' : 'fail'
    summary[name] = { verdict, ...numbers }
    if (!ok) failures.push(`${name}: ${reason}`)
  }
  return { failures, summary }
}

const checkError = (report, name) => report[name]?.error ? [`The ${name} check did not run: ${report[name].error}`] : []

export function judgeAudioReport(report) {
  if (!report || typeof report !== 'object') return { ok: false, failures: ['The page returned no audio report.'], summary: {} }
  const failures = []
  const summary = {}
  /** Records a check's rules under its name, with one verdict for the whole check. */
  const add = (name, result) => {
    failures.push(...result.failures)
    summary[name] = { verdict: report[name]?.error ? 'error' : result.failures.length ? 'fail' : 'pass', rules: result.summary }
  }

  const { startStop, seek, loop, pitch, crossfader, gainSteps, eqFilter, limiter, levels } = report
  if (!startStop?.error) add('startStop', judgeRules([
    ['Start from silence has no step above the signal slope', startStop?.start?.maxStep <= startStop?.limit,
      `the largest sample step at the start was ${startStop?.start?.maxStep}, limit ${startStop?.limit} (1.5 × the slope of a ${startStop?.amplitude} sine)`, { riseMs: startStop?.start?.riseMs, onsetSeconds: startStop?.start?.onsetSeconds, maxStep: startStop?.start?.maxStep, limit: startStop?.limit }],
    ['Pause has no step above the signal slope', startStop?.stop?.maxStep <= startStop?.limit,
      `the largest sample step at the pause was ${startStop?.stop?.maxStep}, limit ${startStop?.limit}`, { fallMs: startStop?.stop?.fallMs, maxStep: startStop?.stop?.maxStep, limit: startStop?.limit, residualPeak: startStop?.stop?.residualPeak }],
    ['Pause silences the deck', Number.isFinite(startStop?.stop?.residualPeak) && startStop.stop.residualPeak < (startStop?.amplitude ?? 0) * 1e-3,
      `the output 0.3 s after the pause still peaked at ${startStop?.stop?.residualPeak}, limit ${(startStop?.amplitude ?? 0) * 1e-6}`, { residualPeak: startStop?.stop?.residualPeak }],
  ]))

  if (!seek?.error) add('seek', judgeRules([
    ['Seek while playing has no step above the signal slope', seek?.maxStep <= seek?.limit,
      `the largest sample step around the seek was ${seek?.maxStep}, limit ${seek?.limit} (1.5 × the slope of a ${seek?.amplitude} sine)`, { maxStep: seek?.maxStep, limit: seek?.limit, phaseErrorDegrees: seek?.phaseErrorDegrees }],
    ['Seek leaves the waveform within the stretcher\'s own residual', seek?.waveformError <= Math.max(0.02, 2 * seek?.waveformErrorReference),
      `the output around the seek deviated from the fitted sine by ${seek?.waveformError} of its amplitude, limit ${Math.max(0.02, 2 * seek?.waveformErrorReference)} (twice the reference residual, floor 0.02)`, { waveformError: seek?.waveformError, waveformErrorReference: seek?.waveformErrorReference }],
    ['Seek control: a raw source cut mid-cycle registers a step', seek?.control?.brokenStep > seek?.control?.limit,
      `the raw AudioBufferSourceNode cut a quarter cycle off continuity produced a step of ${seek?.control?.brokenStep}, which does not exceed the limit ${seek?.control?.limit}; the step detector would not see a discontinuity and the seek check is inconclusive`, { brokenStep: seek?.control?.brokenStep, continuousStep: seek?.control?.continuousStep, limit: seek?.control?.limit }],
  ]))

  if (!loop?.error) add('loop', judgeRules([
    ['Loop wrap has no step above the signal slope', loop?.main?.maxStep <= loop?.main?.limit,
      `the largest sample step around the wrap was ${loop?.main?.maxStep}, limit ${loop?.main?.limit} (1.5 × the slope of a ${loop?.main?.amplitude} sine)`, { maxStep: loop?.main?.maxStep, limit: loop?.main?.limit, phaseErrorDegrees: loop?.main?.phaseErrorDegrees }],
    ['Loop wrap leaves the waveform within the stretcher\'s own residual', loop?.main?.waveformError <= loop?.main?.waveformLimit,
      `the output around the wrap deviated from the fitted sine by ${loop?.main?.waveformError} of its amplitude, limit ${loop?.main?.waveformLimit}`, { waveformError: loop?.main?.waveformError, waveformLimit: loop?.main?.waveformLimit }],
    // A half-cycle wrap keeps the sample values and flips the slope, so a step detector sees only the signal's own slope. It shows as a phase reversal, which the waveform and phase detectors see.
    ['Loop control: a raw source looping half a cycle late reverses phase', Math.abs(loop?.rawHalfCycle?.phaseErrorDegrees) > 90 || loop?.rawHalfCycle?.waveformError > loop?.rawHalfCycle?.waveformLimit,
      `a raw AudioBufferSourceNode looping 1.0 s to 2.0005 s changed phase by ${percent(loop?.rawHalfCycle?.phaseErrorDegrees)}° and deviated from the fitted sine by ${loop?.rawHalfCycle?.waveformError} of its amplitude (step ${loop?.rawHalfCycle?.maxStep}, limit ${loop?.rawHalfCycle?.limit}); neither detector would see this discontinuity and the loop check is inconclusive`, { phaseErrorDegrees: loop?.rawHalfCycle?.phaseErrorDegrees, waveformError: loop?.rawHalfCycle?.waveformError, maxStep: loop?.rawHalfCycle?.maxStep }],
    ['Loop control: a raw source looping a quarter cycle late registers a step', loop?.rawQuarterCycle?.maxStep > loop?.rawQuarterCycle?.limit,
      `a raw AudioBufferSourceNode looping 1.0 s to 2.00025 s stepped ${loop?.rawQuarterCycle?.maxStep} at the wrap, which does not exceed the limit ${loop?.rawQuarterCycle?.limit}`, { maxStep: loop?.rawQuarterCycle?.maxStep, limit: loop?.rawQuarterCycle?.limit }],
    ['Loop half a cycle late is smoothed by the stretcher', loop?.halfCycleControl?.maxStep <= loop?.halfCycleControl?.limit && loop?.halfCycleControl?.waveformError <= loop?.halfCycleControl?.waveformLimit,
      `the loop of 1.0005 s stepped ${loop?.halfCycleControl?.maxStep} at the wrap (limit ${loop?.halfCycleControl?.limit}) and deviated from the fitted sine by ${loop?.halfCycleControl?.waveformError} (limit ${loop?.halfCycleControl?.waveformLimit})`, { maxStep: loop?.halfCycleControl?.maxStep, waveformError: loop?.halfCycleControl?.waveformError, phaseErrorDegrees: loop?.halfCycleControl?.phaseErrorDegrees }],
    ['Loop a quarter cycle late is smoothed by the stretcher', loop?.quarterCycleControl?.maxStep <= loop?.quarterCycleControl?.limit && loop?.quarterCycleControl?.waveformError <= loop?.quarterCycleControl?.waveformLimit,
      `the loop of 1.00025 s stepped ${loop?.quarterCycleControl?.maxStep} at the wrap (limit ${loop?.quarterCycleControl?.limit}) and deviated from the fitted sine by ${loop?.quarterCycleControl?.waveformError} (limit ${loop?.quarterCycleControl?.waveformLimit})`, { maxStep: loop?.quarterCycleControl?.maxStep, waveformError: loop?.quarterCycleControl?.waveformError, phaseErrorDegrees: loop?.quarterCycleControl?.phaseErrorDegrees }],
  ]))

  if (pitch?.error) add('pitch', judgeRules([]))
  if (!pitch?.error) {
    const rules = (pitch?.cases ?? []).map((item) => [
      `Pitch at rate ${item.rate} with key lock ${item.keyLock ? 'on' : 'off'}, ${item.inputHz} Hz`, within(item.measuredCents, item.expectedCents, item.limitCents),
      `measured ${percent(item.measuredCents)} cents (${item.measuredHz} Hz from ${item.inputHz} Hz), expected ${percent(item.expectedCents)} cents, limit ±${item.limitCents} cents`,
      { measuredCents: item.measuredCents, expectedCents: item.expectedCents, measuredHz: item.measuredHz },
    ])
    add('pitch', judgeRules(rules))
    summary.pitchMethod = pitch.method
  }

  if (crossfader?.error) add('crossfader', judgeRules([]))
  if (!crossfader?.error) {
    const rules = (crossfader?.positions ?? []).flatMap((position) => [
      [`Crossfader at ${position.position}: deck A follows cos(πf/2)`, within(position.deckA.measuredDb, position.deckA.expectedDb, crossfader.limitDb, crossfader.silenceDb),
        `deck A measured ${percent(position.deckA.measuredDb)} dB relative to its full gain, expected ${position.deckA.expectedDb == null ? 'silence' : `${percent(position.deckA.expectedDb)} dB`}, limit ±${crossfader.limitDb} dB or silence below ${crossfader.silenceDb} dB`, { measuredDb: position.deckA.measuredDb, expectedDb: position.deckA.expectedDb }],
      [`Crossfader at ${position.position}: deck B follows sin(πf/2)`, within(position.deckB.measuredDb, position.deckB.expectedDb, crossfader.limitDb, crossfader.silenceDb),
        `deck B measured ${percent(position.deckB.measuredDb)} dB relative to its full gain, expected ${position.deckB.expectedDb == null ? 'silence' : `${percent(position.deckB.expectedDb)} dB`}, limit ±${crossfader.limitDb} dB or silence below ${crossfader.silenceDb} dB`, { measuredDb: position.deckB.measuredDb, expectedDb: position.deckB.expectedDb }],
    ])
    add('crossfader', judgeRules(rules))
    summary.correlatedSum = { verdict: 'reported, not judged', measuredDb: crossfader?.correlatedSumDb, expectedDb: crossfader?.correlatedExpectedDb }
  }

  if (!gainSteps?.error) add('gainSteps', judgeRules([
    ['Crossfader moved in 0.03 increments has no step above the signal slope', gainSteps?.fader?.maxStep <= gainSteps?.fader?.limit,
      `the largest sample step while the crossfader moved was ${gainSteps?.fader?.maxStep}, limit ${gainSteps?.fader?.limit}`, { maxStep: gainSteps?.fader?.maxStep, limit: gainSteps?.fader?.limit }],
    ['EQ changed by 12 dB while playing has no step above the signal slope', gainSteps?.eq?.maxStep <= gainSteps?.eq?.limit,
      `the largest sample step across the EQ change was ${gainSteps?.eq?.maxStep}, limit ${gainSteps?.eq?.limit}`, { maxStep: gainSteps?.eq?.maxStep, limit: gainSteps?.eq?.limit }],
    ['EQ control: the 12 dB change reached the output', Math.abs(gainSteps?.eq?.gainDb) > 6,
      `the mid band changed the 1 kHz tone by only ${percent(gainSteps?.eq?.gainDb)} dB; a step detector on an unchanged signal would prove nothing`, { gainDb: gainSteps?.eq?.gainDb }],
  ]))

  if (!eqFilter?.error) add('eqFilter', judgeRules([
    ['Low shelf at −28 dB at 50 Hz against 1 kHz', within(eqFilter?.lowShelfMinus28?.measuredDb, eqFilter?.lowShelfMinus28?.expectedDb, eqFilter?.limitDb),
      `measured ${percent(eqFilter?.lowShelfMinus28?.measuredDb)} dB, setting ${eqFilter?.lowShelfMinus28?.expectedDb} dB, limit ±${eqFilter?.limitDb} dB (an ideal shelf of this design measures ${percent(eqFilter?.lowShelfMinus28?.idealBiquadDb)} dB there)`, { measuredDb: eqFilter?.lowShelfMinus28?.measuredDb, idealBiquadDb: eqFilter?.lowShelfMinus28?.idealBiquadDb }],
    ['Low shelf at +8 dB at 50 Hz against 1 kHz', within(eqFilter?.lowShelfPlus8?.measuredDb, eqFilter?.lowShelfPlus8?.expectedDb, eqFilter?.limitDb),
      `measured ${percent(eqFilter?.lowShelfPlus8?.measuredDb)} dB, setting ${percent(eqFilter?.lowShelfPlus8?.expectedDb)} dB, limit ±${eqFilter?.limitDb} dB (an ideal shelf measures ${percent(eqFilter?.lowShelfPlus8?.idealBiquadDb)} dB there)`, { measuredDb: eqFilter?.lowShelfPlus8?.measuredDb, idealBiquadDb: eqFilter?.lowShelfPlus8?.idealBiquadDb }],
    ['Filter fully closed: 10 kHz against 200 Hz', within(eqFilter?.filterClosed?.measuredDb, eqFilter?.filterClosed?.platformFilterDb, eqFilter?.limitDb),
      `measured ${percent(eqFilter?.filterClosed?.measuredDb)} dB, the same low-pass alone in this browser measures ${percent(eqFilter?.filterClosed?.platformFilterDb)} dB (a textbook one ${percent(eqFilter?.filterClosed?.textbookDb)} dB), limit ±${eqFilter?.limitDb} dB`, { measuredDb: eqFilter?.filterClosed?.measuredDb, platformFilterDb: eqFilter?.filterClosed?.platformFilterDb, textbookDb: eqFilter?.filterClosed?.textbookDb, attenuationAt10kHzDb: eqFilter?.filterClosed?.attenuationAt10kHzDb }],
  ]))

  if (!limiter?.error) add('limiter', judgeRules([
    ['Limiter is linear below the threshold', within(limiter?.linear?.measuredDb, limiter?.linear?.expectedDb, limiter?.linear?.limitDb),
      `doubling the drive from ${limiter?.linear?.drives?.join('× to ')}× changed the output by ${percent(limiter?.linear?.measuredDb)} dB, expected ${percent(limiter?.linear?.expectedDb)} dB, limit ±${limiter?.linear?.limitDb} dB`, { measuredDb: limiter?.linear?.measuredDb, smallSignalGainDb: limiter?.linear?.smallSignalGainDb }],
    ['Limiter keeps the steady output below full scale', limiter?.drive?.steadyPeak < limiter?.drive?.limitPeak,
      `with a peak of ${limiter?.drive?.inputPeak} into the limiter the steady output peaked at ${limiter?.drive?.steadyPeak}, limit ${limiter?.drive?.limitPeak}`, { inputPeak: limiter?.drive?.inputPeak, steadyPeak: limiter?.drive?.steadyPeak, outputDb: limiter?.drive?.outputDb }],
    ['Limiter steady gain reduction matches the platform compressor with the same settings', Math.abs(limiter?.drive?.gainReductionDb - limiter?.drive?.controlGainReductionDb) <= limiter?.drive?.limitDb,
      `the engine reduced the steady signal by ${percent(limiter?.drive?.gainReductionDb)} dB, and a DynamicsCompressorNode with the same settings rendered alone in this browser at the same drive reduced it by ${percent(limiter?.drive?.controlGainReductionDb)} dB, limit ±${limiter?.drive?.limitDb} dB`, { gainReductionDb: limiter?.drive?.gainReductionDb, controlGainReductionDb: limiter?.drive?.controlGainReductionDb, steadyPeak: limiter?.drive?.steadyPeak, controlSteadyPeak: limiter?.drive?.controlSteadyPeak }],
    ['Limiter attack: output in the first 5 ms stays below full scale', limiter?.drive?.attackPeakFirst5Ms < limiter?.drive?.limitPeak,
      `the attack overshoot in the first 5 ms peaked at ${limiter?.drive?.attackPeakFirst5Ms}, limit ${limiter?.drive?.limitPeak}`, { attackPeakFirst5Ms: limiter?.drive?.attackPeakFirst5Ms }],
  ]))

  // Reported, not judged: the textbook ratio-20 curve, which a browser's makeup gain moves the reading away from.
  summary.limiter.textbookCurve = { verdict: 'reported, not judged', gainReductionDb: limiter?.drive?.gainReductionDb, expectedGainReductionDb: limiter?.drive?.expectedGainReductionDb, measuredRatio: limiter?.drive?.measuredRatio, expectedRatio: limiter?.drive?.expectedRatio, smallSignalGainDb: limiter?.linear?.smallSignalGainDb }

  if (levels?.error) add('levels', judgeRules([]))
  if (!levels?.error) {
    const rules = (levels?.cases ?? []).flatMap((item) => item.settings.map((setting, index) => [
      `${item.name} at ${setting}`, within(item.measuredDb[index], item.expectedDb[index], levels.limitDb),
      `measured ${percent(item.measuredDb[index])} dB relative to ${item.settings[0]}, expected ${percent(item.expectedDb[index])} dB, limit ±${levels.limitDb} dB`, { measuredDb: item.measuredDb[index], expectedDb: item.expectedDb[index] },
    ]))
    add('levels', judgeRules(rules))
  }

  const errors = ['startStop', 'seek', 'loop', 'pitch', 'crossfader', 'gainSteps', 'eqFilter', 'limiter', 'levels'].flatMap((name) => checkError(report, name))
  failures.unshift(...errors)

  return { ok: failures.length === 0, failures, summary }
}

/** Page JavaScript that runs every check and returns a JSON-serialisable report. It fails if the runner is missing or slow. */
export const audioChecksSource = `(async () => {
  if (typeof window.runAudioChecks !== 'function') throw new Error('audio-checks.html did not install window.runAudioChecks')
  let timer
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Audio checks exceeded 5 minutes')), 300000) })
  try {
    const report = await Promise.race([window.runAudioChecks(), timeout])
    return JSON.parse(JSON.stringify(report))
  } finally {
    clearTimeout(timer)
  }
})()`
