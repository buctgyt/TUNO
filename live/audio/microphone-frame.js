export const MIC_PITCH_VERSION = 'mpm-v1.10.1/octave-residual-4'
export const LEGACY_PITCH_VERSION = 'mpm/legacy-clarity-1'

export function supportsUncertainPitch(version) {
  return version === MIC_PITCH_VERSION || version === 'mpm-v1.10.1/octave-peaks-3' ||
    version === 'mpm-v1.10.1/weak-gate-2'
}
export function isMicrophonePitchVersion(version) {
  return supportsUncertainPitch(version) || version === 'mpm-v1.10.1/decision-1'
}

export function microphoneFrame(frame, timestamp) {
  const v = frame.vocal
  if (!v) throw Error('麦克风检测帧缺少实时判决')
  const reason = v.octaveReason
  return {
    timestamp, rawF0: frame.rawHz, clarity: frame.clarity, rms: v.rms,
    voicingState: v.voiced ? 'voiced' : v.uncertain ? 'uncertain' : 'unvoiced', correctedF0: v.correctedHz,
    octaveCorrection: v.voiced && reason === 'longer-period-odd-harmonics' ? -1 :
      v.voiced && reason === 'shorter-period-history' ? 1 : 0,
    correctionReason: reason, gateReason: v.gateReason,
    octaveAmbiguous: v.octaveAmbiguous, octaveStep: !!v.octaveStep,
    confidence: frame.clarity, algorithmVersion: MIC_PITCH_VERSION,
  }
}

// The manifest selects a single interpretation for the entire recording.
export function pitchHz(row, algorithmVersion, legacyLimits) {
  if (row.algorithmVersion !== algorithmVersion || (algorithmVersion === undefined && 'correctedF0' in row))
    throw Error('麦克风帧与录音清单的音高判决版本不一致')
  if (algorithmVersion !== undefined) {
    if (!isMicrophonePitchVersion(algorithmVersion)) throw Error('不支持的麦克风音高判决版本')
    if (supportsUncertainPitch(algorithmVersion) && row.voicingState === 'uncertain' && row.correctedF0 === null) return null
    if (row.voicingState === 'unvoiced' && row.correctedF0 === null) return null
    if (row.voicingState === 'voiced' && Number.isFinite(row.correctedF0) && row.correctedF0 > 0)
      return row.correctedF0
    throw Error('麦克风有声状态与修正频率不一致')
  }
  const {hz, clarity} = row
  return Number.isFinite(hz) && hz >= legacyLimits.minHz && hz <= legacyLimits.maxHz &&
    Number.isFinite(clarity) && clarity >= legacyLimits.clarity ? hz : null
}

export function historyFrame(row, version) {
  if (row.gap || (version === undefined && row.algorithmVersion === undefined && !('correctedF0' in row))) return row
  const hz = pitchHz(row, version)
  return {...row, hz, midi: hz === null ? null : 69 + 12 * Math.log2(hz / 440)}
}
