// Five prior 50 ms bins establish a local baseline. Use sample counts for durations.
const db = (rms) => 20 * Math.log10(Math.max(1e-9, rms))
export function createDropMonitor(events) {
  let history = [],
    energy = 0,
    count = 0,
    first = null,
    active = null
  let session,
    next,
    recoveryBins = 0
  function reset(reason) {
    if (active) active.endReason = reason
    history = []
    energy = count = recoveryBins = 0
    first = active = null
    next = undefined
  }
  function push(b) {
    if (b.key !== 'microphone') return
    if (b.session !== session || b.start !== next || b.clockReset)
      reset('discontinuity')
    session = b.session
    next = b.end
    first ??= b
    const n = b.end - b.start
    energy += b.rms ** 2 * n
    count += n
    if (count < b.rate * 0.05) return
    const level = db(Math.sqrt(energy / count))
    const onsetMs = first.originMs + (first.start * 1000) / b.rate
    const baseline =
      history.length === 5 ? [...history].sort((a, b) => a - b)[2] : null
    if (active) {
      active.minDb = Math.min(active.minDb, level)
      recoveryBins = level >= active.baselineDb - 6 ? recoveryBins + 1 : 0
      if (recoveryBins === 2) {
        active.recoveredMs = b.endMs
        active.recoveredSample = b.end
        active.endReason = 'recovered'
        active = null
        recoveryBins = 0
      }
    } else if (baseline !== null && baseline - level > 20) {
      active = {
        session,
        scene: b.scene,
        onsetMs,
        onsetSample: first.start,
        detectedMs: b.endMs,
        observedMs: b.receivedMs,
        baselineDb: baseline,
        binDb: level,
        minDb: level,
        recoveredMs: null,
        endReason: null,
        clipStartMs: onsetMs - 2000,
        clipEndMs: onsetMs + 2000,
      }
      events.push(active)
    }
    history.push(level)
    if (history.length > 5) history.shift()
    energy = count = 0
    first = null
  }
  return { push, reset }
}
