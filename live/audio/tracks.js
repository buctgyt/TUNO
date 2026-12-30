// Identity is local to one stream. Frequency estimates themselves are never filtered.
export const HOLD_SECONDS = 0.34
const LIMIT = 15
const pitch = (hz) => 1200 * Math.log2(hz)
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x))

export function createPitchTracker(rate) {
  let active = [],
    nextId = 1,
    lastSample = -Infinity
  function reset() {
    active = []
    lastSample = -Infinity
  }
  function update(candidates, sample) {
    if (sample <= lastSample) reset()
    lastSample = sample
    active = active.filter((t) => (sample - t.sample) / rate <= HOLD_SECONDS)
    const positions = candidates.map((c) => pitch(c.hz))
    const costs = positions.map((pos, i) =>
      active.map((t) => {
        const dt = (sample - t.sample) / rate
        const predicted = t.pos + t.velocity * Math.min(dt, 0.18)
        // On a vibrato reversal the last observation can be a better guide than extrapolation.
        const distance = Math.min(
          Math.abs(pos - predicted),
          Math.abs(pos - t.pos) * 1.06,
        )
        // Short-term prediction aids crossing glides. Reject jumps that need an implausible velocity.
        if (
          distance > 82 + Math.min(55, dt * 220) ||
          Math.abs(pos - t.pos) > 55 + dt * 1050
        )
          return Infinity
        const supportChange = Math.abs((candidates[i].score ?? 0) - t.score)
        return (
          distance +
          dt * 65 +
          65 * supportChange +
          (candidates[i].inferred !== t.inferred ? 12 : 0)
        )
      }),
    )
    let best = [],
      bestCost = Infinity
    function assign(i, used, path, cost) {
      if (cost >= bestCost) return
      if (i === positions.length) {
        best = path.slice()
        bestCost = cost
        return
      }
      costs[i].forEach((value, j) => {
        if (!Number.isFinite(value) || used.has(j)) return
        used.add(j)
        path.push(j)
        assign(i + 1, used, path, cost + value)
        path.pop()
        used.delete(j)
      })
      path.push(-1)
      assign(i + 1, used, path, cost + 130)
      path.pop()
    }
    assign(0, new Set(), [], 0)
    const updated = candidates.map((c, i) => {
      const old = active[best[i]]
      const velocity = old
        ? clamp(
            ((positions[i] - old.pos) * rate) / (sample - old.sample),
            -1100,
            1100,
          )
        : 0
      return {
        id: old?.id ?? nextId++,
        sample,
        pos: positions[i],
        inferred: c.inferred,
        score: c.score ?? 0,
        velocity,
      }
    })
    const used = new Set(updated.map((t) => t.id))
    active = [...updated, ...active.filter((t) => !used.has(t.id))].slice(
      0,
      LIMIT,
    )
    return updated.map((t) => t.id)
  }
  return { update, reset }
}
