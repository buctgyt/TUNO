import { createAnalyzer, HOP } from './audio/pitch.js'
import { createVocalAnalysis } from './vocal-analysis.js'
import { createPitchSeries, compareMelody } from './melody/compare.js'
import { midiHz, nearestNote } from '../src/audio/music/note-conversion.js'
import { drawChart } from './chart.js'

function example() {
  const rate = 24000,
    pcm = new Float32Array(rate * 6),
    frames = []
  const notes = [
    { midi: 60, start: 0.4, duration: 1 },
    { midi: 62, start: 1.8, duration: 1 },
    { midi: 64, start: 3.2, duration: 0.6 },
    { midi: 67, start: 4.2, duration: 1.4 },
  ]
  for (const [index, n] of notes.entries()) {
    n.name = nearestNote(midiHz(n.midi)).name
    if (index === 2) continue
    let phase = 0
    const count = Math.round(n.duration * rate)
    for (let i = 0; i < count; i++) {
      const t = i / rate
      const cents =
        index === 1
          ? 62
          : index === 3
            ? 52 * Math.sin(t * 2 * Math.PI * 5.2)
            : 0
      phase += (2 * Math.PI * midiHz(n.midi + cents / 100)) / rate
      pcm[Math.round(n.start * rate) + i] =
        0.2 * Math.sin(phase) * Math.min(1, i / 160, (count - i) / 160)
    }
  }
  const config = {
    rate,
    hop: HOP,
    samples: pcm.length,
    firstSample: 0,
    startSec: 0,
    clarity: 0.9,
    minHz: 60,
    maxHz: 1500,
  }
  const vocal = createVocalAnalysis(config),
    series = createPitchSeries(config),
    detector = createAnalyzer(rate)
  for (let i = 0; i < pcm.length; i += 512) {
    for (const frame of detector.push(pcm.subarray(i, i + 512), i).results) {
      frames.push({ ...frame, t: frame.sample / rate })
      vocal.push(frame)
      series.push(frame)
    }
  }
  const report = vocal.finish()
  return {
    pcm,
    rate,
    frames,
    report,
    comparison: compareMelody(
      { events: notes },
      series.finish(),
      report.notes,
      { confirmed: true },
    ),
  }
}
export function createDemo() {
  const el = (id) => document.getElementById(id),
    slider = el('demo-time'),
    button = el('demo-play'),
    canvas = el('demo-curve')
  let data,
    context,
    source,
    time = 0,
    started = 0,
    raf = 0,
    active = false,
    revision = 0,
    tab = 'curve'
  function draw() {
    if (!active) return
    slider.value = time
    el('demo-clock').textContent = time.toFixed(1) + ' / 6.0 s'
    if (tab === 'curve')
      drawChart(
        canvas,
        data.frames.filter((f) => f.t <= time),
        time,
      )
  }
  function stop() {
    revision++
    cancelAnimationFrame(raf)
    if (source) {
      source.onended = null
      source.stop()
      source.disconnect()
      source = null
    }
    if (context) {
      void context.close()
      context = null
    }
    button.textContent = '播放示例'
  }
  async function play() {
    if (context) {
      stop()
      return
    }
    if (time >= 5.99) time = 0
    const token = ++revision
    try {
      context = new AudioContext()
      await context.resume()
      if (token !== revision) return
      const audio = context.createBuffer(1, data.pcm.length, data.rate)
      audio.copyToChannel(data.pcm, 0)
      source = context.createBufferSource()
      source.buffer = audio
      source.connect(context.destination)
      started = context.currentTime - time
      source.start(0, time)
      button.textContent = '暂停'
      source.onended = () => {
        time = 6
        stop()
        draw()
      }
      function tick() {
        time = Math.min(6, context.currentTime - started)
        draw()
        raf = requestAnimationFrame(tick)
      }
      tick()
    } catch (e) {
      stop()
      el('demo-description').textContent = e.message
    }
  }
  function seek(t) {
    const playing = Boolean(source)
    stop()
    time = t
    draw()
    if (playing && t < 6) void play()
  }
  function view(name) {
    tab = name
    for (const b of document.querySelectorAll('[data-demo]'))
      b.setAttribute('aria-pressed', String(b.dataset.demo === name))
    canvas.hidden = name !== 'curve'
    const list = el('demo-notes')
    list.replaceChildren()
    const { report, comparison } = data
    const text = el('demo-description')
    if (name === 'curve')
      text.textContent =
        '播放或拖动时间轴。空白处是停声，最后一个音的周期性起伏是颤音。'
    if (name === 'report')
      text.textContent =
        '持续音域 ' +
        report.range.low.name +
        '–' +
        report.range.high.name +
        ' · 有效发声 ' +
        report.voicedSec.toFixed(2) +
        ' 秒。点击音段定位。'
    if (name === 'compare')
      text.textContent =
        '目标旋律已按合成时间对齐。第二个音偏高，第三个目标音没有演唱。点击目标音定位。'
    const rows =
      name === 'report'
        ? report.notes.map((n) => [
            n.note + ' · ' + n.medianHz.toFixed(1) + ' Hz',
            n.startSec,
          ])
        : name === 'compare'
          ? comparison.notes.map((n) => [
              n.name +
                ' · ' +
                n.status +
                (n.cents == null ? '' : ' ' + n.cents.toFixed(0) + ' ¢'),
              n.start,
            ])
          : []
    for (const [label, t] of rows) {
      const b = document.createElement('button')
      b.textContent = label
      b.onclick = () => seek(t)
      list.append(b)
    }
    draw()
  }
  button.onclick = play
  slider.oninput = () => seek(Number(slider.value))
  for (const b of document.querySelectorAll('[data-demo]'))
    b.onclick = () => view(b.dataset.demo)
  document.addEventListener('appearance-change', draw)
  new ResizeObserver(draw).observe(canvas)
  return {
    open() {
      data ??= example()
      active = true
      time = 6
      view('curve')
    },
    close() {
      active = false
      stop()
    },
  }
}
