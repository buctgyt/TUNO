import { createAnalyzer, HOP } from '../audio/pitch.js'
import { createVocalAnalysis } from '../vocal-analysis.js'
import { midiHz } from '../../src/audio/music/note-conversion.js'

export function syntheticReport(parts, rate = 48000) {
  const mpm = createAnalyzer(rate),
    samples = parts.reduce((sum, p) => sum + Math.round(p.sec * rate), 0)
  const report = createVocalAnalysis({ rate, hop: HOP, samples })
  const pcm = new Float32Array(samples)
  let pos = 0,
    phase = 0,
    state = 73
  for (const part of parts) {
    const n = Math.round(part.sec * rate)
    for (let i = 0; i < n; i++) {
      const t = i / rate
      let hz = part.hz ?? (part.midi !== undefined ? midiHz(part.midi) : 0)
      hz *=
        2 **
        (((part.vibrato ?? 0) * Math.sin(2 * Math.PI * (part.speed ?? 5) * t) +
          ((part.glide ?? 0) * i) / n) /
          1200)
      phase += (2 * Math.PI * hz) / rate
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      pcm[pos++] = hz
        ? 0.22 * Math.sin(phase) + 0.055 * Math.sin(2 * phase)
        : part.noise
          ? (state / 2 ** 32 - 0.5) * 0.08
          : 0
    }
  }
  for (let i = 0; i < samples; i += 512)
    for (const f of mpm.push(pcm.subarray(i, i + 512), i).results)
      report.push(f)
  return report.finish()
}
