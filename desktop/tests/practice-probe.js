// Runs only inside the desktop acceptance page. No waveform is retained.
export async function installProbe() {
  const p = (window.practiceProbe = {
    contexts: [],
    workers: 0,
    maxWorkers: 0,
    worklets: 0,
    tracks: [],
    blocks: [],
    measure: false,
    mic: 'fixture',
  })
  const audio = new AudioContext()
  p.audio = audio
  const destination = audio.createMediaStreamDestination()
  const output = audio.createGain()
  output.gain.value = 0.12
  output.connect(audio.destination)
  const mic = audio.createGain()
  mic.gain.value = 0.12
  mic.connect(destination)
  p.channels = [output, mic].map((gain) => {
    const osc = audio.createOscillator()
    osc.frequency.value = 440
    osc.connect(gain)
    osc.start()
    return { gain, osc }
  })
  await audio.resume()
  p.set = (i, hz) => {
    p.channels[i].osc.frequency.value = hz
  }
  p.burst = () => {
    const now = audio.currentTime,
      onset = now + 0.3
    // Map source schedule to renderer performance time before either capture sees it.
    const expected = performance.now() + (onset - now) * 1000
    for (const { gain, osc } of p.channels) {
      osc.frequency.value = 440
      gain.gain.cancelScheduledValues(now)
      gain.gain.setValueAtTime(0, now)
      gain.gain.setValueAtTime(0.12, onset)
    }
    return expected
  }
  const getDisplay = navigator.mediaDevices.getDisplayMedia.bind(
    navigator.mediaDevices,
  )
  const getMic = navigator.mediaDevices.getUserMedia.bind(
    navigator.mediaDevices,
  )
  const keep = (stream) => {
    p.tracks.push(...stream.getTracks())
    return stream
  }
  p.requests = []
  async function request(key, get) {
    const requested = performance.now()
    const stream = keep(await get())
    const track = stream.getAudioTracks()[0]
    p.requests.push({
      key,
      requested,
      acquired: performance.now(),
      targetLatencyMs: track?.getSettings().latency * 1000 || null,
      rate: track?.getSettings().sampleRate ?? null,
    })
    return stream
  }
  navigator.mediaDevices.getDisplayMedia = (opts) =>
    request('system', () => getDisplay(opts))
  navigator.mediaDevices.getUserMedia = async (opts) => {
    if (p.mic === 'denied')
      throw new DOMException('test microphone denial', 'NotAllowedError')
    if (p.mic === 'delayed') await new Promise((r) => setTimeout(r, 400))
    return request(p.mic === 'physical' ? 'physicalMic' : 'fixtureMic', () =>
      p.mic === 'physical' ? getMic(opts) : destination.stream.clone(),
    )
  }
  window.AudioContext = class extends AudioContext {
    constructor(...args) {
      super(...args)
      p.contexts.push(this)
    }
  }
  window.AudioWorkletNode = class extends AudioWorkletNode {
    constructor(...args) {
      super(...args)
      p.worklets++
    }
    disconnect(...args) {
      if (!this.done) {
        p.worklets--
        this.done = true
      }
      return super.disconnect(...args)
    }
  }
  window.Worker = class extends Worker {
    constructor(...args) {
      super(...args)
      p.workers++
      p.maxWorkers = Math.max(p.maxWorkers, p.workers)
      this.addEventListener('message', ({ data: b }) => {
        if (p.physicalBlocks) {
          p.physicalBlocks.push({
            key: this.key,
            start: b.start,
            end: b.end,
            rate: this.rate,
            seen: performance.now(),
            ms: b.totalAnalysisMs,
          })
        }
        if (!p.measure) return
        const f =
          this.key === 'system' ? b.spectrum : b.results.find((f) => f.hz)
        p.blocks.push({
          key: this.key,
          start: b.start,
          end: b.end,
          rate: this.rate,
          seen: performance.now(),
          rms: b.rms,
          ms: b.totalAnalysisMs,
          queuedMs:
            performance.now() -
            (b.workerOrigin - performance.timeOrigin + b.analyzedAt),
          sample: f?.sample,
          hz: f?.candidates?.[0]?.hz ?? f?.hz,
        })
      })
    }
    postMessage(b, ...args) {
      if (b.channel) {
        if(p.legacyHop && b.enableSpectrum)b={...b,spectrumOverlap:0}
        this.key = b.enableSpectrum ? 'system' : 'microphone'
        this.rate = b.rate
      }
      return super.postMessage(b, ...args)
    }
    terminate() {
      if (!this.dead) {
        p.workers--
        this.dead = true
      }
      return super.terminate()
    }
  }
  p.resources = () => ({
    contexts: p.contexts.filter((c) => c.state !== 'closed').length,
    workers: p.workers,
    worklets: p.worklets,
    tracks: p.tracks.filter((t) => t.readyState === 'live').length,
  })
  p.shutdown = async () => {
    for (const c of p.channels) c.osc.stop()
    destination.stream.getTracks().forEach((t) => t.stop())
    await audio.close()
  }
}
