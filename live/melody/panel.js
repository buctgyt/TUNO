import { plotColors } from '../plot-colors.js'
import { bindStems } from '../stems.js'
import markup from './panel.html?raw'
import { readMidi } from './midi.js'
import { readMusicXml } from './musicxml.js'
import {
  compareMelody,
  defaults,
  ranges,
  settings,
  lowerBound,
} from './compare.js'
import { midiHz, nearestNote } from '../../src/audio/music/note-conversion.js'
const $ = (id) => document.getElementById(id)
const num = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : '—')
const percent = (v) => (Number.isFinite(v) ? num(100 * v, 1) + '%' : '—')
const input = (k) => $('melody-' + k)
export function bindMelody(api, jump, useVocalAudio) {
  $('session-player').insertAdjacentHTML('beforeend', markup)
  const importer = document.querySelector('.melody-import')
  function placeImporter(inSession) {
    const host = $(inSession ? 'session-score-slot' : 'song-score-slot')
    if (importer.parentElement === host) return
    host.append(importer)
    importer.open = false
    importer.querySelector('small').textContent = inSession ? '导入后可预览对比，再保存到本次录音。' : '旋律可关联到选中的参考音频，也可单独导入。'
  }
  const stems = bindStems($('session-stems'),api,'session',jump)
  const panel = input('panel'),
    state = input('state'),
    choice = input('choice'),
    canvas = input('chart'),
    status = $('melody-import-status')
  let session = null,
    series = null,
    report = null,
    vocal = null,
    score = null,
    result = null,
    config = {},
    link = null
  let rowsPage = 0,
    epoch = 0,
    selection = 0,
    loading = null,
    catalog = [],
    fileLanes = [],
    filename = '',
    position = 0,
    visibleLeft = 0,
    visibleSpan = 1
  const pageSize = 16
  for (const [k, [min, max]] of Object.entries(ranges)) {
    input(k).min = min
    input(k).max = max
  }
  function message(e) {
    return e?.message || String(e)
  }
  function fillChoices() {
    const previous = choice.value
    choice.replaceChildren(
      new Option('选择曲库旋律', ''),
      new Option('Reference Vocal · 分离原唱', 'vocal'),
      ...catalog.map(
        (m) =>
          new Option(
            m.title +
              ' · ' +
              m.voice +
              (session?.reference?.id && m.libraryId === session.reference.id
                ? ' · 本伴奏'
                : ''),
            m.id,
          ),
      ),
    )
    choice.value = previous
  }
  function clearResult() {
    vocal = score = result = null
    useVocalAudio(null)
    selection++
    input('editor').hidden = true
  }
  function renderControls() {
    for (const k of Object.keys(ranges)) input(k).value = config[k]
    input('confirm').checked = config.confirmed
  }
  async function choose(key, saved = null) {
    clearResult()
    const token = selection
    if (!key) {
      state.textContent = '乐谱对比可选择曲库中的 MIDI 或 MusicXML。'
      return
    }
    try {
      let found
      if (key === 'vocal') {
        const curve = await api.stemCurve('session',session.id)
        if (token !== selection) return
        if (!curve) throw Error('请先在上方关联原版并提取人声')
        vocal = curve
        saved = curve.options
        found = {
          libraryId: curve.libraryId, phrases: [],
          events: curve.notes.map(n => ({
            start:n.startSec, duration:n.duration, name:n.note, midi:n.midi,
            referenceReason: n.kind === 'glide' ? '原唱滑音' : n.uncertain ? '原唱待确认 · '+n.reasons.join('、') : ''
          }))
        }
      } else found = await api.melody(key)
      if (token !== selection || !session) return
      score = found
      config = settings(
        saved || {
          ...defaults,
          offset:
            session.reference?.id && score.libraryId === session.reference.id
              ? -(session.referenceSec || 0)
              : 0,
        },
      )
      renderControls()
      rowsPage = 0
      input('editor').hidden = false
      state.textContent = saved
        ? '已读取本次对齐参数'
        : '预览 · 尚未保存到录音'
      recalculate()
    } catch (e) {
      if (token === selection) state.textContent = message(e)
    }
  }
  $('session-stems').addEventListener('stem-source-change', () => {
    if (choice.value === 'vocal') void choose('vocal')
  })
  choice.onchange = () =>
    void choose(
      choice.value,
      link?.melodyId === choice.value ? link.options : null,
    )
  const file = $('melody-file'),
    voice = $('melody-voice'),
    commit = $('melody-import')
  let fileRevision = 0
  file.onchange = async () => {
    const version = ++fileRevision,
      f = file.files[0]
    commit.disabled = true
    voice.replaceChildren()
    fileLanes = []
    if (!f) return
    try {
      if (f.size > 8 * 1024 * 1024) throw Error('乐谱大小上限为 8 MiB')
      const bytes = new Uint8Array(await f.arrayBuffer())
      if (version !== fileRevision) return
      const xml = /\.(musicxml|xml)$/i.test(f.name)
      if (!xml && !/\.midi?$/i.test(f.name))
        throw Error('请选择 MIDI 或 MusicXML 文件')
      const utf16 =
        bytes[0] === 0xff && bytes[1] === 0xfe
          ? 'utf-16le'
          : bytes[0] === 0xfe && bytes[1] === 0xff
            ? 'utf-16be'
            : 'utf-8'
      fileLanes = xml
        ? readMusicXml(new TextDecoder(utf16).decode(bytes))
        : readMidi(bytes)
      filename = f.name
      voice.replaceChildren(
        ...fileLanes.map((v, i) => new Option(v.label, String(i))),
      )
      commit.disabled = false
      status.textContent = '请选择要练唱的单声部。'
    } catch (e) {
      if (version === fileRevision) status.textContent = message(e)
    }
  }
  commit.onclick = async () => {
    const lane = fileLanes[Number(voice.value)]
    if (!lane) return
    const version = fileRevision,
      current = epoch
    commit.disabled = true
    try {
      const key = await api.addMelody({
        title: filename,
        voice: lane.label,
        events: lane.events,
        phrases: lane.phrases,
        libraryId: panel.contains(importer) ? session?.reference?.id || null : $('music-choice').value || null,
      })
      catalog = await api.melodies()
      fillChoices()
      if (version === fileRevision) {
        file.value = ''
        fileLanes = []
        voice.replaceChildren()
        status.textContent = '旋律已保存到曲库。'
      }
      if (current === epoch && session && !panel.hidden) {
        choice.value = key
        await choose(key)
      }
    } catch (e) {
      status.textContent = message(e)
    } finally {
      commit.disabled = !fileLanes.length
    }
  }
  function recalculate() {
    if (!score || !series || !report) return
    try {
      config = settings({
        ...config,
        ...Object.fromEntries(
          Object.keys(ranges).map((k) => [
            k,
            input(k).value === '' ? NaN : Number(input(k).value),
          ]),
        ),
        confirmed: input('confirm').checked,
      })
      if (vocal && !panel.hidden) useVocalAudio(config)
      result = compareMelody(score, series, report.notes, config)
      input('save').disabled = false
      const s = result.summary
      input('summary').textContent =
        '音高命中 ' +
        percent(s.pitchAccuracy) +
        '（' +
        s.inTune +
        '/' +
        s.evaluated +
        '） · 起音命中 ' +
        percent(s.rhythmAccuracy) +
        '（' +
        s.rhythmHits +
        '/' +
        s.rhythmKnown +
        '） · 漏唱率 ' +
        percent(s.missRate) +
        '（' +
        s.missed +
        '/' +
        s.evaluated +
        '） · 有效发声覆盖 ' +
        percent(s.coverage)
      input('labels').textContent =
        s.total +
        ' 个目标音 · ' +
        s.pending +
        ' 个待确认 · ' +
        (series.source === 'wav-mpm' ? '从录音重新分析' : '已保存的演唱音高') +
        (series.warnings.length ? ' · ' + series.warnings.join(' · ') : '')
      table()
      draw(position)
    } catch (e) {
      result = null
      input('save').disabled = true
      state.textContent = message(e)
      input('summary').textContent = '请修正参数'
      input('labels').textContent = ''
      input('rows').replaceChildren()
      draw(position)
    }
  }
  for (const k of [...Object.keys(ranges), 'confirm'])
    input(k).oninput = () => {
      if (k === 'offset' || k === 'speed') input('confirm').checked = false
      state.textContent = '有未保存的修改'
      recalculate()
    }
  input('save').onclick = async () => {
    if (!result || !session) return
    const token = selection,
      key = choice.value,
      snapshot = config, snapshotSessionId = session.id
    try {
      if (vocal) await api.saveVocalAlignment(snapshotSessionId,vocal.libraryId,snapshot)
      else {
        await api.saveMelodyLink(snapshotSessionId, key, snapshot)
        document.dispatchEvent(new CustomEvent('session-metadata',{detail:{id:snapshotSessionId,hasMelody:true}}))
      }
      if (token === selection) {
        if (key !== 'vocal') link = { melodyId: key, options: snapshot }
        if (config === snapshot) state.textContent = '旋律与对齐参数已保存'
      }
    } catch (e) {
      if (token === selection) state.textContent = message(e)
    }
  }
  function table() {
    if (!result) return
    const body = input('rows')
    body.replaceChildren()
    const excluded = new Set(config.excluded)
    for (const n of result.notes.slice(
      rowsPage * pageSize,
      (rowsPage + 1) * pageSize,
    )) {
      const tr = body.insertRow(),
        btn = document.createElement('button')
      btn.textContent = n.name
      btn.dataset.targetIndex = n.index
      btn.onclick = () => jump(n.start)
      tr.insertCell().append(btn)
      for (const str of [
        num(n.start, 3),
        num(n.hz),
        num(n.cents),
        num(n.mad),
        percent(n.coverage),
        num(n.onsetMs, 0),
        n.status + (n.reason ? ' · ' + n.reason : '') + ' / ' + n.rhythm,
      ])
        tr.insertCell().textContent = str
      const check = document.createElement('input')
      check.type = 'checkbox'
      check.checked = excluded.has(n.index)
      check.setAttribute('aria-label', '标记第 ' + (n.index + 1) + ' 音待确认')
      check.onchange = () => {
        if (check.checked) excluded.add(n.index)
        else excluded.delete(n.index)
        config = { ...config, excluded: [...excluded] }
        state.textContent = '有未保存的修改'
        recalculate()
      }
      tr.insertCell().append(check)
    }
    input('prev').disabled = rowsPage === 0
    input('next').disabled = (rowsPage + 1) * pageSize >= result.notes.length
    input('page').textContent =
      rowsPage + 1 + ' / ' + Math.ceil(result.notes.length / pageSize)
  }
  input('prev').onclick = () => {
    rowsPage--
    table()
  }
  input('next').onclick = () => {
    rowsPage++
    table()
  }
  function draw(t) {
    position = t
    if (!panel.hidden) stems.draw(t,series)
    if (panel.hidden || !session || input('editor').hidden) return
    const w = canvas.clientWidth,
      h = canvas.clientHeight,
      ctx = canvas.getContext('2d')
    if (!w || !h) return
    const scale = Math.min(2, devicePixelRatio)
    if (
      canvas.width !== Math.round(w * scale) ||
      canvas.height !== Math.round(h * scale)
    ) {
      canvas.width = Math.round(w * scale)
      canvas.height = Math.round(h * scale)
    }
    ctx.setTransform(scale, 0, 0, scale, 0, 0)
    ctx.clearRect(0, 0, w, h)
    if (!result) return
    const shift = (series.offsetMs || 0) / 1000,
      origin = Math.min(0, series.start + shift)
    visibleSpan = Math.min(12, Math.max(0.1, session.duration - origin))
    visibleLeft = Math.max(
      origin,
      Math.min(t - visibleSpan / 3, session.duration - visibleSpan),
    )
    const right = visibleLeft + visibleSpan
    const a = lowerBound(series.times, visibleLeft - shift),
      b = lowerBound(series.times, right - shift)
    const idx = lowerBound(result.notes, visibleLeft, (n) => n.end)
    const targets = []
    let low = 128,
      high = 0
    for (
      let i = idx;
      i < result.notes.length && result.notes[i].start <= right;
      i++
    ) {
      const n = result.notes[i]
      targets.push(n)
      low = Math.min(low, n.midi)
      high = Math.max(high, n.midi)
    }
    for (let i = a; i < b; i++)
      if (Number.isFinite(series.pitches[i])) {
        low = Math.min(low, series.pitches[i])
        high = Math.max(high, series.pitches[i])
      }
    if (low > high) {
      low = 60
      high = 72
    }
    low = Math.floor(low) - 2
    high = Math.ceil(high) + 2
    const x = (s) => 36 + ((s - visibleLeft) * (w - 42)) / visibleSpan,
      y = (m) => 8 + ((high - m) * (h - 34)) / (high - low)
    const colors = plotColors(canvas)
    ctx.font = '11px Consolas, monospace'
    for (
      let m = low;
      m <= high;
      m += Math.max(1, Math.ceil((high - low) / 6))
    ) {
      ctx.fillStyle = colors.grid
      ctx.fillRect(34, y(m), w - 34, 1)
      ctx.fillStyle = colors.muted
      ctx.fillText(nearestNote(midiHz(m)).name, 2, y(m) + 3)
    }
    for (const n of targets) {
      ctx.fillStyle = colors.goal
      ctx.fillRect(
        x(Math.max(n.start, visibleLeft)),
        y(n.midi) - 2,
        Math.max(
          1,
          x(Math.min(n.end, right)) - x(Math.max(n.start, visibleLeft)),
        ),
        4,
      )
    }
    if (vocal) {
      const origin = config.offset + vocal.window / (2 * vocal.rate * config.speed)
      const step = vocal.hop / (vocal.rate * config.speed)
      ctx.strokeStyle = colors.reference
      ctx.setLineDash([4,3])
      ctx.lineWidth = 1.7
      ctx.beginPath()
      let connected = false
      for (let i = Math.max(0,Math.floor((visibleLeft-origin)/step)); i < vocal.pitches.length; i++) {
        const sec = origin+i*step
        if (sec > right) break
        const value = vocal.pitches[i]
        if (Number.isFinite(value)) {
          if (connected) ctx.lineTo(x(sec),y(value))
          else ctx.moveTo(x(sec),y(value))
        }
        connected = Number.isFinite(value)
      }
      ctx.stroke()
      ctx.setLineDash([])
    }
    ctx.strokeStyle = colors.voice
    ctx.lineWidth = 1.6
    ctx.beginPath()
    let previous = -Infinity
    for (let i = a; i < b; i++) {
      const m = series.pitches[i],
        time = series.times[i]
      if (!Number.isFinite(m)) {
        previous = -Infinity
        continue
      }
      if (series.octaveSteps?.[i] || time - previous > (1.5 * series.hop) / series.rate)
        ctx.moveTo(x(time + shift), y(m))
      else ctx.lineTo(x(time + shift), y(m))
      previous = time
    }
    ctx.stroke()
    ctx.fillStyle = colors.ink
    ctx.fillRect(x(t), 4, 1, h - 23)
    ctx.fillText(num(visibleLeft, 1) + ' s', 36, h - 3)
    ctx.fillText(num(right, 1) + ' s', w - 45, h - 3)
    const from = lowerBound(
        score.phrases,
        (visibleLeft - config.offset) * config.speed,
        (m) => m.time,
      ),
      labels = []
    for (let i = from; i < score.phrases.length && labels.length < 10; i++) {
      const m = score.phrases[i],
        s = config.offset + m.time / config.speed
      if (s > right) break
      labels.push(num(s, 2) + ' s ' + m.label)
    }
    input('markers').textContent = labels.join(' · ')
  }
  canvas.onclick = (e) => {
    if (!result) return
    const r = canvas.getBoundingClientRect(),
      t =
        visibleLeft + ((e.clientX - r.left - 36) * visibleSpan) / (r.width - 42)
    const i = lowerBound(result.notes, t, (n) => n.end),
      n = result.notes[i]
    if (n && n.start <= t) {
      rowsPage = Math.floor(i / pageSize)
      table()
      jump(n.start)
    }
  }
  document.addEventListener('appearance-change', () => draw(position))
  new ResizeObserver(() => draw(position)).observe(canvas)
  async function show() {
    panel.hidden = false
    placeImporter(true)
    void stems.refresh()
    if (!session || loading) {
      if (vocal && result) useVocalAudio(config)
      draw(position)
      return
    }
    const current = epoch,
      key = session.id
    state.textContent = '读取本机旋律和麦克风检测帧…'
    loading = Promise.all([
      api.melodies(),
      api.melodyLink(key),
      api.pitchSeries(key),
      api.report(key),
    ])
    try {
      const [all, binding, frames, r] = await loading
      if (epoch !== current) return
      catalog = all
      link = binding
      series = frames
      stems.draw(position, series)
      report = r
      fillChoices()
      const suggested =
        binding?.melodyId || (session.backing === 'instrumental' ? 'vocal' : '') ||
        all.find((m) => m.libraryId && m.libraryId === session.reference?.id)
          ?.id ||
        ''
      choice.value = suggested
      await choose(suggested, binding?.options)
    } catch (e) {
      if (epoch === current) {
        state.textContent = message(e)
        loading = null
      }
    }
  }
  return {
    open(m, prefix) {
      placeImporter(false)
      stems.open(m,prefix,false)
      epoch++
      session = m
      series = report = link = loading = null
      position = 0
      panel.hidden = true
      clearResult()
      choice.replaceChildren(new Option('选择曲库旋律', ''))
    },
    show,
    hide() {
      placeImporter(false)
      stems.pause()
      useVocalAudio(null)
      panel.hidden = true
    },
    draw,
  }
}
