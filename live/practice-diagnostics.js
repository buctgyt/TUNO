import { createDropMonitor } from './audio/level-drops.js'

// Structured measurements only. Capture PCM and FFT arrays never enter the recorder.
export const scenes = {
  free: '自由练唱',
  quiet: '双路安静',
  music: '仅伴奏 · 保持安静',
  sustain: '伴奏 + 持续音',
  scale: '伴奏 + 音阶',
  glide: '伴奏 + 滑音',
  vibrato: '伴奏 + 颤音',
  follow: '跟唱',
  solo: '伴奏停止 · 继续唱',
  rest: '结束静音',
}
export function createDiagnosticLog(onActive = () => {}, onDrop = () => {}) {
  let monitor
  let data = null,
    active = false
  const ends = new Map()
  function finish(ms, reason = '用户结束') {
    if (!active) return
    data.finishedMs = ms
    data.finishReason = reason
    monitor.reset(reason)
    active = false
    onActive(false)
  }
  return {
    get active() {
      return active
    },
    get data() {
      return data
    },
    begin(ms, origin, offset, scene) {
      ends.clear()
      data = {
        schema: 'TUNO-practice/1.5.2',
        levelDrops: [],
        timeOrigin: origin,
        startedMs: ms,
        events: [{ ms, type: 'begin', offset, scene }],
        blocks: [],
        gaps: [],
        paints: [],
      }
      monitor = createDropMonitor(data.levelDrops)
      active = true
      onActive(true)
    },
    finish,
    event(ms, type, fields) {
      if (active) {
        data.events.push({ ms, type, ...fields })
        if (type === 'state' && fields.key === 'microphone') monitor.reset(fields.state)
      }
    },
    packet(key, session, b, rate, t, context, offset, scene) {
      if (!active) return
      if (
        t.observedMs - data.startedMs >= 120000 ||
        data.blocks.length >= 50000
      ) {
        finish(t.observedMs, '达到诊断上限')
        return
      }
      const id = key + ':' + session,
        previous = ends.get(id)
      if (
        (previous != null && previous !== b.start) ||
        b.gap ||
        b.poolSkipped
      ) {
        data.gaps.push({
          key,
          session,
          scene,
          atMs: t.observedMs,
          previousEnd: previous ?? null,
          start: b.start,
          missingSamples:
            previous == null ? null : Math.max(0, b.start - previous),
          poolSkipped: b.poolSkipped,
        })
      }
      ends.set(id, b.end)
      const stamp = (s) => t.originMs + (s * 1000) / rate
      const spec = b.spectrum
      data.blocks.push({
        key,
        session,
        scene,
        offsetMs: offset,
        rate,
        start: b.start,
        end: b.end,
        contextSeconds: context,
        originMs: t.originMs,
        endMs: t.endMs,
        receivedMs: t.observedMs,
        clockReset: t.reset,
        rms: b.rms,
        levels: b.levels,
        workerReceivedMs:
          b.workerOrigin - performance.timeOrigin + b.pcmReceived,
        mpmDoneMs: b.workerOrigin - performance.timeOrigin + b.analyzedAt,
        workerMs: b.totalAnalysisMs,
        mpm: b.results.map((f) => ({
          sample: f.sample,
          end: f.end,
          centerMs: stamp(f.sample),
          endMs: stamp(f.end),
          rawHz: f.rawHz,
          ...(f.vocal && {vocal:f.vocal}),
          hz: f.hz,
          clarity: f.clarity,
          detectorInput: f.detectorInput,
        })),
        spectrum: spec
          ? {
              sample: spec.sample,
              end: spec.end,
              size: spec.size,
              centerMs: stamp(spec.sample),
              endMs: stamp(spec.end),
              ms: b.spectrumMs,
              uncertain: spec.uncertain,
              candidates: spec.candidates.map((c) => ({
                id: c.trackId,
                hz: c.hz,
                score: c.score,
                inferred: c.inferred,
              })),
            }
          : null,
      })
      const count = data.levelDrops.length
      monitor.push(data.blocks.at(-1))
      if (count !== data.levelDrops.length) onDrop()
    },
    paint(entry) {
      if (active && data.paints.length < 10000) data.paints.push(entry)
    },
  }
}
export function bindDiagnostics(snapshotInputs, onActive) {
  const log = createDiagnosticLog(onActive, snapshotInputs)
  const record = document.querySelector('#diagnose'),
    save = document.querySelector('#diagnostic-export'),
    scene = document.querySelector('#diagnostic-scene'),
    status = document.querySelector('#diagnostic-state'),
    offset = document.querySelector('#mic-offset')
  let limitTimer
  for (const [key, label] of Object.entries(scenes))
    scene.add(new Option(label, key))
  function controls() {
    record.textContent = log.active
      ? '结束诊断'
      : log.data
        ? '开始新诊断'
        : '开始诊断'
    save.disabled = !log.data || log.active
    status.textContent = log.active
      ? '正在采集指标（最多 120 秒）'
      : log.data
        ? log.data.finishReason + ' · ' + log.data.blocks.length + ' 块待导出'
        : '仅保存测量值'
  }
  record.onclick = () => {
    clearTimeout(limitTimer)
    if (log.active) log.finish(performance.now())
    else {
      if (
        log.data &&
        !log.data.exported &&
        !window.confirm('已有一轮未导出。要用新一轮诊断替换它吗？')
      )
        return
      log.begin(
        performance.now(),
        performance.timeOrigin,
        Number(offset.value),
        scene.value,
      )
      snapshotInputs()
      limitTimer = setTimeout(() => {
        if (log.active) {
          log.finish(performance.now(), '达到诊断上限')
          controls()
        }
      }, 120000)
    }
    controls()
  }
  scene.onchange = () => {
    log.event(performance.now(), 'scene', { scene: scene.value })
    if(log.active)snapshotInputs()
  }
  save.onclick = () => {
    if (!log.data || log.active) return
    const blob = new Blob([JSON.stringify(log.data)], {
      type: 'application/json',
    })
    const url = URL.createObjectURL(blob),
      a = document.createElement('a')
    a.href = url
    a.download =
      'TUNO-practice-' +
      Math.round(log.data.timeOrigin + log.data.startedMs) +
      '.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 10000)
    log.data.exported = true
  }
  controls()
  return { log, scene, controls }
}
