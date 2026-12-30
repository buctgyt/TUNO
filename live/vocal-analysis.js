import { midiHz, nearestNote } from '../src/audio/music/note-conversion.js'
import { pitchHz } from './audio/microphone-frame.js'

export const REPORT_VERSION = 1
const BIN = 0.02
function quantile(sorted, p) {
  const i = (sorted.length - 1) * p,
    lo = Math.floor(i)
  return sorted[lo] + (sorted[Math.ceil(i)] - sorted[lo]) * (i - lo)
}
const sort = (values) => values.sort((a, b) => a - b)
const median = (values) => quantile(sort(values), 0.5)
const cents = (a, b) => (a - b) * 100

// The boundary contour is filtered, whereas reported pitch statistics use accepted MPM frames.
function contour(frames) {
  const first = frames[0].t,
    bins = []
  for (const f of frames) {
    const idx = Math.floor((f.t - first) / BIN)
    while (bins.length <= idx) bins.push([])
    bins[idx].push(f.midi)
  }
  const raw = bins.map((b) => (b.length ? median(b) : null))
  const smooth = raw.map((_, i) =>
    median(raw.slice(Math.max(0, i - 4), i + 5).filter(Number.isFinite)),
  )
  return { first, raw, smooth }
}
function findGlides(smooth) {
  const glides = []
  let begin = 0,
    direction = 0
  function close(end) {
    if (
      direction &&
      (end - begin) * BIN >= 0.14 &&
      Math.abs(smooth[end] - smooth[begin]) >= 1.05
    )
      glides.push({ begin, end: end + 1 })
  }
  for (let i = 1; i < smooth.length; i++) {
    const d = smooth[i] - smooth[i - 1]
    const sign = Math.abs(d) >= 0.005 && Math.abs(d) <= 0.8 ? Math.sign(d) : 0
    if (sign !== direction) {
      close(i - 1)
      begin = i - 1
      direction = sign
    }
  }
  close(smooth.length - 1)
  return glides
}
function noteCuts(smooth, lo, hi) {
  const cuts = [lo]
  let anchor = median(smooth.slice(lo, Math.min(hi, lo + 9))),
    pending = -1,
    proposal = null
  for (let i = lo; i < hi; i++) {
    const next = Math.round(smooth[i])
    if (next === Math.round(anchor) || Math.abs(smooth[i] - anchor) < 0.68) {
      pending = -1
      continue
    }
    if (pending < 0 || proposal !== next) {
      pending = i
      proposal = next
    }
    if (i - pending >= 4) {
      if (pending > cuts.at(-1)) cuts.push(pending)
      anchor = median(smooth.slice(pending, i + 1))
      pending = -1
    }
  }
  return cuts
}
// Detrended normalized autocorrelation on uninterrupted, uniformly spaced 20 ms observations.
function periodicWindow(x) {
  const n = x.length,
    center = (n - 1) / 2,
    mean = x.reduce((a, b) => a + b, 0) / n
  let xy = 0,
    xx = 0
  for (let i = 0; i < n; i++) {
    xy += (i - center) * (x[i] - mean)
    xx += (i - center) ** 2
  }
  const y = x.map((v, i) => 100 * (v - mean - ((i - center) * xy) / xx))
  const ordered = sort([...y]),
    depth = (quantile(ordered, 0.95) - quantile(ordered, 0.05)) / 2
  if (depth < 10 || depth > 150) return null
  const r = [0]
  for (let lag = 1; lag <= 15; lag++) {
    let a = 0,
      b = 0,
      ab = 0
    for (let i = lag; i < n; i++) {
      const u = y[i],
        v = y[i - lag]
      ab += u * v
      a += u * u
      b += v * v
    }
    r.push(ab / Math.sqrt(a * b || 1))
  }
  for (let lag = 6; lag <= 14; lag++) {
    if (r[lag] < 0.72 || r[lag] < r[lag - 1] || r[lag] <= r[lag + 1]) continue
    const denom = 2 * (2 * r[lag] - r[lag - 1] - r[lag + 1])
    const period = lag + (denom ? (r[lag + 1] - r[lag - 1]) / denom : 0)
    const hz = 1 / (period * BIN)
    if (hz >= 3.5 && hz <= 9 && n / period >= 3)
      return { hz, depthCents: depth }
  }
  return null
}
function vibrato(bins) {
  const observations = []
  let chunk = []
  function evaluate() {
    if (chunk.length >= 32) {
      const result = periodicWindow(chunk)
      if (result) observations.push(result)
    }
    chunk = []
  }
  for (const x of bins) {
    if (x === null) evaluate()
    else {
      chunk.push(x)
      if (chunk.length === 64) evaluate()
    }
  }
  evaluate()
  if (!observations.length) return null
  return {
    hz: median(observations.map((v) => v.hz)),
    depthCents: median(observations.map((v) => v.depthCents)),
    windows: observations.length,
  }
}

export function createVocalAnalysis({
  rate,
  hop = 256,
  samples,
  firstSample = 0,
  startSec = 0,
  clarity = 0.9,
  minHz = 60,
  maxHz = 1500,
  algorithmVersion,
}) {
  const legacyLimits = {clarity, minHz, maxHz}
  const length = samples / rate,
    step = hop / rate,
    notes = [],
    distribution = new Map()
  let phrase = [],
    lastSample = null,
    frames = 0,
    validFrames = 0,
    voicedSec = 0,
    rawLow = Infinity,
    rawHigh = -Infinity
  function finishPhrase() {
    if (!phrase.length) return
    const { first, raw, smooth } = contour(phrase)
    const spans = []
    function steady(lo, hi) {
      if (lo >= hi) return
      const cuts = noteCuts(smooth, lo, hi)
      cuts.forEach((begin, i) =>
        spans.push({ begin, end: cuts[i + 1] ?? hi, kind: 'note' }),
      )
    }
    let pos = 0
    for (const g of findGlides(smooth)) {
      steady(pos, g.begin)
      spans.push({ ...g, kind: 'glide' })
      pos = g.end
    }
    steady(pos, raw.length)
    let cursor = 0
    for (const { begin, end, kind } of spans) {
      const lo = cursor
      while (
        cursor < phrase.length &&
        Math.floor((phrase[cursor].t - first) / BIN) < end
      )
        cursor++
      const rows = phrase.slice(lo, cursor)
      if (!rows.length) continue
      const pitches = rows.map((f) => f.midi),
        sorted = sort([...pitches]),
        midi = quantile(sorted, 0.5)
      const start = Math.max(0, rows[0].t - step / 2),
        stop = Math.min(length, rows.at(-1).t + step / 2),
        duration = stop - start
      if (duration <= 0) continue
      const validSec = rows.reduce((sum, f) => sum + f.weight, 0),
        validRatio = Math.min(1, validSec / duration)
      const hz =
          (midiHz(sorted[(sorted.length - 1) >> 1]) +
            midiHz(sorted[sorted.length >> 1])) /
          2,
        semitone = Math.round(midi)
      const q05 = quantile(sorted, 0.05),
        q95 = quantile(sorted, 0.95)
      const reasons = []
      if (duration < 0.1) reasons.push('片段过短')
      if (validRatio < 0.8) reasons.push('有效检测稀疏')
      if (kind === 'note' && Math.abs(midi - semitone) > 0.46)
        reasons.push('接近两音分界')
      const osc = kind === 'note' ? vibrato(raw.slice(begin, end)) : null
      if (kind === 'note' && q95 - q05 > 1.45 && !osc) reasons.push('音高分散')
      const margin = Math.max(1, Math.ceil(pitches.length * 0.2))
      const change = cents(
        median(pitches.slice(-margin)),
        median(pitches.slice(0, margin)),
      )
      notes.push({
        kind,
        startSec: startSec + start,
        endSec: startSec + stop,
        wavStartSec: start,
        wavEndSec: stop,
        duration,
        note: nearestNote(hz).name,
        midi,
        medianHz: hz,
        cents: cents(midi, semitone),
        spreadCents: cents(q95, q05),
        madCents: median(pitches.map((x) => Math.abs(cents(x, midi)))),
        validRatio,
        validSec,
        frames: rows.length,
        driftCents: kind === 'note' && duration >= 0.6 ? change : null,
        glideCents:
          kind === 'glide' ? cents(smooth[end - 1], smooth[begin]) : null,
        glideStartMidi: kind === 'glide' ? smooth[begin] : null,
        glideEndMidi: kind === 'glide' ? smooth[end - 1] : null,
        vibrato: osc,
        uncertain: reasons.length > 0,
        reasons,
      })
    }
    phrase = []
  }
  function push(row) {
    if (row.gap) {
      finishPhrase()
      return
    }
    if ((!('hz' in row) && !('correctedF0' in row)) || !Number.isFinite(row.sample)) return
    const s = row.sample - firstSample
    if (s < 0 || s >= samples || (lastSample !== null && s <= lastSample))
      return
    if (lastSample !== null && s - lastSample > hop + 1) finishPhrase()
    lastSample = s
    frames++
    const hz = pitchHz(row, algorithmVersion, legacyLimits)
    if (hz === null) return
    const t = s / rate
    if (phrase.length && t - phrase.at(-1).t > step + 0.08) finishPhrase()
    const midi = 69 + 12 * Math.log2(hz / 440),
      weight = Math.min(length, t + step / 2) - Math.max(0, t - step / 2)
    const key = Math.round(midi)
    distribution.set(key, (distribution.get(key) || 0) + weight)
    rawLow = Math.min(rawLow, hz)
    rawHigh = Math.max(rawHigh, hz)
    validFrames++
    voicedSec += weight
    phrase.push({ t, midi, weight })
  }
  return {
    push,
    finish() {
      finishPhrase()
      const reliable = notes.filter((n) => n.kind === 'note' && !n.uncertain)
      let low = null,
        high = null
      for (const n of reliable) {
        if (!low || n.midi < low.midi) low = n
        if (!high || n.midi > high.midi) high = n
      }
      const endpoint = (n) => ({
        name: n.note,
        hz: n.medianHz,
        midi: n.midi,
        startSec: n.startSec,
      })
      const review = []
      for (const [i, n] of notes.entries()) {
        const reasons = [...n.reasons]
        if (n.driftCents !== null && Math.abs(n.driftCents) >= 25)
          reasons.push('长音首尾有变化')
        if (n.kind === 'glide') reasons.push('连续滑音')
        if (n.kind === 'note' && n.spreadCents >= 60 && !n.vibrato)
          reasons.push('音高起伏较大')
        if (reasons.length) review.push({ index: i, reasons })
      }
      return {
        version: REPORT_VERSION,
        frames,
        validFrames,
        voicedSec,
        trackDuration: length,
        clarity,
        hop,
        rate,
        observedHz: validFrames ? [rawLow, rawHigh] : null,
        range: low
          ? {
              low: endpoint(low),
              high: endpoint(high),
              semitones: high.midi - low.midi,
            }
          : null,
        distribution: [...distribution]
          .sort(([a], [b]) => a - b)
          .map(([midi, seconds]) => ({
            midi,
            note: nearestNote(midiHz(midi)).name,
            seconds,
          })),
        stabilityMadCents: reliable.length
          ? median(reliable.map((n) => n.madCents))
          : null,
        notes,
        review,
      }
    },
  }
}
