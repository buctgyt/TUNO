// AudioSource.acquire returns a live audio-only MediaStream owned by createSession.
export const microphone = {
  name: '麦克风',
  acquire(device, media = navigator.mediaDevices) {
    const audio = { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false }
    if (device) audio.deviceId = { exact: device }
    return media.getUserMedia({ audio })
  },
}

export const systemAudio = {
  name: '系统音频',
  async acquire(_device, media = navigator.mediaDevices, stereo = false) {
    if (!globalThis.tunoDesktop?.windowsLoopback) throw Error('系统声音捕获需要 Windows 桌面版。')
    const stream = await media.getDisplayMedia({
      video: { frameRate: { ideal: 1, max: 1 } },
      audio: { ...(stereo && {channelCount:{ideal:2}}), echoCancellation: false, noiseSuppression: false, autoGainControl: false, suppressLocalAudioPlayback: false },
    })
    // Never attach the video track to an element, canvas, recorder or peer connection.
    try {
      for (const track of stream.getVideoTracks()) {
        track.stop()
        stream.removeTrack(track)
      }
      if (!stream.getAudioTracks().some(track => track.readyState === 'live')) {
        throw Error('未获得可用的系统音频轨道，请检查 Windows 默认输出设备并重试。')
      }
      return stream
    } catch (error) {
      stream.getTracks().forEach(track => track.stop())
      throw error
    }
  },
}

// The default entry may be redacted. On an ambiguous change, let the user reconnect explicitly.
export function defaultOutput(devices) {
  const device = devices.find(d => d.kind === 'audiooutput' && d.deviceId === 'default')
  return device?.groupId || device?.label || null
}
