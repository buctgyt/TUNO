import { finishScore } from './score.js'

const steps = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }
const beats = { whole: 4, half: 2, quarter: 1, eighth: 0.5, '16th': 0.25 }
const child = (el, name) =>
  Array.from(el.children).find((c) => c.localName === name)
const val = (el, name, fallback) =>
  child(el, name)?.textContent.trim() ?? fallback

export function readMusicXml(text) {
  if (/<!ENTITY/i.test(text)) throw Error('不支持自定义 XML 实体')
  const doc = new DOMParser().parseFromString(text, 'application/xml')
  const root = doc.documentElement
  if (
    doc.querySelector('parsererror') ||
    !['score-partwise', 'score-timewise'].includes(root.localName)
  )
    throw Error('需要有效的 MusicXML 乐谱文件')
  if (
    doc.querySelector(
      'repeat, ending, sound[dacapo], sound[dalsegno], sound[tocoda], measure-repeat, multiple-rest',
    )
  )
    throw Error('请先将反复、跳转或多小节休止展开再导入')
  const parts = [],
    tempos = []
  const measuresByPart = new Map()
  if (root.localName === 'score-timewise') {
    for (const measure of [...root.children].filter(
      (e) => e.localName === 'measure',
    )) {
      for (const p of [...measure.children].filter(
        (e) => e.localName === 'part',
      )) {
        const id = p.getAttribute('id')
        if (!measuresByPart.has(id)) measuresByPart.set(id, [])
        measuresByPart.get(id).push(p)
      }
    }
  } else {
    for (const p of [...root.children].filter((e) => e.localName === 'part'))
      measuresByPart.set(
        p.getAttribute('id'),
        [...p.children].filter((e) => e.localName === 'measure'),
      )
  }
  for (const [id, measures] of measuresByPart) {
    const desc = [...doc.querySelectorAll('score-part')].find(
      (p) => p.getAttribute('id') === id,
    )
    const label = desc ? val(desc, 'part-name', id) : id
    const lanes = new Map(),
      ties = new Map(),
      markers = []
    let divisions = 1,
      transpose = 0,
      measureStart = 0
    for (const measure of measures) {
      let cursor = measureStart,
        furthest = cursor,
        prior = cursor
      for (const el of measure.children) {
        const kind = el.localName
        if (kind === 'attributes') {
          divisions = Number(val(el, 'divisions', divisions))
          if (!(divisions > 0)) throw Error('MusicXML divisions 无效')
          const tr = child(el, 'transpose')
          if (tr)
            transpose =
              Number(val(tr, 'chromatic', 0)) +
              12 * Number(val(tr, 'octave-change', 0))
        } else if (kind === 'direction' || kind === 'sound') {
          const sound = kind === 'sound' ? el : child(el, 'sound'),
            met = el.querySelector('metronome')
          const beat =
            cursor +
            Number(val(sound || el, 'offset', val(el, 'offset', 0))) / divisions
          if (sound?.hasAttribute('tempo'))
            tempos.push({ beat, bpm: Number(sound.getAttribute('tempo')) })
          else if (met) {
            const bpm =
              Number(val(met, 'per-minute', NaN)) *
              beats[val(met, 'beat-unit', 'quarter')] *
              (2 - 0.5 ** met.querySelectorAll('beat-unit-dot').length)
            if (!Number.isFinite(bpm))
              throw Error('无法解析节拍器速度，请导出带 sound tempo 的旋律')
            tempos.push({ beat, bpm })
          }
          for (const mark of el.querySelectorAll('rehearsal'))
            markers.push({ beat, label: mark.textContent.trim() })
        } else if (kind === 'backup' || kind === 'forward') {
          const amount = Number(val(el, 'duration', NaN)) / divisions
          if (!(amount > 0)) throw Error('MusicXML 声部时值无效')
          cursor += (kind === 'backup' ? -1 : 1) * amount
          if (cursor < measureStart - 1e-7) throw Error('MusicXML 声部时间越界')
          furthest = Math.max(furthest, cursor)
        } else if (kind === 'note' && !child(el, 'grace')) {
          const duration = Number(val(el, 'duration', NaN)) / divisions
          if (!(duration > 0)) throw Error('MusicXML 音符缺少时值')
          const chord = child(el, 'chord'),
            beat = chord ? prior : cursor,
            end = beat + duration
          prior = beat
          if (!chord) cursor = end
          furthest = Math.max(furthest, end)
          const voice = val(el, 'voice', '1'),
            staff = val(el, 'staff', '1'),
            key = staff + '/' + voice
          if (!lanes.has(key)) lanes.set(key, [])
          const pitch = child(el, 'pitch'),
            rest = child(el, 'rest')
          if (!pitch && !rest) continue
          const midi = rest
            ? null
            : 12 * (1 + Number(val(pitch, 'octave', NaN))) +
              steps[val(pitch, 'step', '')] +
              Number(val(pitch, 'alter', 0)) +
              transpose
          const tied = [...el.querySelectorAll('tie, tied')].map((t) =>
            t.getAttribute('type'),
          )
          const tieKey = key + '/' + midi,
            previous = ties.get(tieKey)
          const n = { midi, beat, end }
          if (
            tied.includes('stop') &&
            previous &&
            Math.abs(previous.end - beat) < 1e-6
          )
            previous.end = end
          else lanes.get(key).push(n)
          if (tied.includes('start'))
            ties.set(tieKey, tied.includes('stop') && previous ? previous : n)
          else ties.delete(tieKey)
          for (const mark of el.querySelectorAll('slur, phrase')) {
            const type = mark.getAttribute('type')
            if (type === 'start' || type === 'stop')
              markers.push({
                beat: type === 'stop' ? end : beat,
                label:
                  (mark.localName === 'slur' ? '连线' : '乐句') +
                  (mark.getAttribute('number') || '1') +
                  (type === 'start' ? '开始' : '结束'),
              })
          }
        }
      }
      measureStart = furthest
    }
    for (const [key, notes] of lanes)
      parts.push({
        label: label + ' · 谱表/声部 ' + key,
        notes,
        markers,
        end: measureStart,
      })
  }
  return finishScore(parts, tempos)
}
