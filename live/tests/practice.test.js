import assert from 'node:assert/strict'
import test from 'node:test'
import { createSampleClock, sampleWallMs } from '../audio/practice-clock.js'
import { drawChart } from '../chart.js'

test('different sample rates and staggered graph starts share a wall time at the same acoustic marker', () => {
  // Marker at page time 2800 ms, received differently by each renderer callback.
  const lanes = [
    [44100, 400, 31],
    [48000, 1700, 7],
  ]
  const wall = lanes.map(([rate, epoch, queue]) => {
    const clock = createSampleClock(rate)
    clock.block(512, 0.2, epoch + 200)
    const atMarker = Math.round(((2800 - epoch) * rate) / 1000)
    const t = clock.block(
      atMarker + 512,
      (2800 - epoch + queue) / 1000,
      2800 + queue,
    )
    return sampleWallMs(atMarker, rate, t)
  })
  assert.deepEqual(wall, [2800, 2800])
})
test('compatibility clock accounts for a sample counter starting after graph creation', () => {
  const t = createSampleClock(48000).block(480, 2.02, 5020, 2)
  assert.equal(Math.round(sampleWallMs(0, 48000, t)), 5000)
  assert.equal(Math.round(t.endMs), 5010)
})
test('clock tolerates observation jitter and exposes large timeline breaks', () => {
  const clock = createSampleClock(48000)
  const first = clock.block(4800, 0.1, 1000)
  const second = clock.block(28800, 0.6, 1505)
  assert.ok(Math.abs(first.originMs - second.originMs) <= 0.51)
  const broken = clock.block(43200, 0.9, 2100)
  assert.ok(broken.reset)
  assert.ok(Math.abs(broken.endMs - 2100) < 0.01)
})
test('overlay pin and offset modify only their own plotted series; missing observations break the system trace', () => {
  const ops = []
  const ctx = new Proxy(
    {},
    {
      get: (obj, k) =>
        k in obj
          ? obj[k]
          : (...args) => ops.push([k, obj.strokeStyle, ...args]),
    },
  )
  const canvas = {
    width: 400,
    height: 220,
    clientWidth: 400,
    clientHeight: 220,
    getContext: () => ctx,
  }
  const sys = [
    {
      t: 1,
      points: [
        { id: 1, midi: 65 },
        { id: 2, midi: 70 },
      ],
    },
    { t: 2, points: [] },
    { t: 3, points: [{ id: 1, midi: 65 }] },
  ]
  const mic = [
    { t: 1, midi: 60 },
    { t: 2, midi: 61 },
  ]
  function lines(offset, pin) {
    ops.length = 0
    drawChart(canvas, mic, 5, sys, pin, offset)
    return ops.filter(
      ([kind]) => kind === 'moveTo' || kind === 'lineTo' || kind === 'fillRect',
    )
  }
  const a = lines(0, null),
    b = lines(0.1, 1)
  const of = (rows, color) => rows.filter((op) => op[1] === color)
  assert.deepEqual(of(a, '#81c7ff'), of(b, '#81c7ff'))
  assert.equal(of(b, '#81c7ff').filter((o) => o[0] === 'fillRect').length, 2)
  assert.ok(of(a, '#edc77d').length > 0)
  assert.equal(of(b, '#edc77d').length, 0)
  assert.ok(of(b, '#71e8bd')[0][2] > of(a, '#71e8bd')[0][2])
})
