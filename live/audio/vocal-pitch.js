import { defaults } from '../../src/audio/pitch/mpm.js'
import { cents, midiHz, nearestNote } from '../../src/audio/music/note-conversion.js'
import { MIC_PITCH_VERSION, pitchHz, microphoneFrame } from './microphone-frame.js'

// Normalized waveform agreement at a fractional lag. Compare the same region
// for all three periods so an onset cannot win just by omitting more samples.
function agreement(frame, lag, start, end = frame.length) {
  const whole = Math.floor(lag)
  const fraction = lag - whole
  let error = 0, energy = 0
  for (let i = start; i < end; i++) {
    const a = frame[i]
    const b = frame[i - whole] * (1 - fraction) + frame[i - whole - 1] * fraction
    error += (a - b) ** 2
    energy += a * a + b * b
  }
  return energy > 0 ? 1 - error / energy : 0
}

// Goertzel magnitude on a Hann-windowed frame. Only a handful of frequencies
// discriminate the octave hypotheses; a second FFT is unnecessary.
function magnitude(windowed, hz, rate) {
  if (hz >= rate / 2) return 0
  const coefficient = 2 * Math.cos(2 * Math.PI * hz / rate)
  let a = 0, b = 0
  for (let i = 0; i < windowed.length; i++) {
    const next = windowed[i] + coefficient * a - b
    b = a
    a = next
  }
  return Math.sqrt(Math.max(0, a * a + b * b - coefficient * a * b))
}

// Subtract adjacent raw cycles to isolate the part that a raw-period model
// cannot explain. A true odd partial of the half-frequency candidate repeats
// after two raw cycles. Test that prediction against predicting zero residual.
function repeatingOddComponent(frame, period) {
  const lags = [period, 2 * period, 3 * period]
  const offsets = lags.map(Math.floor)
  const fractions = lags.map((lag, index) => lag - offsets[index])
  const first = offsets[2] + 1
  const middle = Math.floor((first + frame.length) / 2)
  function delayed(i, k) {
    const j = i - offsets[k]
    return frame[j] + fractions[k] * (frame[j - 1] - frame[j])
  }
  // Test both halves independently so that a single transient cannot carry
  // all the evidence. Each comparison uses only already-captured samples.
  for (const [start, end] of [[first, middle], [middle, frame.length]]) {
    let predictedError = 0, rawError = 0
    for (let i = start; i < end; i++) {
      const residual = frame[i] - delayed(i, 0)
      const earlier = delayed(i, 1) - delayed(i, 2)
      predictedError += (residual - earlier) ** 2
      rawError += residual ** 2
    }
    if (predictedError >= rawError) return false
  }
  return true
}

function chooseOctave(frame, windowed, rate, raw, previous, previouslyHalved, recentStrongHz) {
  const period = rate / raw
  const start = Math.ceil(2 * period) + 1
  const leap = previous && Math.abs(Math.abs(cents(raw, previous)) - 1200) <= 80
  if (start >= frame.length / 2)
    return {hz:raw, octaveAmbiguous:!!leap, octaveReason:leap ? 'octave-ambiguity' : 'raw'}
  const base = agreement(frame, period, start)
  const lower = raw / 2, upper = raw * 2
  const lowerFit = lower >= defaults.minHz ? agreement(frame, 2 * period, start) : null
  const upperFit = upper <= defaults.maxHz ? agreement(frame, period / 2, start) : null
  const choice = { hz:raw, octaveAmbiguous:false, octaveReason:'raw' }
  // A pure tone also repeats at twice its period. Require improvement AND
  // resolved odd harmonics of the lower F0 before changing the observation.
  if (lowerFit !== null && lowerFit > base + 0.001 && lower * frame.length / rate >= 4) {
    const even = magnitude(windowed, raw, rate)
    const first = magnitude(windowed, lower, rate)
    const third = magnitude(windowed, 3 * lower, rate)
    const oddSupport = even > 0 && first > even * 0.015 && third > even * 0.03
    let preferLower = oddSupport && lowerFit >= 0.9 && lowerFit - base > 0.003
    let halvesMismatch = 1 - lowerFit <= (1 - base) / 2
    // At a change in noise level, test the region around the reported sample
    // independently. History can corroborate this evidence only immediately
    // after a certified correction; it cannot choose an octave on its own.
    if (!preferLower && oddSupport && previouslyHalved && Math.abs(cents(lower, previous)) <= 50) {
      const mid = frame.length / 2
      const localStart = Math.max(start, mid - frame.length / 8)
      const localEnd = mid + frame.length / 8
      const localLower = agreement(frame, 2 * period, localStart, localEnd)
      const localBase = agreement(frame, period, localStart, localEnd)
      preferLower = localLower >= 0.9 && localLower > localBase + 0.003
      halvesMismatch = 1 - localLower <= (1 - localBase) / 2
    }
    if (preferLower) {
      // Broadband energy can clear both magnitude floors. Without a recent
      // matching pitch, require a substantial reduction in mismatch and
      // resolved odd partials (3 dB above both one-bin shoulders).
      const bin = rate / frame.length
      const resolved = (hz, peak) => peak >= Math.SQRT2 * Math.max(
        magnitude(windowed, hz - bin, rate), magnitude(windowed, hz + bin, rate))
      const confirmsHistory = recentStrongHz !== null && Math.abs(cents(lower, recentStrongHz)) <= 50
      const continuingLower = previouslyHalved && Math.abs(cents(lower, previous)) <= 50
      const signalSupport = halvesMismatch &&
        (continuingLower || (resolved(lower, first) && resolved(3 * lower, third)))
      if (confirmsHistory || signalSupport) {
        // Cross-check a decision carried by history, or one that would
        // displace a recently observed raw pitch. An unopposed, independently
        // resolved weak fundamental can still win on the first frame.
        const rawHasHistory = recentStrongHz !== null && Math.abs(cents(raw, recentStrongHz)) <= 50
        if ((signalSupport && !rawHasHistory) || repeatingOddComponent(frame, period))
          return {hz:lower, octaveAmbiguous:false, octaveReason:'longer-period-odd-harmonics'}
        if (base < 0.9) choice.octaveAmbiguous = true
      }
    } else if (third > even * 0.03 || first > even * 0.03) choice.octaveAmbiguous = true
  }
  // A persistent tone containing only even harmonics is indistinguishable
  // from the higher note. Require independent history and shorter-period fit.
  if (upperFit !== null && upperFit >= 0.96 && previous && Math.abs(cents(upper,previous)) < 65) {
    const even = magnitude(windowed, upper, rate)
    const odd = Math.max(magnitude(windowed,raw,rate), magnitude(windowed,3*raw,rate))
    if (upperFit > base + 0.003 && even > 0 && odd < even * 0.025)
      return {hz:upper, octaveAmbiguous:false, octaveReason:'shorter-period-history'}
    choice.octaveAmbiguous = true
  }
  if ((leap && base < .9) || choice.octaveAmbiguous) {
    choice.octaveAmbiguous = true
    choice.octaveReason = 'octave-ambiguity'
  }
  return choice
}

export function createVocalDecision(rate, size) {
  const hann = Float32Array.from({length:size}, (_,i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / size))
  const windowed = new Float32Array(size)
  let previous, labelMidi, strongSample, strongRms, lastRaw, weakStart, recentRms, anchorHz, noiseRms, previouslyHalved
  let uncorrectedStrongHz, uncorrectedSample
  const decay = Math.exp(-defaults.hop / (rate * .25))
  const noiseWeight = 1 - Math.exp(-defaults.hop / (rate * .060))
  function reset() {
    previous = labelMidi = null
    strongSample = -Infinity
    strongRms = 0
    lastRaw = null
    weakStart = null
    recentRms = 0
    anchorHz = null
    noiseRms = null
    previouslyHalved = false
    uncorrectedStrongHz = null
    uncorrectedSample = -Infinity
  }
  reset()
  return {
    reset,
    decide(frame, sample, raw, clarity, threshold) {
      let energy = 0, tail = 0, weightedEnergy = 0
      for (let i = 0; i < size; i++) {
        const power = frame[i] * frame[i]
        energy += power
        if (i >= size * 0.75) tail += power
        windowed[i] = frame[i] * hann[i]
        weightedEnergy += frame[i] * windowed[i]
      }
      const rms = Math.sqrt(energy / size)
      recentRms = Math.max(rms, recentRms * decay)
      // Strong attacks use an absolute floor. A subthreshold decision also
      // needs energy and periodic evidence in the current window.
      const hasEnergy = rms >= 0.0002 && Math.sqrt(4 * tail / size) >= 0.0002
      const inBand = Number.isFinite(raw) && raw >= defaults.minHz && raw <= defaults.maxHz
      if (!inBand || clarity < .65)
        noiseRms = noiseRms === null ? rms : noiseRms + noiseWeight * (rms - noiseRms)
      const strong = clarity >= threshold
      const continuing = previous !== null && (sample - strongSample) / rate <= 0.065 &&
        clarity >= Math.max(0.65, threshold - 0.14) && rms >= strongRms * 0.4 && tail > energy * 0.015
      const compatible = lastRaw !== null && inBand && Math.abs(cents(raw, lastRaw)) <= 65
      if (strong || !hasEnergy || !inBand || !compatible) weakStart = sample
      const weakAge = (sample - (weakStart ?? sample)) / rate
      lastRaw = hasEnergy && inBand ? raw : null
      let centerFit = 0, lateFit = 0
      if (!strong && hasEnergy && inBand && clarity >= Math.max(.65, threshold - .20)) {
        const lag = rate / raw
        if (lag + 1 < size * 3/8) {
          centerFit = agreement(frame, lag, size * 3/8, size * 5/8)
          lateFit = agreement(frame, lag, size * 5/8, size * 7/8)
        }
      }
      const anchored = anchorHz !== null && inBand && (sample - strongSample) / rate <= .10 &&
        Math.abs(cents(raw, anchorHz)) <= 150
      const weakOnset = compatible && weakAge >= .010 && weakAge <= .065
      const localPeriod = centerFit > .50 && lateFit > .60
      let harmonicShare = 0
      if ((anchored || weakOnset) && localPeriod) {
        // Ratio of the power near four harmonics to Hann-weighted input power.
        // A new onset needs more evidence than a recent certified note.
        let sum = 0
        for (let k = 1; k <= 4; k++) sum += magnitude(windowed, k * raw, rate) ** 2
        harmonicShare = 4 * sum / (size * weightedEnergy)
      }
      const weakAttack = harmonicShare >= (anchored ? .25 : .45) &&
        (anchored || (noiseRms !== null && rms >= 2 * noiseRms)) && rms >= recentRms * .4 && tail >= energy * .08
      const releaseSupported = rms >= recentRms * .5 || (centerFit >= .75 && lateFit >= .8)
      const candidate = hasEnergy && inBand && (strong || continuing || weakAttack)
        ? chooseOctave(frame, windowed, rate, raw, previous, previouslyHalved,
            sample - uncorrectedSample <= .065 * rate ? uncorrectedStrongHz : null) : null
      const held = candidate && continuing && releaseSupported && Math.abs(cents(candidate.hz, previous)) <= 85
      if (!candidate || candidate.octaveAmbiguous || (!strong && !held && !weakAttack)) {
        previous = labelMidi = null
        previouslyHalved = false
        if (!hasEnergy) { strongSample = uncorrectedSample = -Infinity; anchorHz = null }
        const uncertain = hasEnergy && inBand && (clarity >= Math.max(.65, threshold - .14) ||
          localPeriod || candidate?.octaveAmbiguous)
        return {correctedHz:null, voiced:false, uncertain:!!uncertain, displayNote:null, rms, octaveAmbiguous:candidate?.octaveAmbiguous ?? false,
          octaveReason:candidate?.octaveReason ?? null, gateReason:!hasEnergy ? 'low-energy' : !inBand ? 'out-of-range' :
            candidate?.octaveAmbiguous ? 'octave-conflict' : 'weak-periodicity'}
      }
      const hz = candidate.hz
      const midi = 69 + 12 * Math.log2(hz / 440)
      const octaveStep = previous !== null && Math.abs(Math.abs(cents(hz,previous)) - 1200) <= 50
      if (labelMidi === null || Math.abs(midi - labelMidi) > 0.60) labelMidi = Math.round(midi)
      if (strong) { strongSample = sample; strongRms = rms; anchorHz = hz }
      // A previous octave correction cannot independently confirm itself.
      if (strong && hz === raw) { uncorrectedSample = sample; uncorrectedStrongHz = hz }
      previous = hz
      previouslyHalved = candidate.octaveReason === 'longer-period-odd-harmonics'
      return {correctedHz:hz, voiced:true, displayNote:nearestNote(midiHz(labelMidi)).name,
        rms, octaveAmbiguous:candidate.octaveAmbiguous, octaveReason:candidate.octaveReason,
        octaveStep, gateReason:strong ? 'strong' : held ? 'continuous' : 'weak-attack'}
    }
  }
}

// Raw Worker observations remain available for diagnostics and benchmark pairing.
export function microphoneView(frame) {
  if (!frame.vocal) return frame
  const {displayNote} = frame.vocal
  const decision = frame.pitch ?? microphoneFrame(frame)
  const hz = pitchHz(decision, MIC_PITCH_VERSION)
  const nearest = hz === null ? null : nearestNote(hz)
  return {...frame, hz, note:displayNote, nearestNote:nearest?.name, cents:nearest?.cents ?? null,
    midi:hz === null ? null : 69 + 12 * Math.log2(hz / 440), octaveStep:decision.octaveStep}
}
