import { createSession } from './audio/session.js'
import { microphoneView } from './audio/vocal-pitch.js'
import { microphone, systemAudio, defaultOutput } from './audio/sources.js'
import { sampleWallMs } from './audio/practice-clock.js'
import { drawChart, SPAN } from './chart.js'
import { bindDiagnostics } from './practice-diagnostics.js'

export function createPractice({
  spectrum,
  devices,
  sensitivity,
  refreshDevices,
  studio,
}) {
  const chart = document.querySelector('#practice-chart')
  const instrument = document.getElementById('singing-instrument')
  const singing = instrument && Object.fromEntries(
    ['singing-chart','sing-note','sing-hz','sing-cents','sing-nearest','sing-mic','sing-system','sing-mic-level','sing-system-level','connected-mic','take-clock']
      .map(id => [id, document.getElementById(id)]))
  const shift = document.querySelector('#mic-offset')
  const startButton = document.querySelector('#start')
  const pauseButton = document.querySelector('#pause')
  const stopButton = document.querySelector('#stop')
  const diagnostics = bindDiagnostics(() => {
    for (const c of channels) diagnostics.log.event(performance.now(),'inputSnapshot',{
      key:c.key, session:c.generation, state:c.state, input:c.owner?.inputState() ?? null,
    })
  }, enabled => {
    for (const c of channels) c.owner?.setLevelDiagnostics(enabled)
    if (enabled) void logInputs()
  })
  async function logInputs() {
    const recording = diagnostics.log.data
    try {
      const devices = await navigator.mediaDevices.enumerateDevices()
      if (recording === diagnostics.log.data && diagnostics.log.active) {
        diagnostics.log.event(performance.now(), 'inputInventory', {
          inputs: devices.filter(d => d.kind === 'audioinput').map(d => d.toJSON()),
        })
      }
    } catch {
      if (recording === diagnostics.log.data) diagnostics.log.event(performance.now(), 'inputInventoryUnavailable', {})
    }
  }
  let nextPaint = 0,
    outputKey = null
  document.addEventListener('appearance-change', () => { nextPaint = 0 })
  const resize = new ResizeObserver(() => { nextPaint = 0 })
  resize.observe(chart)
  if (singing) resize.observe(singing['singing-chart'])
  function lane(key, input) {
    const root = document.querySelector('#lane-' + key)
    const channel = {
      input,
      key, generation:0,
      root,
      owner: null,
      state: 'idle',
      message: '待连接',
      history: [],
      rate: 0,
      rms: 0,
      lastPacket: null,
      lastFrame: null,
      candidates: [],
      stale: false,
      button: root.querySelector('.lane-toggle'),
      pause: root.querySelector('.lane-pause'),
      pitch: root.querySelector('output'),
      meter: root.querySelector('meter'),
      status: root.querySelector('.lane-state'),
    }
    channel.button.onclick = () =>
      channel.owner || channel.state === 'paused' ? close(channel, 'idle', '已停止') : start(channel)
    channel.pause.onclick = () => channel.state === 'paused' ? start(channel) : close(channel,'paused','已暂停 · 已释放')
    return channel
  }
  const sys = lane('system', systemAudio),
    mic = lane('microphone', microphone)
  const channels = [sys, mic]
  const active = (c) => c.state === 'running' || c.state === 'starting'
  function controls() {
    const any = channels.some(active)
    startButton.disabled = channels.every(active)
    pauseButton.disabled = !any
    stopButton.disabled = channels.every((c) => c.state === 'idle')
    startButton.querySelector('b').textContent = channels.some(
      (c) => c.state === 'paused',
    )
      ? '继续'
      : '开始'
    document.body.dataset.state = any
      ? channels.some((c) => c.state === 'running')
        ? 'running'
        : 'starting'
      : channels.some((c) => c.state === 'paused')
        ? 'paused'
        : 'idle'
    for (const c of channels) {
      c.root.dataset.state = c.state
      c.button.textContent = active(c) || c.state === 'paused' ? '停止' : '连接'
      c.pause.hidden = !['running','paused'].includes(c.state)
      c.pause.textContent = c.state === 'paused' ? '继续' : '暂停'
    }
    nextPaint = 0
  }
  function clearReadout(c) {
    c.lastFrame = null
    c.candidates = []
    c.rms = 0
    if (c === sys) spectrum.update(null)
  }
  function close(c, state, message) {
    if(diagnostics.log.active)diagnostics.log.event(performance.now(),'state',{key:c.key,session:c.generation,state,message,input:c.owner?.inputState() ?? null})
    const previous = c.owner
    c.owner = null
    previous?.close()
    c.state = state
    c.message = message
    c.rate = 0
    c.lastPacket = null
    c.history.length = 0
    clearReadout(c)
    controls()
    if (previous) studio?.disconnected(message, c.key, channels.some(other => other !== c && active(other)))
  }
  function packet(c, data, rate, timing) {
    if(diagnostics.log.active) {
      diagnostics.log.packet(c.key,c.generation,data,rate,timing,timing.contextSeconds,micOffset(),diagnostics.scene.value)
      if(!diagnostics.log.active)diagnostics.controls()
    }
    studio?.packet(c.key,data,rate,timing)
    c.rate = rate
    c.lastPacket = timing.observedMs
    c.stale = false
    if (data.gap || timing.reset) {
      clearReadout(c)
      if (timing.reset) c.history.length = 0
      c.history.push({
        t: sampleWallMs(data.start, rate, timing) / 1000,
        midi: null,
        points: [],
      })
    }
    c.rms = data.rms
    if (c === mic) {
      for (const f of data.results) {
        const t = sampleWallMs(f.sample, rate, timing) / 1000
        // This graph represents an accepted microphone observation only.
        const view = microphoneView(f)
        c.lastFrame = { ...view, t, observedMs: timing.observedMs }
        c.history.push(c.lastFrame)
      }
    } else if (data.spectrum) {
      const frame = data.spectrum
      const t = sampleWallMs(frame.sample, rate, timing) / 1000
      c.lastFrame = { sample: frame.sample, end: frame.end, t, observedMs: timing.observedMs }
      c.candidates = frame.candidates
      c.history.push({
        ...c.lastFrame,
        points: frame.candidates.map((p) => ({
          id: p.trackId,
          midi: 69 + 12 * Math.log2(p.hz / 440),
        })),
      })
      spectrum.update(frame)
    }
    const cutoff = timing.endMs / 1000 - SPAN - 1
    let n = 0
    while (n < c.history.length && c.history[n].t < cutoff) n++
    // Also bound storage if a device reports a pathological sample clock.
    n = Math.max(n, c.history.length - (c === mic ? 8192 : 512))
    if (n > 0) c.history.splice(0, n)
  }
  async function start(c) {
    if (active(c)) return c.owner?.ready
    c.generation++
    diagnostics.log.event(performance.now(),'request',{key:c.key,session:c.generation})
    c.state = 'starting'
    c.message = '正在连接…'
    controls()
    let owner
    try {
      const session = c.generation
      owner = createSession({
        onLifecycle: (type, fields) => diagnostics.log.event(performance.now(), type, {key:c.key,session,...fields}),
        input: c.input,
        enableSpectrum: c === sys,
        device: devices.value,
        threshold: Number(sensitivity.value),
        sharedTimeline: true,
        onData: (data, r, timing) => {
          if (c.owner === owner) packet(c, data, r, timing)
        },
        onFail: (message) => {
          if (c.owner === owner) close(c, 'error', message)
        },
      })
      c.owner = owner
      owner.setLevelDiagnostics(diagnostics.log.active)
      const info = await owner.ready
      if (c.owner !== owner || !info) return
      c.state = 'running'
      if(diagnostics.log.active)diagnostics.log.event(performance.now(),'ready',{key:c.key,session:c.generation,rate:info.rate,worklet:info.worklet,targetLatencyMs:info.targetLatencyMs,input:owner.inputState()})
      c.rate = info.rate
      c.message = '等待输入'
      c.root.title = document.body.dataset.route !== 'advanced' ? (info.label || c.input.name) :
        (info.label || c.input.name) +
        ' · ' +
        info.rate / 1000 +
        ' kHz · ' +
        (info.worklet ? 'AudioWorklet' : '兼容时钟') +
        (info.targetLatencyMs == null
          ? ''
          : ' · 设备标称延迟 ' + info.targetLatencyMs.toFixed(1) + ' ms')
      controls()
      if (c === mic) {
        if (diagnostics.log.active) void logInputs()
        void refreshDevices()
      }
      else {
        outputKey = null
        const list = await navigator.mediaDevices
          .enumerateDevices()
          .catch(() => [])
        if (c.owner === owner) outputKey = defaultOutput(list)
      }
    } catch (err) {
      if (c.owner === owner || !owner)
        close(
          c,
          'error',
          c.input.name + '连接失败 · ' + (err.message || err.name),
        )
    }
  }
  function micOffset() {
    return Math.max(-500, Math.min(500, shift.valueAsNumber || 0))
  }
  shift.onchange = () => {
    shift.value = String(Math.round(micOffset()))
    diagnostics.log.event(performance.now(),'offset',{offset:micOffset()})
    nextPaint = 0
  }
  function paint(now) {
    if (now < nextPaint) return
    nextPaint = channels.some(active) ? now + 1000 / 30 : Infinity
    const pinned = spectrum.pinnedId
    for (const c of channels) {
      if (c.lastPacket !== null && now - c.lastPacket > 600 && !c.stale) {
        clearReadout(c)
        c.history.push({ t: now / 1000, midi: null, points: [] })
        c.stale = true
      }
      const p =
        c === mic
          ? c.lastFrame
          : c.candidates.find((x) => pinned === null || x.trackId === pinned)
      const hz = p?.hz
      const cents = c === mic && hz ? Math.round(p.cents * 10) / 10 : 0
      c.pitch.textContent = hz
        ? p.note +
          ' · ' +
          hz.toFixed(1) +
          ' Hz' +
          (c === mic
            ? ' · ' + (cents > 0 ? '+' : '') + cents.toFixed(1) + ' cents'
            : ' · #' + p.trackId)
        : '—'
      // Expose the actual plotted observation to DOM-based diagnostics, including the raw sample index.
      c.pitch.dataset.sample = c.lastFrame?.sample ?? ''
      c.pitch.dataset.wallMs = c.lastFrame ? String(c.lastFrame.t * 1000) : ''
      c.pitch.dataset.hz = hz ?? ''
      c.meter.value = Math.max(-65, 20 * Math.log10(c.rms || 1e-9))
      c.status.textContent =
        c.state === 'running'
          ? (c.lastPacket === null || c.stale
              ? '等待声音'
              : hz
                ? (p.vocal?.octaveAmbiguous ? '八度待确认' : p.nearestNote && p.note !== p.nearestNote ? '音分参照 ' + p.nearestNote : '检测中')
                : c.rms > 0.002
                  ? '还未听清音高'
                  : '静音') +
            ' · ' +
            c.rate / 1000 +
            ' kHz'
          : c.message
    }
    if (instrument && !instrument.hidden && instrument.clientWidth) {
      const f = mic.lastFrame
      const deviation = f?.cents == null ? null : Number(f.cents.toFixed(1))
      singing['sing-note'].textContent = f?.note ?? '—'
      singing['sing-hz'].textContent = f?.hz?.toFixed(1) ?? '—'
      singing['sing-cents'].textContent = deviation === null ? '—' : (deviation > 0 ? '+' : '') + deviation.toFixed(1)
      singing['sing-nearest'].textContent = f?.nearestNote && f.nearestNote !== f.note ? '相对 ' + f.nearestNote : ''
      for (const [lane, field] of [[mic,'sing-mic'],[sys,'sing-system']]) {
        const meter = singing[field+'-level']
        meter.hidden = lane.state !== 'running' || lane.stale || lane.lastPacket === null
        meter.value = meter.hidden ? -60 : 20 * Math.log10(Math.max(.001,lane.rms))
        meter.title = Math.round(meter.value)+' dBFS RMS'
        singing[field].textContent = lane.state !== 'running' ? lane.message :
          lane.stale || lane.lastPacket === null ? '等待输入' : lane.rms <= 0.002 ? '已连接 · 静音' :
          lane === mic && !f?.hz ? '已连接 · 未识别音高' : '已连接 · 有声音'
      }
      singing['connected-mic'].textContent = mic.state === 'running' ? mic.root.title || '系统默认麦克风' : '未连接'
      const seconds = Math.floor(studio.elapsedSeconds(now))
      singing['take-clock'].textContent = [Math.floor(seconds / 60), seconds % 60]
        .map(n => String(n).padStart(2,'0')).join(':')
      if (singing['singing-chart'].clientWidth) drawChart(singing['singing-chart'], mic.history, now / 1000)
    } else if (chart.clientWidth) {
      drawChart(chart, mic.history, now / 1000, sys.history, pinned, micOffset() / 1000)
      spectrum.paint()
    }
    if(diagnostics.log.active) {
      const displayed = c => c.lastFrame && {session:c.generation,sample:c.lastFrame.sample,
        centerMs:c.lastFrame.t*1000,receivedMs:c.lastFrame.observedMs}
      diagnostics.log.paint({beganMs:now,doneMs:performance.now(),offsetMs:micOffset(),pinned,
        microphone:displayed(mic),system:displayed(sys)})
    }
  }
  return {
    reference(input) {
      if (sys.input === (input || systemAudio)) return
      close(sys,'idle','待连接')
      sys.input=input || systemAudio
      sys.root.querySelector('h2').textContent=input?'文件伴奏':'系统伴奏'
    },
    async connectRecording(mode) {
      const needed = mode === 'solo' ? [mic] : channels
      await Promise.all(needed.map(c => start(c)))
      const failed = needed.find(c => c.state !== 'running')
      if (failed) throw Error(failed.message)
      return Object.fromEntries(needed.map(c=>[c.key,c.owner.inputState()]))
    },
    record(enabled) { for (const c of channels) c.owner?.setRecording(enabled && (c === mic || c.input === systemAudio)) },
    start() {
      for (const c of channels) void start(c)
    },
    pause() {
      for (const c of channels)
        if (active(c)) close(c, 'paused', '已暂停 · 已释放')
    },
    stop() {
      for (const c of channels) close(c, 'idle', '已停止')
      diagnostics.log.finish(performance.now(),'双路已停止')
      diagnostics.controls()
    },
    enter() {
      controls()
      void refreshDevices()
    },
    leave() {
      studio?.leave()
      this.stop()
      diagnostics.log.finish(performance.now(),'已退出练唱')
      diagnostics.controls()
    },
    paint,
    changeMic() {
      if (active(mic)) {
        close(mic, 'idle', '切换麦克风')
        void start(mic)
      }
    },
    threshold() {
      for (const c of channels) c.owner?.setThreshold(Number(sensitivity.value))
      diagnostics.log.event(performance.now(),'threshold',{clarityThreshold:Number(sensitivity.value)})
    },
    async deviceChange() {
      const owner = sys.owner
      const list = await navigator.mediaDevices
        .enumerateDevices()
        .catch(() => [])
      if (diagnostics.log.active) diagnostics.log.event(performance.now(),'devicechange',{
        inputs:list.filter(d=>d.kind==='audioinput').map(d=>({label:d.label,deviceId:d.deviceId,groupId:d.groupId})),
        mic:mic.owner?.inputState(), system:sys.owner?.inputState()
      })
      const current = defaultOutput(list)
      if (sys.input === systemAudio && owner && sys.owner === owner && current) {
        if (outputKey && current !== outputKey) close(sys, 'paused', '输出设备已变化 · 请重新连接')
        outputKey = current
      }
      void refreshDevices()
    },
  }
}
