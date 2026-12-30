import { createAnalyzer, HOP } from '../audio/pitch.js'
import { createVocalAnalysis } from '../vocal-analysis.js'
import { createPitchSeries, compareMelody } from '../melody/compare.js'
import { readMidi } from '../melody/midi.js'
import { midiHz } from '../../src/audio/music/note-conversion.js'

function variable(n) {
  const out = [n & 127]
  while ((n = Math.floor(n / 128))) out.unshift((n & 127) | 128)
  return out
}
export function makeMidi(notes) {
  const events = [
    [0, [255, 81, 3, 15, 66, 64]],
    [0, [255, 6, 1, 65]],
  ]
  for (const { start, duration, midi } of notes) {
    events.push(
      [Math.round(start * 1000), [144, midi, 90]],
      [Math.round((start + duration) * 1000), [128, midi, 0]],
    )
  }
  events.sort((a, b) => a[0] - b[0])
  const track = []
  let t = 0
  for (const [at, data] of events) {
    track.push(...variable(at - t), ...data)
    t = at
  }
  track.push(0, 255, 47, 0)
  const length = Buffer.alloc(4)
  length.writeUInt32BE(track.length)
  return Buffer.concat([
    Buffer.from('MThd'),
    Buffer.from([0, 0, 0, 6, 0, 0, 0, 1, 3, 232]),
    Buffer.from('MTrk'),
    length,
    Buffer.from(track),
  ])
}
export function analyzePcm(pcm, rate) {
  const opts = {
    rate,
    hop: HOP,
    samples: pcm.length,
    firstSample: 0,
    startSec: 0,
    clarity: 0.9,
    minHz: 60,
    maxHz: 1500,
  }
  const series = createPitchSeries(opts),
    vocal = createVocalAnalysis(opts),
    mpm = createAnalyzer(rate)
  for (let i = 0; i < pcm.length; i += 512)
    for (const f of mpm.push(pcm.subarray(i, i + 512), i).results) {
      series.push(f)
      vocal.push(f)
    }
  return { series: series.finish(), segments: vocal.finish().notes }
}
export function knownSinging() {
  const cases = [
    { label: '正确', midi: 60 },
    { label: '偏高', midi: 62, cents: 63 },
    { label: '偏低', midi: 65, cents: -58 },
    { label: '八度', midi: 65, cents: 1200 },
    { label: '提前', midi: 64, delay: -0.14 },
    { label: '延迟', midi: 67, delay: 0.16 },
    { label: '漏唱', midi: 69, silent: true },
    { label: '颤音', midi: 69, vibrato: 65 },
    { label: '滑音', midi: 62, glide: 380 },
  ].map((n, i) => ({ ...n, start: 0.5 + i * 1.6, duration: 1.1 }))
  const speed = 1.25,
    offset = 0.42,
    rate = 44100
  const pcm = new Float32Array(14 * rate)
  for (const n of cases) {
    if (n.silent) continue
    const first = Math.round((offset + n.start / speed + (n.delay || 0)) * rate)
    const count = Math.round((n.duration / speed) * rate)
    let phase = 0
    for (let i = 0; i < count; i++) {
      const cents =
        (n.cents || 0) +
        (n.vibrato || 0) * Math.sin((2 * Math.PI * 5.5 * i) / rate) +
        ((n.glide || 0) * i) / count
      phase += (2 * Math.PI * midiHz(n.midi + cents / 100)) / rate
      const value = 0.25 * Math.sin(phase) + 0.05 * Math.sin(phase * 2)
      pcm[first + i] = Math.round(32768 * value) / 32768
    }
  }
  const midi = makeMidi(cases),
    score = readMidi(midi)[0],
    { series, segments } = analyzePcm(pcm, rate)
  const config = { offset, speed, confirmed: true }
  return {
    cases,
    midi,
    pcm,
    rate,
    score,
    series,
    segments,
    config,
    result: compareMelody(score, series, segments, config),
  }
}
