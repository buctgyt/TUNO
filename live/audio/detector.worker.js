import { createAnalyzer, WINDOW } from './pitch.js'
import { createVocalDecision } from './vocal-pitch.js'
import { createSpectrumAnalyzer } from './spectrum.js'
import { measureLevel } from './levels.js'

let analyzer
let recording = false
self.onmessage = ({ data }) => {
  if (data.type === 'recording') {
    recording = data.enabled
    return
  }
  if (data.type === 'threshold') {
    analyzer?.setThreshold(data.value)
    return
  }
  const { rate, channel, threshold } = data
  const vocal = data.microphonePitch ? createVocalDecision(rate, WINDOW) : null
  analyzer = data.stereo ? null : createAnalyzer(rate, threshold, vocal)
  let mono, nextSample
  const spectrumAnalyzer = data.enableSpectrum ? createSpectrumAnalyzer(rate, undefined, data.spectrumOverlap) : null
  channel.onmessage = ({ data: { pcm, start, poolSkipped = 0, levels } }) => {
    const before = performance.now()
    if (levels) levels.received = measureLevel(pcm)
    let analysisPcm = pcm
    if (data.stereo) {
      mono ??= new Float32Array(pcm.length / 2)
      for (let i = 0; i < mono.length; i++) mono[i] = (pcm[2*i] + pcm[2*i+1]) * 0.5
      analysisPcm = mono
    }
    const end = start + analysisPcm.length
    const { results, gap } = analyzer ? analyzer.push(analysisPcm, start, !!levels) :
      {results:[], gap:nextSample !== undefined && nextSample !== start}
    nextSample = end
    const analyzedAt = performance.now()
    const processingMs = analyzedAt - before
    const level = levels?.received ?? measureLevel(pcm)
    const spectrumStart = performance.now()
    const spectrum = spectrumAnalyzer?.push(analysisPcm, start)
    const spectrumMs = spectrum ? performance.now()-spectrumStart : undefined
    const recordingPcm = recording ? pcm.slice() : undefined
    self.postMessage({
      recordingPcm,
      recordingChannels: data.stereo ? 2 : 1,
      start,
      end,
      results,
      gap,
      rms: level.rms,
      peak: level.peak,
      processingMs,
      poolSkipped,
      levels,
      workerOrigin: performance.timeOrigin,
      pcmReceived: before,
      analyzedAt,
      spectrum,
      spectrumMs,
      totalAnalysisMs: performance.now()-before,
    }, recordingPcm ? [recordingPcm.buffer] : [])
    channel.postMessage(pcm, [pcm.buffer])
  }
}
