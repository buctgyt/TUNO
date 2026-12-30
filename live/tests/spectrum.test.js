import assert from 'node:assert/strict'
import test from 'node:test'
import { createSpectrumAnalyzer } from '../audio/spectrum.js'
import { rankCandidates } from '../audio/candidates.js'
import { fixtures, synthesize } from './spectrum-fixtures.js'

function snapshots(analyzer, pcm, start = 0) {
  const out = []
  for (let i = 0; i + 512 <= pcm.length; i += 512) {
    const s = analyzer.push(pcm.subarray(i, i + 512), start + i)
    if (s) out.push(s)
  }
  return out
}
const near = (hz, target, cents = 30) =>
  hz > 0 && Math.abs(1200 * Math.log2(hz / target)) < cents
for (const rate of [44100, 48000, 96000]) {
  test('off-bin 445 Hz Hann amplitude and note at ' + rate + ' Hz', () => {
    const result = snapshots(
      createSpectrumAnalyzer(rate),
      synthesize(fixtures[0], rate),
    )
    assert.ok(result.length >= 10)
    for (const [i, s] of result.entries()) {
      assert.equal(s.sample, s.end - s.size / 2)
      if (i) assert.ok(s.end - result[i - 1].end >= rate / 12)
      assert.ok(Math.abs(s.peaks[0].hz - 445) < 1)
      assert.ok(Math.abs(s.peaks[0].dbfs - 20 * Math.log10(0.5)) < 0.4)
      assert.equal(s.peaks[0].note, 'A4')
      assert.equal(s.candidates.length, 1)
      assert.equal(s.uncertain, false)
    }
  })
}
test('resolved peaks, alternatives, quiet intervals and bounded scores in fixed mixtures', () => {
  for (const fixture of fixtures) {
    const results = snapshots(
      createSpectrumAnalyzer(48000),
      synthesize(fixture, 48000),
    )
    for (const s of results) {
      assert.ok(s.candidates.length <= 3)
      assert.ok(
        s.candidates.every(
          (c) => c.score >= 0 && c.score <= 1 && Number.isFinite(c.hz),
        ),
      )
      if (fixture.id === 'digital-silence') assert.deepEqual(s.peaks, [])
      if (fixture.id === 'noise-only' || fixture.id === 'digital-silence')
        assert.deepEqual(s.candidates, [])
      if (fixture.slopesHzPerSec) {
        fixture.sources.forEach((initial, i) => {
          const atCenter = initial + fixture.slopesHzPerSec[i] * s.sample / 48000
          assert.ok(s.candidates.some(c => near(c.hz, atCenter)))
        })
      }
      if (fixture.id === 'fifth-330-495' || fixture.id === 'octave-220-440') {
        assert.ok(s.uncertain)
        for (const freq of fixture.sources) {
          assert.ok(
            s.peaks.some((p) => near(p.hz, freq)),
            fixture.id + ' peak ' + freq,
          )
          assert.ok(
            s.candidates.some((p) => near(p.hz, freq)),
            fixture.id + ' candidate ' + freq,
          )
        }
      }
      if (fixture.id === 'three-tones')
        assert.ok(
          fixture.sources.every((hz) =>
            s.candidates.some((c) => near(c.hz, hz)),
          ),
        )
      if (fixture.id === 'weak-fundamental') {
        assert.ok(!near(s.peaks[0].hz, 196))
        assert.ok(near(s.candidates[0].hz, 196))
      }
    }
  }
})
test('streaming glide follows the time-centered tone; silence and gaps clear prior hypotheses', () => {
  const rate = 48000,
    n = rate * 2
  const signal = Float32Array.from({ length: n }, (_, i) => {
    const t = i / rate
    return 0.4 * Math.sin(2 * Math.PI * (300 * t + 25 * t * t))
  })
  const analyzer = createSpectrumAnalyzer(rate)
  const glide = snapshots(analyzer, signal)
  for (const s of glide)
    assert.ok(near(s.candidates[0].hz, 300 + (50 * s.sample) / rate, 12))
  const silence = snapshots(
    analyzer,
    new Float32Array(8192),
    Math.floor(n / 512) * 512,
  )
  assert.equal(silence.at(-1).candidates.length, 0)
  const afterGap = analyzer.push(signal.subarray(0, 512), 200000)
  assert.equal(afterGap, undefined)
  const resumed = snapshots(analyzer, signal.subarray(512, 8192), 200512)
  assert.equal(resumed[0].end, 204096)
  assert.ok(resumed[0].candidates[0].score < 0.72) // no prior continuity bonus
})
test('continuity provides a bounded bonus only to a hypothesis supported in the current spectrum', () => {
  const peaks = [{ hz: 330, amplitude: 1 }]
  const fresh = rankCandidates(peaks, 11.72)
  const repeated = rankCandidates(peaks, 11.72, fresh.candidates)
  assert.ok(
    Math.abs(repeated.candidates[0].score - fresh.candidates[0].score - 0.06) <
      1e-8,
  )
  assert.equal(
    rankCandidates([], 11.72, repeated.candidates).candidates.length,
    0,
  )
  assert.equal(
    rankCandidates([{ hz: 445, amplitude: 1 }], 11.72, repeated.candidates)
      .candidates.length,
    1,
  )
})
