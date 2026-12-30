import { finishScore } from './score.js'

export function readMidi(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let pos = 0,
    limit = bytes.length
  const take = (n) => {
    if (pos + n > limit) throw Error('MIDI 数据截断')
    pos += n
    return pos - n
  }
  const byte = () => v.getUint8(take(1))
  const word = () => v.getUint16(take(2))
  const long = () => v.getUint32(take(4))
  const tag = () => {
    const start = take(4)
    return String.fromCharCode(...bytes.subarray(start, start + 4))
  }
  function variable() {
    let n = 0
    for (let i = 0; i < 4; i++) {
      const b = byte()
      n = n * 128 + (b & 127)
      if (b < 128) return n
    }
    throw Error('MIDI 变长整数无效')
  }
  if (tag() !== 'MThd') throw Error('缺少 MIDI 文件头')
  const header = long(),
    head = take(header)
  if (header < 6) throw Error('MIDI 文件头过短')
  const format = v.getUint16(head),
    count = v.getUint16(head + 2),
    ppq = v.getUint16(head + 4)
  if (format > 1 || !count || !ppq) throw Error('支持 MIDI 0/1 型文件')
  const smpte = Boolean(ppq & 0x8000)
  const fps = 256 - (ppq >> 8)
  if (smpte && (![24, 25, 29, 30].includes(fps) || !(ppq & 255)))
    throw Error('无效 SMPTE 时基')
  const unit = smpte ? (fps === 29 ? 30000 / 1001 : fps) * (ppq & 255) : ppq
  const parts = [],
    tempos = [],
    markers = [],
    decoder = new TextDecoder()
  for (let i = 0; i < count; i++) {
    if (tag() !== 'MTrk') throw Error('缺少 MIDI 音轨')
    const size = long(),
      end = pos + size
    if (end > bytes.length) throw Error('MIDI 音轨截断')
    limit = end
    const lanes = new Map(),
      active = new Map(),
      ambiguous = new Set()
    let tick = 0,
      status = 0,
      name = '轨道 ' + (i + 1)
    while (pos < end) {
      tick += variable()
      const beat = tick / unit
      if (bytes[pos] >= 128) status = byte()
      if (status === 255 || status === 240 || status === 247) {
        const type = status === 255 ? byte() : -1,
          length = variable(),
          start = take(length)
        if (type === 81) {
          if (length !== 3) throw Error('MIDI 速度长度无效')
          if (!smpte)
            tempos.push({
              beat,
              bpm:
                60e6 /
                (bytes[start] * 65536 +
                  bytes[start + 1] * 256 +
                  bytes[start + 2]),
            })
        }
        if ([3, 6, 7].includes(type)) {
          const label = decoder.decode(
            bytes.subarray(start, start + Math.min(length, 250)),
          )
          if (type === 3) name = label || name
          else markers.push({ beat, label })
        }
        status = 0
        continue
      }
      if (status < 128 || status >= 240) throw Error('无效 MIDI 事件')
      const kind = status >> 4,
        channel = status & 15,
        pitch = byte(),
        velocity = [12, 13].includes(kind) ? 0 : byte()
      if (pitch >= 128 || velocity >= 128) throw Error('无效 MIDI 数据字节')
      if (channel === 9 || (kind !== 8 && kind !== 9)) continue
      if (!lanes.has(channel)) lanes.set(channel, [])
      const key = channel * 128 + pitch
      if (kind === 9 && velocity) {
        if (active.has(key)) ambiguous.add(channel)
        active.set(key, beat)
      } else if (active.has(key)) {
        const onset = active.get(key)
        if (beat > onset)
          lanes.get(channel).push({ midi: pitch, beat: onset, end: beat })
        active.delete(key)
      }
    }
    if (active.size) throw Error('MIDI 存在未结束的音符')
    for (const [channel, notes] of lanes)
      if (!ambiguous.has(channel))
        parts.push({
          label: name + ' · Ch ' + (channel + 1),
          notes,
          end: tick / unit,
        })
    limit = bytes.length
  }
  return finishScore(parts, smpte ? [{ beat: 0, bpm: 60 }] : tempos, markers)
}
