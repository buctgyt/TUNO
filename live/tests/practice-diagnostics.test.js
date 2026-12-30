import assert from 'node:assert/strict'
import test from 'node:test'
import { createDiagnosticLog } from '../practice-diagnostics.js'
import { createSpectrumAnalyzer } from '../audio/spectrum.js'

test('export keeps all inner frames, separate sample/worker/page clocks, empty candidates and segment-scoped gaps', () => {
  const log = createDiagnosticLog()
  const b = {
    start: 0,
    end: 512,
    rms: 0.12,
    pcm: new Float32Array(512),
    workerOrigin: performance.timeOrigin,
    pcmReceived: 30,
    analyzedAt: 31,
    totalAnalysisMs: 1,
    poolSkipped: 0,
    gap: false,
    results: [
      { sample: 2048, end: 3072, hz: null, rawHz: 110, clarity: 0.5 },
      { sample: 2304, end: 3328, hz: 220, rawHz: 220, clarity: 1 },
    ],
    spectrum: {
      sample: 2048,
      end: 4096,
      size: 4096,
      bands: new Float32Array(240),
      uncertain: false,
      candidates: [],
    },
  }
  const t = { originMs: 1000, observedMs: 1110, endMs: 1100, reset: false }
  const packet = (session, block) =>
    log.packet('system', session, block, 48000, t, 0.1, -27, 'music')
  packet(1, b)
  assert.equal(log.data, null)
  log.begin(1000, performance.timeOrigin, -27, 'music')
  packet(1, b)
  packet(1, { ...b, start: 1024, end: 1536, poolSkipped: 512, gap: true })
  packet(2, b)
  log.paint({ doneMs: 1114 })
  log.finish(1150)
  packet(2, b)
  const d = log.data
  assert.equal(d.blocks.length, 3)
  assert.equal(d.blocks[0].mpm.length, 2)
  assert.equal(d.blocks[0].mpm[0].hz, null)
  assert.equal(d.blocks[0].mpm[1].centerMs, 1048)
  assert.equal(d.blocks[0].offsetMs, -27)
  assert.equal(d.gaps.length, 1)
  assert.equal(d.gaps[0].missingSamples, 512)
  assert.ok(!JSON.stringify(d).includes('"pcm":'))
  assert.ok(!JSON.stringify(d).includes('bands'))
})
test('practice FFT overlap preserves window, exact sample centres and full refill after a gap', () => {
  const rate = 48000,
    pcm = Float32Array.from(
      { length: 12288 },
      (_, i) => 0.3 * Math.sin((i * 440 * 2 * Math.PI) / rate),
    )
  for (const factor of [0, 2, 4]) {
    const fft = createSpectrumAnalyzer(rate, undefined, factor),
      frames = []
    for (let i = 0; i < pcm.length; i += 512) {
      const f = fft.push(pcm.subarray(i, i + 512), i)
      if (f) frames.push(f)
    }
    assert.equal(frames[0].size, 4096)
    assert.equal(frames[0].sample, 2048)
    assert.equal(frames[1].end - frames[0].end, 4096 / (factor || 1))
    assert.ok(frames.every((f) => Math.abs(f.candidates[0].hz - 440) < 2))
    assert.equal(fft.push(pcm.subarray(0, 512), 99999), undefined)
  }
})
