import { midiHz, nearestNote } from '../../src/audio/music/note-conversion.js'

// Positions supplied by both readers are quarter-note beats, including pickups.
export function finishScore(parts, tempos, markers = []) {
  const map = [{ beat: 0, bpm: 120, sec: 0 }]
  for (const e of tempos.sort((a, b) => a.beat - b.beat)) {
    if (!(e.bpm > 0 && Number.isFinite(e.bpm) && e.beat >= 0))
      throw Error('速度标记无效')
    const last = map.at(-1)
    if (e.beat === last.beat) last.bpm = e.bpm
    else
      map.push({ ...e, sec: last.sec + ((e.beat - last.beat) * 60) / last.bpm })
  }
  function seconds(beat) {
    let lo = 0,
      hi = map.length
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1
      if (map[mid].beat <= beat) lo = mid
      else hi = mid
    }
    return map[lo].sec + ((beat - map[lo].beat) * 60) / map[lo].bpm
  }
  const lanes = []
  for (const part of parts) {
    const events = [],
      sorted = part.notes.sort((a, b) => a.beat - b.beat)
    let end = 0,
      overlap = false
    const insert = (a, b, midi) => {
      const start = seconds(a),
        duration = seconds(b) - start
      events.push({
        start,
        duration,
        midi,
        name: midi === null ? '休止' : nearestNote(midiHz(midi)).name,
      })
    }
    for (const n of sorted) {
      if (
        !(n.end > n.beat && n.beat >= 0 && Number.isFinite(n.end)) ||
        (n.midi !== null &&
          !(Number.isFinite(n.midi) && n.midi >= 0 && n.midi <= 127))
      )
        throw Error('音符时值或音高无效')
      if (n.beat < end - 1e-6) {
        overlap = true
        break
      }
      if (n.beat > end + 1e-6) insert(end, n.beat, null)
      insert(n.beat, n.end, n.midi)
      end = n.end
    }
    if (part.end > end + 1e-6) insert(end, part.end, null)
    if (!overlap && events.some((n) => n.midi !== null))
      lanes.push({
        label: part.label,
        events,
        phrases: [...markers, ...(part.markers || [])]
          .map((m) => ({ time: seconds(m.beat), label: m.label }))
          .sort((a, b) => a.time - b.time),
      })
  }
  if (!lanes.length)
    throw Error('没有可独立比较的单声部旋律，请导出单声部人声谱。')
  return lanes
}
