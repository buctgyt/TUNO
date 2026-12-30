import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'
import { createDropMonitor } from '../audio/level-drops.js'
import { measureLevel } from '../audio/levels.js'
import { createAnalyzer } from '../audio/pitch.js'

test('a sustained rapid drop is bracketed on the sample clock and recovery requires two bins', () => {
  const events = [],
    monitor = createDropMonitor(events)
  let start = 0,
    session = 1
  function bin(rms, key = 'microphone') {
    const b = {
      key,
      session,
      rate: 48000,
      start,
      end: start + 2400,
      rms,
      originMs: 120,
      endMs: 120 + (start + 2400) / 48,
      receivedMs: 180 + (start + 2400) / 48,
    }
    if (key === 'microphone') start = b.end
    monitor.push(b)
  }
  for (let i = 0; i < 8; i++) bin(0.1)
  bin(0.001, 'system')
  bin(0.02)
  assert.equal(events.length, 0)
  bin(0.003)
  bin(0.003)
  bin(0.09)
  assert.equal(events.length, 1)
  assert.equal(events[0].onsetSample, 21600)
  assert.equal(events[0].recoveredMs, null)
  bin(0.09)
  assert.equal(events[0].recoveredSample, start)
  assert.equal(events[0].endReason, 'recovered')
  for (let i = 0; i < 6; i++) bin(0.1)
  bin(0.001)
  session++
  bin(0.001)
  assert.equal(events[1].endReason, 'discontinuity')
  assert.equal(events[1].recoveredMs, null)
  assert.equal(events[0].clipEndMs - events[0].clipStartMs, 4000)
})

test('capture metrics follow their block through actual transfer and reuse; detector window matches source', () => {
  const world = vm.createContext({
    currentFrame: 0,
    Float32Array,
    AudioWorkletProcessor: class {
      port = {}
    },
    registerProcessor: (_, Processor) => {
      world.Processor = Processor
    },
  })
  vm.runInContext(
    readFileSync(new URL('../audio/capture.js', import.meta.url), 'utf8'),
    world,
  )
  const worklet = new world.Processor({ processorOptions: { size: 512 } })
  const analyzer = createAnalyzer(44100)
  const source = Float32Array.from(
    { length: 8192 },
    (_, i) => ((i % 1531) / 1600) * Math.sin(i * 0.036),
  )
  let blocks = 0,
    frames = 0
  const channel = {
    postMessage(msg, transfer) {
      const b = structuredClone(msg, { transfer })
      assert.equal(msg.pcm.buffer.byteLength, 0)
      const segment = source.subarray(b.start, b.start + 512)
      if (blocks === 0) assert.equal(b.levels, undefined)
      else {
        assert.equal(b.levels.sequence, blocks)
        for (const key of ['input', 'outgoing'])
          assert.deepEqual(b.levels[key], measureLevel(segment))
      }
      for (const f of analyzer.push(b.pcm, b.start, !!b.levels).results) {
        assert.deepEqual(
          f.detectorInput,
          measureLevel(source.subarray(f.end - 2048, f.end)),
        )
        frames++
      }
      blocks++
      channel.onmessage({
        data: structuredClone(b.pcm, { transfer: [b.pcm.buffer] }),
      })
    },
  }
  worklet.port.onmessage({ data: channel })
  for (let i = 0; i < source.length; i += 128) {
    world.currentFrame = i
    if (i === 128)
      worklet.port.onmessage({
        data: { type: 'levelDiagnostics', enabled: true },
      })
    worklet.process([[source.subarray(i, i + 128)]])
  }
  assert.equal(blocks, 16)
  assert.equal(frames, 25)
})
