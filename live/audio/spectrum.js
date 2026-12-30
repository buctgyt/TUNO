import FFT from 'fft.js'
import { nearestNote } from '../../src/audio/music/note-conversion.js'
import { rankCandidates } from './candidates.js'
import { createPitchTracker } from './tracks.js'

const BANDS = 240
const DB_FLOOR = -96
const toDb = (amplitude) => 20 * Math.log10(Math.max(amplitude, 1e-6))

export function createSpectrumAnalyzer(rate, rank = rankCandidates, overlapFactor = 0) {
  const size =
    2 ** Math.max(11, Math.min(14, Math.round(Math.log2(rate * 0.0853))))
  const binHz = rate / size
  const hop = overlapFactor ? size / overlapFactor : rate / 12
  const lowHz = 45,
    highHz = Math.min(8000, (size / 2 - 1) * binHz)
  const maxBin = Math.floor(highHz / binHz)
  const minBin = Math.max(1, Math.ceil(lowHz / binHz))
  const fft = new FFT(size)
  const tracker = createPitchTracker(rate)
  const ring = new Float32Array(size)
  const window = Float32Array.from(
    { length: size },
    (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size),
  )
  const input = new Float64Array(size),
    complex = new Float64Array(2 * size)
  const db = new Float32Array(maxBin + 2)
  const histogram = new Uint32Array(121)
  const bandEdges = Float64Array.from(
    { length: BANDS + 1 },
    (_, i) => (lowHz * (highHz / lowHz) ** (i / BANDS)) / binHz,
  )
  let write = 0,
    filled = 0,
    expected = null,
    lastFFT = -Infinity,
    previous = []

  function analyze(end) {
    for (let i = 0; i < size; i++)
      input[i] = ring[(write + i) % size] * window[i]
    fft.realTransform(complex, input)
    histogram.fill(0)
    let highest = -120
    for (let k = 0; k < db.length; k++) {
      // Positive-frequency sinusoid amplitude, corrected for the periodic Hann's 0.5 gain.
      db[k] = toDb((Math.hypot(complex[2 * k], complex[2 * k + 1]) * 4) / size)
      if (k < minBin || k > maxBin) continue
      highest = Math.max(highest, db[k])
      histogram[Math.max(0, Math.min(120, Math.round(db[k] + 120)))]++
    }
    let count = 0,
      noiseFloor = -120
    for (let i = 0; i < histogram.length; i++) {
      count += histogram[i]
      if (count >= (maxBin - minBin + 1) / 2) {
        noiseFloor = i - 120
        break
      }
    }
    const threshold = Math.max(-78, noiseFloor + 14, highest - 38)
    const peaks = []
    for (let k = minBin; k <= maxBin; k++) {
      const left = db[k - 1],
        center = db[k],
        right = db[k + 1]
      if (center < threshold || center <= left || center < right) continue
      // Quadratic interpolation of log magnitudes improves off-bin peak position.
      const offset = Math.max(
        -0.5,
        Math.min(0.5, (0.5 * (left - right)) / (left - 2 * center + right)),
      )
      const hz = (k + offset) * binHz,
        dbfs = center - 0.25 * (left - right) * offset
      peaks.push({ hz, dbfs, amplitude: 10 ** (dbfs / 20) })
    }
    peaks.sort((a, b) => b.amplitude - a.amplitude)
    const prominent = peaks.slice(0, 16)
    const { candidates, uncertain } = rank(prominent, binHz, previous)
    const sample = end - size / 2
    const ids = tracker.update(candidates, sample)
    candidates.forEach((c, i) => {
      c.trackId = ids[i]
    })
    previous = candidates
    const bands = new Float32Array(BANDS)
    for (let i = 0; i < BANDS; i++) {
      const lo = bandEdges[i],
        hi = bandEdges[i + 1],
        middle = (lo + hi) / 2,
        k = Math.floor(middle)
      let level = db[k] + (db[k + 1] - db[k]) * (middle - k)
      for (let j = Math.ceil(lo); j <= Math.floor(hi); j++)
        level = Math.max(level, db[j])
      bands[i] = Math.max(DB_FLOOR, level)
    }
    return {
      sample,
      time: sample / rate,
      end,
      size,
      dense: overlapFactor > 1,
      binHz,
      lowHz,
      highHz,
      bands,
      noiseFloor,
      highest,
      peaks: prominent
        .slice(0, 5)
        .map((p) => ({ hz: p.hz, dbfs: p.dbfs, note: nearestNote(p.hz).name })),
      candidates,
      uncertain: uncertain || (!candidates.length && highest > -65),
    }
  }

  return {
    push(pcm, start) {
      if (expected !== start) {
        write = 0
        filled = 0
        lastFFT = -Infinity
        previous = []
        tracker.reset()
      }
      expected = start + pcm.length
      for (let i = 0; i < pcm.length; i++) {
        ring[write] = pcm[i]
        write = (write + 1) % size
      }
      filled = Math.min(size, filled + pcm.length)
      if (filled < size || expected - lastFFT < hop) return undefined
      lastFFT = expected
      return analyze(expected)
    },
  }
}
