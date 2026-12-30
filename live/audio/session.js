import captureUrl from './capture.js?url&no-inline'
import { BLOCK } from './pitch.js'
import { microphone, systemAudio } from './sources.js'
import { createSampleClock } from './practice-clock.js'

import { measureLevel } from './levels.js'

// Each start owns its resources, including a stream whose permission resolves after cancellation.
export function createSession({ input = microphone, device, threshold, onData, onFail, sharedTimeline = false, onLifecycle, enableSpectrum = input === systemAudio }) {
  const context = new AudioContext({ latencyHint: 'interactive' })
  const stereo = sharedTimeline && input === systemAudio
  const channels = stereo ? 2 : 1
  const clock = sharedTimeline ? createSampleClock(context.sampleRate) : null
  let sampleZeroSeconds = 0
  let stream,
    source,
    capture,
    worker,
    channel,
    closed = false,
    active = false
  let timer, watchdog
  let currentThreshold = threshold
  let measuring = false
  const observed = new AbortController()
  function snapshot() {
    const track = stream?.getAudioTracks()[0]
    if (!track) return null
    const settings = track.getSettings()
    return { ...settings, settings, constraints: track.getConstraints?.(), label: track.label,
      trackId: track.id, requestedDevice: input === microphone ? device || 'default' : null,
      enabled: track.enabled, muted: track.muted, readyState: track.readyState,
      captureChannels: channels, contextRate: context.sampleRate, contextState: context.state, clarityThreshold: currentThreshold }
  }
  function event(type) {
    if (measuring) onLifecycle?.(type, {contextState:context.state, input:snapshot()})
  }
  context.addEventListener('statechange', () => event('context'), {signal:observed.signal})
  const fail = (message) => {
    if (!closed) onFail(message)
  }
  const resume = context.resume()
  resume.catch(() => {}) // permission can outlive cancellation
  const ready = (async () => {
    const acquired = stereo ? await input.acquire(device, navigator.mediaDevices, true) : await input.acquire(device)
    if (closed) {
      acquired.getTracks().forEach((t) => t.stop())
      return
    }
    stream = acquired
    const track = stream.getAudioTracks()[0]
    event('acquired')
    for (const name of ['mute','unmute','ended'])
      track.addEventListener(name, () => event('track-' + name), {signal:observed.signal})
    track.onended = () => fail(input.name + '轨道已结束，请检查设备后重新开始。')
    if (input === microphone) track.onmute = () => fail('麦克风输入已中断，请检查设备后重新开始。')
    await resume
    if (closed) return
    let worklet = false
    if (context.audioWorklet && window.AudioWorkletNode) {
      try {
        worklet = await Promise.race([
          context.audioWorklet.addModule(captureUrl).then(
            () => true,
            () => false,
          ),
          new Promise((resolve) => {
            timer = setTimeout(() => resolve(false), 1800)
          }),
        ])
      } finally {
        clearTimeout(timer)
      }
    }
    if (closed) return
    channel = new MessageChannel()
    worker = new Worker(new URL('./detector.worker.js', import.meta.url), {
      type: 'module',
    })
    worker.onerror = () => fail('音高检测线程中断，请重新开始。')
    let lastBlock = performance.now()
    worker.onmessage = (event) => {
      lastBlock = performance.now()
      if (!closed) {
        const contextSeconds = context.currentTime
        const timing = clock?.block(event.data.end, contextSeconds, performance.now(), sampleZeroSeconds)
        if (timing) timing.contextSeconds = contextSeconds
        onData(event.data, context.sampleRate, timing)
      }
    }
    worker.postMessage(
      {
        channel: channel.port1,
        rate: context.sampleRate,
        microphonePitch: input === microphone,
        stereo,
        threshold: currentThreshold,
        enableSpectrum,
        spectrumOverlap: sharedTimeline && enableSpectrum ? 4 : 0,
      },
      [channel.port1],
    )
    // Transfer the second port via AudioWorkletNode.port; processorOptions is cloned, not transferred.
    if (worklet) {
      capture = new AudioWorkletNode(context, 'tuno-capture', {
        channelCount: channels,
        channelCountMode: 'explicit',
        numberOfOutputs: 1,
        processorOptions: { size: BLOCK, channels },
      })
      capture.port.postMessage(channel.port2, [channel.port2])
      if (measuring) capture.port.postMessage({type:'levelDiagnostics',enabled:true})
      capture.onprocessorerror = () => fail('音频采集中断，请重新开始。')
    } else {
      capture = context.createScriptProcessor(BLOCK, channels, 1)
      const pool = Array.from({ length: 4 }, () => new Float32Array(BLOCK * channels))
      let sequence = 0
      let capturedSamples = 0
      let poolSkipped = 0
      channel.port2.onmessage = (e) => pool.push(e.data)
      capture.onaudioprocess = (event) => {
        // playbackTime describes output scheduling. The input PCM has its own contiguous sample clock.
        const start = capturedSamples
        if (start === 0) sampleZeroSeconds = context.currentTime - event.inputBuffer.length / context.sampleRate
        capturedSamples += event.inputBuffer.length
        const pcm = pool.pop()
        if (closed) return
        if (!pcm) {
          poolSkipped += event.inputBuffer.length
          return
        }
        const inputSamples = event.inputBuffer.getChannelData(0)
        const inputLevel = measuring ? measureLevel(inputSamples) : null
        if (stereo) {
          const right = event.inputBuffer.getChannelData(1)
          for (let i = 0; i < inputSamples.length; i++) {
            pcm[2*i] = inputSamples[i]
            pcm[2*i+1] = right[i]
          }
        } else pcm.set(inputSamples)
        const levels = measuring ? {sequence, backend:'scriptProcessor', input:inputLevel, outgoing:measureLevel(pcm)} : undefined
        sequence++
        channel.port2.postMessage({ start, pcm, poolSkipped, levels }, [pcm.buffer])
        poolSkipped = 0
      }
    }
    source = context.createMediaStreamSource(stream)
    source.connect(capture)
    capture.connect(context.destination) // worklet output is silent
    active = true
    if (input === systemAudio) watchdog = setInterval(() => {
      if (performance.now() - lastBlock > 6000) fail('未收到系统 PCM 数据，请检查默认输出设备并重新开始。')
    }, 1000)
    context.onstatechange = () => {
      if (active && context.state !== 'running')
        fail('音频会话已中断，请重新开始。')
    }
    return { rate: context.sampleRate, label: track.label, worklet,
      targetLatencyMs: track.getSettings?.().latency == null ? null : track.getSettings().latency * 1000 }
  })()
  return {
    ready,
    setRecording(enabled) { worker?.postMessage({type: 'recording',enabled}) },
    inputState: snapshot,
    setLevelDiagnostics(enabled) {
      if (measuring === enabled) return
      measuring = enabled
      capture?.port?.postMessage({type:'levelDiagnostics', enabled})
      event('sessionObserved')
    },
    setThreshold(value) {
      currentThreshold = value
      worker?.postMessage({ type: 'threshold', value })
    },
    close() {
      if (closed) return
      event('releasing')
      closed = true
      active = false
      clearInterval(watchdog)
      context.onstatechange = null
      stream?.getTracks().forEach((track) => {
        track.onended = track.onmute = null
        track.stop()
      })
      source?.disconnect()
      capture?.disconnect()
      if (capture && 'onaudioprocess' in capture) capture.onaudioprocess = null
      capture?.port?.close()
      worker?.terminate()
      channel?.port1.close()
      channel?.port2.close()
      const closing = context.close()
      event('resourcesReleased')
      observed.abort()
      void closing.then(() => event('contextClosed')).catch(() => {})
    },
  }
}
