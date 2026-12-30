// Scores describe spectral support for alternative F0 hypotheses, not probabilities.
import { nearestNote } from '../../src/audio/music/note-conversion.js'

const MAX_HARMONIC = 6
const centsApart = (a, b) => Math.abs(1200 * Math.log2(a / b))
function gcd(a, b) {
  while (b) [a, b] = [b, a % b]
  return a
}

export function rankCandidates(peaks, binHz, previous = []) {
  if (!peaks.length) return { candidates: [], uncertain: false }
  const totalPower = peaks.reduce((sum, p) => sum + p.amplitude ** 2, 0)
  const strongest = Math.max(...peaks.map((p) => p.amplitude))
  const hypotheses = []
  for (const peak of peaks) {
    for (let order = 1; order <= MAX_HARMONIC; order++) {
      const seed = peak.hz / order
      if (
        seed < 60 ||
        seed > 1500 ||
        hypotheses.some((h) => centsApart(h.hz, seed) < 22)
      )
        continue
      let support = 0,
        weightedHz = 0,
        weight = 0,
        fundamental = 0
      const orders = []
      const witnesses = []
      for (let h = 1; h <= MAX_HARMONIC; h++) {
        const expected = seed * h
        const tolerance = Math.min(
          seed * 0.32,
          Math.max(binHz * 0.55, expected * 0.012),
        )
        let best = null
        for (const p of peaks) {
          if (
            Math.abs(p.hz - expected) <= tolerance &&
            (!best || p.amplitude > best.amplitude)
          )
            best = p
        }
        if (!best) continue
        orders.push(h)
        witnesses.push(best)
        if (h === 1) fundamental = best.amplitude
        support += best.amplitude ** 2
        const w = best.amplitude / Math.sqrt(h)
        weightedHz += (w * best.hz) / h
        weight += w
      }
      // Multiples such as orders 2,4,6 alone support a higher F0 equally well.
      if (!fundamental && (orders.length < 2 || orders.reduce(gcd, 0) !== 1))
        continue
      // An absent fundamental inferred from just two high partials yields many
      // accidental matches in chords. Require harmonic 2 or a third witness.
      if (!fundamental && orders.length === 2 && orders[0] > 2) continue
      const hz = weightedHz / weight
      const share = support / totalPower
      // Direct peaks have already passed the FFT's noise and dynamic-range gates.
      // For virtual F0s require substantial support from more than one partial.
      const amplitudes = witnesses.map((p) => p.amplitude).sort((a, b) => b - a)
      const balance = amplitudes.length > 1 ? amplitudes[1] / amplitudes[0] : 0
      if (!fundamental && (share < 0.012 || balance < 0.08)) continue
      const continuity = previous.reduce(
        (max, c) => Math.max(max, Math.max(0, 1 - centsApart(c.hz, hz) / 80)),
        0,
      )
      const score =
        0.5 * Math.sqrt(share) +
        0.2 * Math.sqrt(fundamental / strongest) +
        0.24 * Math.min(1, (orders.length - 1) / 2) * Math.sqrt(balance) +
        (!fundamental && orders.length >= 3 ? 0.09 * balance : 0) +
        0.06 * continuity
      hypotheses.push({
        hz,
        // Two partials admit a common subharmonic as well as independent tones.
        score: !fundamental && orders.length === 2 ? score * 0.72 : score,
        orders,
        energyShare: share,
        inferred: !fundamental,
        witnesses,
      })
    }
  }
  const candidates = []
  const explained = new Set()
  while (candidates.length < 3 && hypotheses.length) {
    let best = null,
      bestScore = -Infinity
    for (const h of hypotheses) {
      if (candidates.some((c) => centsApart(c.hz, h.hz) < 30)) continue
      // Shared partials alone supply less independent evidence than a new direct peak.
      const overlap =
        h.witnesses.filter((p) => explained.has(p)).length / h.orders.length
      const adjusted = h.score * (1 - overlap * (h.inferred ? 0.55 : 0.18))
      if (adjusted > bestScore) {
        best = h
        bestScore = adjusted
      }
    }
    if (!best) break
    hypotheses.splice(hypotheses.indexOf(best), 1)
    const { witnesses, ...evidence } = best
    witnesses.forEach((p) => explained.add(p))
    candidates.push({
      ...evidence,
      score: Math.min(1, bestScore),
      note: nearestNote(best.hz).name,
    })
  }
  const [first, second] = candidates
  const uncertain =
    !!first &&
    (first.inferred ||
      first.energyShare < 0.55 ||
      (second &&
        (first.score - second.score < 0.13 || second.energyShare > 0.15)))
  return { candidates, uncertain: Boolean(uncertain) }
}
