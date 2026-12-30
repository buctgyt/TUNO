import { createMpm, defaults } from '../../src/audio/pitch/mpm.js'
import { nearestNote } from '../../src/audio/music/note-conversion.js'

import { measureLevel } from './levels.js'
import { microphoneFrame } from './microphone-frame.js'

export const WINDOW = 2048
export const HOP = defaults.hop
export const BLOCK = 512

// Worker-local sliding window. A dropped block clears all overlapping windows.
export function createAnalyzer(rate, threshold = defaults.clarityThreshold, vocal = null) {
  const config = { ...defaults, clarityThreshold: threshold }
  const detect = createMpm(WINDOW, config)
  const ring = new Float32Array(WINDOW)
  const frame = new Float32Array(WINDOW)
  let count = 0,
    next = null,
    previousHz = null

  function push(block, start, measure = false) {
    const gap = next !== null && next !== start
    if (gap) {
      vocal?.reset()
      count = 0
      previousHz = null
    }
    next = start + block.length
    const results = []
    for (let i = 0; i < block.length; i++) {
      ring[count % WINDOW] = block[i]
      count++
      if (count < WINDOW || (count - WINDOW) % HOP !== 0) continue
      const split = count % WINDOW
      frame.set(ring.subarray(split))
      frame.set(ring.subarray(0, split), WINDOW - split)
      const detectorInput = measure ? measureLevel(frame) : undefined
      const result = detect(frame, rate)
      const hz = result.predicted_f0_hz
      const end = start + i + 1
      const info = hz === null ? null : nearestNote(hz)
      // Flag ambiguous octave steps without moving the observation to another octave.
      const step =
        previousHz && hz ? Math.abs(1200 * Math.log2(hz / previousHz)) : 0
      const observation = {
        sample: end - WINDOW / 2,
        end,
        ...(measure && { detectorInput }),
        rawHz: result.raw_f0_hz,
        ...(vocal && {vocal: vocal.decide(frame, end - WINDOW / 2, result.raw_f0_hz, result.clarity, config.clarityThreshold)}),
        hz,
        clarity: result.clarity,
        midi: hz === null ? null : 69 + 12 * Math.log2(hz / 440),
        note: info?.name ?? null,
        cents: info?.cents ?? null,
        octaveStep: Math.abs(step - 1200) <= 50,
      }
      if (vocal) observation.pitch = microphoneFrame(observation, observation.sample / rate)
      results.push(observation)
      previousHz = hz
    }
    return { results, gap }
  }
  return {
    push,
    setThreshold(value) {
      vocal?.reset()
      config.clarityThreshold = value
    },
  }
}
