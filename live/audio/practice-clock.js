// Map a graph's sample indices to the renderer's performance.now() domain.
// Only the graph clock and sample rate set the horizontal distance between samples.
export function createSampleClock(rate) {
  let origin,
    lastSync = -Infinity
  const observations = []
  return {
    block(end, contextSeconds, observedMs, sampleZeroSeconds = 0) {
      const offset = observedMs - (contextSeconds - sampleZeroSeconds) * 1000
      let reset = false
      if (observedMs - lastSync >= 250) {
        if (origin === undefined || Math.abs(offset - origin) > 100) {
          reset = origin !== undefined
          origin = offset
          observations.length = 0
        }
        observations.push(offset)
        if (observations.length > 9) observations.shift()
        const sorted = observations.slice().sort((a, b) => a - b)
        const target = sorted[sorted.length >> 1]
        const step = Math.min(1, (observedMs - lastSync) * 0.001)
        origin += Math.max(-step, Math.min(step, target - origin))
        lastSync = observedMs
      }
      return {
        originMs: origin,
        endMs: origin + (end * 1000) / rate,
        observedMs,
        reset,
      }
    },
  }
}

export function sampleWallMs(sample, rate, timing) {
  return timing.originMs + (sample * 1000) / rate
}
