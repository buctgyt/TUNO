import test from 'node:test'
import assert from 'node:assert/strict'
import { syntheticReport } from './vocal-fixtures.js'
import { createVocalAnalysis } from '../vocal-analysis.js'
const near = (value, truth, tolerance) =>
  assert.ok(
    Math.abs(value - truth) <= tolerance,
    `${value} vs ${truth} ±${tolerance}`,
  )

test('stored MPM on synthetic PCM: notes, robust range, histogram, cents, duration and stability', () => {
  for (const rate of [44100, 48000]) {
    const r = syntheticReport(
      [
        { sec: 0.3 },
        { hz: 220, sec: 0.85 },
        { sec: 0.22, noise: true },
        { hz: 445, sec: 1 },
        { sec: 0.3 },
      ],
      rate,
    )
    const notes = r.notes.filter((n) => !n.uncertain)
    assert.deepEqual(
      notes.map((n) => n.note),
      ['A3', 'A4'],
    )
    near(notes[0].wavStartSec, 0.3, 0.045)
    near(notes[0].duration, 0.85, 0.07)
    near(notes[1].cents, 19.56, 1)
    near(notes[1].midi, 69.1956, 0.015)
    near(notes[1].medianHz, 445, 0.3)
    near(notes[1].spreadCents, 0, 3)
    near(notes[1].driftCents, 0, 2)
    near(r.voicedSec, 1.85, 0.1)
    near(
      r.distribution.reduce((s, b) => s + b.seconds, 0),
      r.voicedSec,
      1e-8,
    )
    assert.ok(notes.every((n) => n.validRatio >= 0.95))
    assert.equal(r.range.low.name, 'A3')
    assert.equal(r.range.high.name, 'A4')
    assert.ok(r.stabilityMadCents < 2)
  }
})
test('vibrato crosses semitone boundaries without per-cycle splits; depth is one-sided', () => {
  const r = syntheticReport([{ sec: 2, hz: 330, vibrato: 65, speed: 5.5 }])
  assert.equal(r.notes.length, 1)
  const n = r.notes[0]
  assert.ok(n.vibrato)
  near(n.vibrato.hz, 5.5, 0.4)
  near(n.vibrato.depthCents, 65, 13)
  assert.ok(n.spreadCents > 90 && !n.uncertain)
})
test('continuous slide is one transition; discrete legato steps stay separate notes', () => {
  const r = syntheticReport([
    { sec: 0.65, midi: 60 },
    { sec: 0.8, midi: 60, glide: 400 },
    { sec: 0.65, midi: 64 },
  ])
  assert.deepEqual(
    r.notes.map((n) => n.kind),
    ['note', 'glide', 'note'],
  )
  near(r.notes[1].glideCents, 400, 45)
  const steps = syntheticReport([
    { sec: 0.5, midi: 60 },
    { sec: 0.45, midi: 62 },
    { sec: 0.65, midi: 64 },
  ])
  assert.deepEqual(
    steps.notes.filter((n) => !n.uncertain).map((n) => n.note),
    ['C4', 'D4', 'E4'],
  )
  const drift = syntheticReport([{ sec: 1.2, hz: 440, glide: -45 }]).notes[0]
  near(drift.driftCents, -36, 5)
  assert.equal(drift.vibrato, null)
})
test('invalid/low clarity, holes, explicit gaps, isolated octave and silence', () => {
  const analysis = createVocalAnalysis({
    rate: 10000,
    hop: 100,
    samples: 13000,
    startSec: 0.45,
    firstSample: 800,
  })
  for (let i = 0; i < 120; i++) {
    if (i === 80) analysis.push({ gap: true })
    analysis.push({
      sample: 800 + i * 100,
      hz: i === 115 ? 880 : 440,
      clarity:
        (i >= 32 && i < 37) || (i >= 67 && i < 78) || (i >= 88 && i !== 115)
          ? 0.25
          : 0.99,
    })
  }
  const r = analysis.finish()
  near(r.voicedSec, 0.725, 0.001)
  assert.ok(r.notes.some((n) => n.validRatio < 1 && n.validRatio > 0.8))
  assert.ok(r.notes.at(-1).uncertain)
  assert.equal(r.range.high.name, 'A4')
  assert.deepEqual(r.observedHz, [440, 880])
  assert.ok(
    r.notes.every((n) => Math.abs(n.startSec - n.wavStartSec - 0.45) < 1e-6),
  )
  assert.ok(
    !r.notes.some(
      (n) => n.wavStartSec < 0.795 - 1e-8 && n.wavEndSec > 0.795 + 1e-8,
    ),
  )
  const silent = syntheticReport([{ sec: 0.5 }, { sec: 0.3, noise: true }])
  assert.equal(silent.range, null)
  assert.equal(silent.voicedSec, 0)
  assert.deepEqual(silent.notes, [])
})

test('slow glide and slow boundary-crossing vibrato retain their distinct shape', () => {
  const glide = syntheticReport([{ sec: 3.5, midi: 60, glide: 200 }])
  assert.deepEqual(
    glide.notes.map((n) => n.kind),
    ['glide'],
  )
  near(glide.notes[0].glideCents, 200, 12)
  const vibrato = syntheticReport([
    { sec: 2, hz: 269.1, vibrato: 65, speed: 3.8 },
  ])
  assert.equal(vibrato.notes.length, 1)
  near(vibrato.notes[0].vibrato.hz, 3.8, 0.3)
})
