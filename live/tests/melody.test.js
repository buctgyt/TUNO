import test from 'node:test'
import assert from 'node:assert/strict'
import { makeMidi, knownSinging } from './melody-fixtures.js'
import { readMidi } from '../melody/midi.js'
import { compareMelody, settings } from '../melody/compare.js'
const fixture = knownSinging()
test('authored MIDI and recorded MPM distinguish pitch, timing, misses, vibrato and glide', () => {
  const { notes, summary } = fixture.result
  assert.deepEqual(
    notes.map((n) => n.status),
    ['命中', '偏高', '偏低', '错音', '命中', '命中', '漏唱', '命中', '待确认'],
  )
  for (const [i, expected] of [
    [0, 0],
    [1, 63],
    [2, -58],
    [3, 1200],
  ])
    assert.ok(Math.abs(notes[i].cents - expected) < 2)
  assert.ok(Math.abs(notes[4].onsetMs + 140) < 30)
  assert.ok(Math.abs(notes[5].onsetMs - 160) < 30)
  assert.equal(notes[4].rhythm, '提前')
  assert.equal(notes[5].rhythm, '延迟')
  assert.equal(notes[6].coverage, 0)
  assert.equal(notes[6].hz, null)
  assert.ok(notes[7].mad > 25 && Math.abs(notes[7].cents) < 20)
  assert.equal(summary.evaluated, 8)
  assert.equal(summary.pitchAccuracy, 4 / 8)
  assert.equal(summary.missRate, 1 / 8)
  assert.equal(summary.pending, 1)
})
test('confirmation, recording gaps, local exclusions, speed and alignment are independent of free pitch', () => {
  const { score, series, segments, config } = fixture
  const run = (opts, s = series) =>
    compareMelody(score, s, segments, { ...config, ...opts })
  assert.equal(run({ confirmed: false }).summary.pitchAccuracy, null)
  assert.equal(run({ excluded: [6] }).summary.missRate, 0)
  const after = run({ offset: 20 })
  assert.equal(after.summary.evaluated, 0)
  assert.equal(
    run({ speed: 2 }).notes[1].start,
    config.offset + score.events.filter((e) => e.midi !== null)[1].start / 2,
  )
  assert.equal(run({ cents: 70 }).notes[1].status, '命中')
  const source = series.times,
    keep = Array.from(source.keys()).filter(
      (i) => source[i] < 0.7 || source[i] > 2,
    )
  assert.equal(
    run(
      {},
      {
        ...series,
        frames: keep.length,
        times: keep.map((i) => source[i]),
        pitches: keep.map((i) => series.pitches[i]),
      },
    ).notes[0].status,
    '待确认',
  )
  assert.throws(() => settings({ speed: 0 }))
  assert.throws(() => settings({ wrong: 60, cents: 65 }))
})
test('MIDI preserves rests, tempo changes, running status and markers; rejects unsupported or broken files', () => {
  const bytes = makeMidi([{ start: 0.5, duration: 1, midi: 69 }]),
    part = readMidi(bytes)[0]
  assert.equal(part.events[0].midi, null)
  assert.equal(part.events[1].name, 'A4')
  assert.equal(part.events[1].start, 0.5)
  assert.deepEqual(part.phrases, [{ time: 0, label: 'A' }])
  const track = Buffer.from([
    0, 144, 60, 100, 0x83, 0x74, 255, 81, 3, 15, 66, 64, 0x83, 0x74, 144, 60, 0,
    0, 62, 100, 0x83, 0x74, 62, 0, 0, 255, 47, 0,
  ])
  const alt = Buffer.concat([bytes.subarray(0, 22), track])
  alt.writeUInt32BE(track.length, 18)
  const n = readMidi(alt)[0].events
  assert.deepEqual(
    n.map((e) => [e.start, e.duration]),
    [
      [0, 0.75],
      [0.75, 0.5],
    ],
  )
  const smpte = Buffer.from(bytes)
  smpte.writeUInt16BE(0xe728, 12)
  assert.equal(readMidi(smpte)[0].events[1].start, 0.5)
  assert.throws(() => readMidi(bytes.subarray(0, 24)))
  assert.throws(() =>
    readMidi(
      makeMidi([
        { start: 0, duration: 1, midi: 60 },
        { start: 0, duration: 1, midi: 64 },
      ]),
    ),
  )
})
