import { midiHz } from '../../src/audio/music/note-conversion.js'
import { supportsUncertainPitch, pitchHz } from '../audio/microphone-frame.js'

export const ranges = {
  offset: [-86400, 86400],
  speed: [0.1, 8],
  cents: [1, 200],
  wrong: [50, 1200],
  rhythmMs: [1, 1000],
  minCoverage: [0.05, 1],
  edgeMs: [0, 250],
}
export const defaults = {
  offset: 0,
  speed: 1,
  cents: 35,
  wrong: 90,
  rhythmMs: 100,
  minCoverage: 0.45,
  edgeMs: 40,
  confirmed: false,
  excluded: [],
}
export function settings(value = {}) {
  const out = { ...defaults, ...value }
  for (const [k, [lo, hi]] of Object.entries(ranges)) {
    if (!Number.isFinite(out[k]) || out[k] < lo || out[k] > hi)
      throw Error('参数超出范围 · ' + k)
  }
  if (out.wrong <= out.cents) throw Error('错音阈值须大于音准容差')
  if (
    typeof out.confirmed !== 'boolean' ||
    !Array.isArray(out.excluded) ||
    out.excluded.some((i) => !Number.isSafeInteger(i) || i < 0)
  )
    throw Error('对齐确认状态无效')
  return Object.fromEntries(Object.keys(defaults).map((k) => [k, out[k]]))
}
export function lowerBound(arr, value, key = (x) => x) {
  let lo = 0,
    hi = arr.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (key(arr[mid]) < value) lo = mid + 1
    else hi = mid
  }
  return lo
}
// Compact archive projection. Null F0 is an observed unvoiced frame; absent hops stay absent.
export function createPitchSeries({
  rate,
  hop,
  samples,
  firstSample,
  startSec,
  clarity,
  minHz,
  maxHz,
  algorithmVersion,
}) {
  const legacyLimits = {clarity, minHz, maxHz}
  const canonical = algorithmVersion !== undefined
  const correctedF0 = [], octaveCorrections = [], octaveSteps = [], uncertain = []
  const times = [],
    pitches = []
  let previous = -1
  return {
    push(row) {
      if ((!('hz' in row) && !('correctedF0' in row)) || !Number.isFinite(row.sample)) return
      const s = row.sample - firstSample
      if (s < 0 || s >= samples || s <= previous) return
      previous = s
      times.push(startSec + s / rate)
      const hz = pitchHz(row, algorithmVersion, legacyLimits)
      pitches.push(hz === null ? NaN : 69 + 12 * Math.log2(hz / 440))
      if (canonical) {
        correctedF0.push(hz ?? NaN)
        octaveCorrections.push(row.octaveCorrection)
        octaveSteps.push(Number(row.octaveStep))
        if (supportsUncertainPitch(algorithmVersion)) uncertain.push(Number(row.voicingState === 'uncertain'))
      }
    },
    finish() {
      return {
        frames: times.length,
        rate,
        hop,
        start: startSec,
        end: startSec + samples / rate,
        times: Float64Array.from(times),
        pitches: canonical ? Float64Array.from(pitches) : Float32Array.from(pitches),
        ...(supportsUncertainPitch(algorithmVersion) && {uncertain: Uint8Array.from(uncertain)}),
        ...(canonical && {correctedF0:Float64Array.from(correctedF0),
          octaveCorrections:Int8Array.from(octaveCorrections), octaveSteps:Uint8Array.from(octaveSteps)}),
      }
    },
  }
}
const median = (a) => {
  if (!a.length) return null
  a.sort((x, y) => x - y)
  return (a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2
}
export function compareMelody(score, series, segments, options = {}) {
  const cfg = settings(options),
    excluded = new Set(cfg.excluded)
  const shift = (series.offsetMs || 0) / 1000,
    step = series.hop / series.rate
  const notes = score.events
    .filter((e) => e.midi !== null)
    .map((e, i) => ({
      index: i,
      referenceReason: e.referenceReason || '',
      name: e.name,
      midi: e.midi,
      start: cfg.offset + e.start / cfg.speed,
      end: cfg.offset + (e.start + e.duration) / cfg.speed,
    }))
  const onsets = segments.filter((n) => n.kind === 'note' && !n.uncertain)
  const glides = segments.filter((n) => n.kind === 'glide')
  const sum = {
    total: notes.length,
    evaluated: 0,
    pending: 0,
    inTune: 0,
    missed: 0,
    rhythmHits: 0,
    rhythmKnown: 0,
    voicedSec: 0,
    interiorSec: 0,
  }
  for (const [i, n] of notes.entries()) {
    const duration = n.end - n.start,
      trim = Math.min(duration * 0.2, cfg.edgeMs / 1000)
    const a = n.start + trim - shift,
      b = n.end - trim - shift
    let uncertainSec = 0, observed = 0,
      voiced = 0
    const values = []
    for (
      let j = lowerBound(series.times, a - step / 2);
      j < series.frames && series.times[j] < b + step / 2;
      j++
    ) {
      const t = series.times[j],
        weight = Math.max(
          0,
          Math.min(b, t + step / 2) - Math.max(a, t - step / 2),
        )
      observed += weight
      if (series.uncertain?.[j]) uncertainSec += weight
      if (weight > 0 && Number.isFinite(series.pitches[j])) {
        voiced += weight
        values.push(series.pitches[j])
      }
    }
    const eligibleSec = Math.max(0, b - a - uncertainSec)
    const center = median(values),
      delta = center === null ? null : 100 * (center - n.midi)
    Object.assign(n, {
      hz: center === null ? null : midiHz(center),
      cents: delta,
      coverage: eligibleSec > 0 ? Math.min(1, voiced / eligibleSec) : 0,
      observed: Math.min(1, observed / (b - a)),
      mad:
        center === null
          ? null
          : median(values.map((v) => Math.abs(100 * (v - center)))),
      onsetMs: null,
      rhythm: '待确认',
      status: '待确认',
      reason: '',
    })
    const g = glides[lowerBound(glides, a, (n) => n.endSec)]
    const overlap = g
      ? Math.max(0, Math.min(g.endSec, b) - Math.max(g.startSec, a))
      : 0
    if (!cfg.confirmed) n.reason = '尚未确认对齐'
    else if (n.referenceReason) n.reason = n.referenceReason
    else if (excluded.has(i)) n.reason = '手动标记'
    else if (
      n.start < series.start + shift - step ||
      n.end > series.end + shift + step
    )
      n.reason = '超出麦克风录音'
    else if (n.observed < 0.9 || b - a < 3 * step) n.reason = '检测时间覆盖不足'
    else if (uncertainSec > 0 && observed - uncertainSec < 0.9 * (b - a))
      n.reason = '麦克风音高判决不确定'
    else {
      // A measurable aligned interval still contributes its time if its pitch is ambiguous.
      sum.voicedSec += voiced
      sum.interiorSec += eligibleSec
      if (overlap > (b - a) * 0.4) n.reason = '滑音占据主要音段'
      else if (voiced > 0 && n.coverage < cfg.minCoverage)
        n.reason = '有效发声过短'
    }
    if (n.reason) {
      sum.pending++
      continue
    }
    sum.evaluated++
    if (center === null) {
      n.status = '漏唱'
      sum.missed++
      continue
    }
    if (Math.abs(delta) <= cfg.cents) {
      n.status = '命中'
      sum.inTune++
    } else if (Math.abs(delta) >= cfg.wrong) n.status = '错音'
    else n.status = delta > 0 ? '偏高' : '偏低'
    // Disjoint midpoint-bounded windows prevent a single onset from matching two targets.
    const radius = Math.min(0.5, duration * 0.6)
    const lo =
      Math.max(
        n.start - radius,
        i ? (notes[i - 1].start + n.start) / 2 : -Infinity,
      ) - shift
    const hi =
      Math.min(
        n.start + radius,
        i + 1 < notes.length ? (notes[i + 1].start + n.start) / 2 : Infinity,
      ) - shift
    const candidates = []
    for (
      let j = lowerBound(onsets, lo, (x) => x.startSec);
      j < onsets.length && onsets[j].startSec < hi;
      j++
    ) {
      const seg = onsets[j]
      if (
        seg.endSec > a &&
        seg.startSec < b &&
        Math.abs(seg.midi - center) < 0.75
      )
        candidates.push(seg)
    }
    if (candidates.length === 1) {
      const onset = candidates[0].startSec
      // A phrase starting at the recording boundary or after a PCM gap has no observed attack.
      const prior = lowerBound(series.times, onset - 0.035)
      const after = lowerBound(series.times, onset)
      if (
        after >= series.frames ||
        after - prior < Math.max(1, Math.floor(0.035 / step) - 1)
      )
        continue
      n.onsetMs = (onset + shift - n.start) * 1000
      sum.rhythmKnown++
      if (Math.abs(n.onsetMs) <= cfg.rhythmMs) {
        sum.rhythmHits++
        n.rhythm = '合拍'
      } else n.rhythm = n.onsetMs < 0 ? '提前' : '延迟'
    }
  }
  return {
    notes,
    summary: {
      ...sum,
      pitchAccuracy: sum.evaluated ? sum.inTune / sum.evaluated : null,
      rhythmAccuracy: sum.rhythmKnown ? sum.rhythmHits / sum.rhythmKnown : null,
      missRate: sum.evaluated ? sum.missed / sum.evaluated : null,
      coverage: sum.interiorSec ? sum.voicedSec / sum.interiorSec : null,
    },
  }
}
