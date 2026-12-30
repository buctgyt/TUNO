import { PitchDetector } from 'pitchy'

export const defaults = {
  clarityThreshold: 0.90, minHz: 60, maxHz: 1500, hop: 256,
}

export function createMpm(windowSize, config = defaults) {
  const detector = PitchDetector.forFloat32Array(windowSize)
  return (pcm, sampleRate) => {
    const [raw, clarity] = detector.findPitch(pcm, sampleRate)
    const voiced = Number.isFinite(raw) && raw >= config.minHz && raw <= config.maxHz &&
      clarity >= config.clarityThreshold
    return { raw_f0_hz: raw, clarity, predicted_voiced: voiced, predicted_f0_hz: voiced ? raw : null }
  }
}
