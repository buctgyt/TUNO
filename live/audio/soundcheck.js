// Aggregate level metadata only. All times use the shared practice clock.
import { sampleWallMs } from './practice-clock.js'

const db = rms => 20 * Math.log10(Math.max(1e-6, rms))
const median = values => values.sort((a,b) => a-b)[Math.floor(values.length/2)]

export function soundcheck(dual) {
  const buckets = new Map()
  let peak = 0
  return {
    packet(key, data, rate, timing) {
      const middle = (data.start + data.end) / 2
      const index = Math.floor(sampleWallMs(middle, rate, timing) / 100)
      if (!buckets.has(index)) buckets.set(index, {})
      const bucket = buckets.get(index)
      const lane = bucket[key] ??= { energy: 0, seconds: 0, voiced: 0 }
      const seconds = (data.end - data.start) / rate
      lane.energy += data.rms ** 2 * seconds
      lane.seconds += seconds
      if (key === 'microphone') {
        peak = Math.max(peak, data.peak)
        if (data.results.some(frame => frame.vocal?.voiced)) lane.voiced += seconds
      }
    },
    result() {
      const voices = [], differences = []
      for (const {microphone: mic, system} of buckets.values()) {
        if (!mic || mic.voiced < .04) continue
        const level = db(Math.sqrt(mic.energy / mic.seconds))
        voices.push(level)
        if (!system || system.seconds < .04) continue
        const back = db(Math.sqrt(system.energy / system.seconds))
        if (back > -48) differences.push(back - level)
      }
      const micDb = voices.length >= 5 ? Math.round(median(voices)) : null
      const gap = differences.length >= 5 ? Math.round(median(differences)) : null
      const tips = []
      if (peak >= .98) tips.push('麦克风峰值接近上限，请降低输入增益或稍微离远一点')
      if (micDb === null) tips.push('未检测到足够的人声，请检查麦克风并持续唱一个长音')
      else {
        tips.push('人声约 ' + micDb + ' dBFS')
        if (micDb < -36 && peak < .98) tips.push('人声偏轻，请靠近麦克风或提高输入增益')
        if (dual && gap === null) tips.push('未测到足够的同步伴奏，请播放音乐并跟唱再测')
        if (dual && gap !== null) {
          if (gap > 6) tips.push('伴奏高约 ' + gap + ' dB，请调低播放器音量，录完可用智能混音')
          else if (gap < -6) tips.push('人声高约 ' + -gap + ' dB，可适当提高伴奏音量')
          else tips.push('人声与伴奏电平接近')
        }
      }
      return {micDb, gap, message: tips.join('。')}
    }
  }
}
