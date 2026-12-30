import { plotColors } from './plot-colors.js'
const $ = (id) => document.getElementById(id)
const fmt = (n, d = 1) => (Number.isFinite(n) ? n.toFixed(d) : '—')
const signed = (n) => (n == null ? '—' : (n >= 0 ? '+' : '') + fmt(n))
const make = (tag, text) => {
  const node = document.createElement(tag)
  node.textContent = text
  return node
}
export function playbackStart(m) {
  return Math.min(
    0,
    (m.tracks.microphone.startSec || 0) + (m.offsetMs || 0) / 1000,
  )
}
export function bindVocalReport(api, jump) {
  const panel = $('analysis-report'),
    chart = $('session-chart'),
    toggle = $('show-report'),
    back = $('show-history')
  let report = null,
    session = null,
    generation = 0,
    page = 0,
    reviewPage = 0,
    selected = -1
  const size = 16,
    canvas = $('note-timeline')
  function time(n) {
    return Math.min(
      session.duration,
      Math.max(playbackStart(session), n + (session.offsetMs || 0) / 1000),
    )
  }
  function visit(index) {
    const n = report?.notes[index]
    if (!n) return
    selected = index
    page = Math.floor(index / size)
    table()
    timeline()
    jump(time(n.startSec))
  }
  function timeline() {
    const ctx = canvas.getContext('2d'),
      w = canvas.clientWidth,
      h = canvas.clientHeight
    if (!report || !w || !h || !session.duration) return
    const scale = Math.min(2, devicePixelRatio || 1)
    canvas.width = Math.round(w * scale)
    canvas.height = Math.round(h * scale)
    ctx.scale(scale, scale)
    const notes = report.notes
    let low = 60,
      high = 72
    for (const n of notes) {
      low = Math.min(
        low,
        Math.floor(
          Math.min(
            n.midi,
            n.glideStartMidi ?? n.midi,
            n.glideEndMidi ?? n.midi,
          ),
        ),
      )
      high = Math.max(
        high,
        Math.ceil(
          Math.max(
            n.midi,
            n.glideStartMidi ?? n.midi,
            n.glideEndMidi ?? n.midi,
          ),
        ),
      )
    }
    const colors = plotColors(canvas)
    for (let m = low; m <= high; m += 3) {
      const y = 6 + ((high - m) / (high - low)) * (h - 28)
      ctx.fillStyle = colors.grid
      ctx.fillRect(0, y, w, 1)
    }
    const lo = playbackStart(session),
      span = session.duration - lo
    ctx.fillStyle = colors.muted
    ctx.font = '11px Consolas, monospace'
    for (const fraction of [0, 0.25, 0.5, 0.75, 1]) {
      ctx.textAlign =
        fraction === 0 ? 'left' : fraction === 1 ? 'right' : 'center'
      ctx.fillText(fmt(lo + fraction * span, 1) + ' s', w * fraction, h - 4)
    }
    notes.forEach((n, i) => {
      const x = ((time(n.startSec) - lo) / span) * w,
        y = 6 + ((high - n.midi) / (high - low)) * (h - 28)
      ctx.fillStyle =
        i === selected
          ? colors.ink
          : n.uncertain
            ? colors.muted
            : colors.voice
      if (n.kind === 'glide') {
        ctx.strokeStyle = ctx.fillStyle
        ctx.lineWidth = 3
        ctx.beginPath()
        ctx.moveTo(x, 6 + ((high - n.glideStartMidi) / (high - low)) * (h - 28))
        ctx.lineTo(
          ((time(n.endSec) - lo) / span) * w,
          6 + ((high - n.glideEndMidi) / (high - low)) * (h - 28),
        )
        ctx.stroke()
        return
      }
      ctx.fillRect(
        x,
        y - 3,
        Math.max(1, ((time(n.endSec) - time(n.startSec)) / span) * w),
        6,
      )
    })
  }
  canvas.onclick = (e) => {
    if (!report || !session) return
    const r = canvas.getBoundingClientRect(),
      t =
        playbackStart(session) +
        ((e.clientX - r.left) / r.width) *
          (session.duration - playbackStart(session))
    const i = report.notes.findIndex(
      (n) => time(n.startSec) <= t && t < time(n.endSec),
    )
    if (i >= 0) visit(i)
  }
  document.addEventListener('appearance-change', timeline)
  new ResizeObserver(timeline).observe(canvas)
  function table() {
    const body = $('report-rows')
    body.replaceChildren()
    const notes = report.notes
    for (
      let i = page * size;
      i < Math.min(notes.length, (page + 1) * size);
      i++
    ) {
      const n = notes[i],
        tr = document.createElement('tr'),
        cell = document.createElement('td')
      const btn = make('button', (n.kind === 'glide' ? '滑音 · ' : '') + n.note)
      btn.type = 'button'
      btn.dataset.noteIndex = i
      btn.onclick = () => visit(i)
      btn.setAttribute(
        'aria-label',
        '定位 ' + n.note + ' ' + fmt(time(n.startSec), 2) + ' 秒',
      )
      if (i === selected) btn.className = 'selected-note'
      cell.append(btn)
      tr.append(cell)
      const details = [
        fmt(time(n.startSec), 2) + '–' + fmt(time(n.endSec), 2),
        fmt(n.duration, 2),
        fmt(n.medianHz) + ' / ' + fmt(n.midi, 2),
        signed(n.cents),
        fmt(n.spreadCents) + ' / ' + fmt(n.madCents),
        fmt(n.validRatio * 100, 0) + '%',
        signed(n.driftCents),
        n.vibrato
          ? fmt(n.vibrato.hz) + ' Hz · ±' + fmt(n.vibrato.depthCents, 0) + ' ¢'
          : '—',
        n.uncertain
          ? '不确定 · ' + n.reasons.join('、')
          : n.kind === 'glide'
            ? signed(n.glideCents) + ' ¢'
            : '持续音段',
      ]
      for (const str of details) tr.append(make('td', str))
      body.append(tr)
    }
    $('report-page').textContent =
      (notes.length ? page + 1 : 0) + ' / ' + Math.ceil(notes.length / size)
    $('report-prev').disabled = page === 0
    $('report-next').disabled = (page + 1) * size >= notes.length
  }
  function reviews() {
    const box = $('review-items')
    box.replaceChildren()
    if (!report.review.length) box.textContent = '本次没有触发回听标记。'
    for (const { index, reasons } of report.review.slice(
      reviewPage * 6,
      reviewPage * 6 + 6,
    )) {
      const n = report.notes[index],
        b = make(
          'button',
          fmt(time(n.startSec), 2) +
            ' s · ' +
            n.note +
            ' · ' +
            reasons.join('、'),
        )
      b.onclick = () => visit(index)
      box.append(b)
    }
    $('review-prev').hidden = reviewPage === 0
    $('review-next').hidden = (reviewPage + 1) * 6 >= report.review.length
  }
  function render() {
    const r = report,
      range = r.range
    $('report-range').textContent = range
      ? range.low.name + ' – ' + range.high.name
      : '—'
    $('range-detail').textContent = range
      ? fmt(range.low.hz) +
        '–' +
        fmt(range.high.hz) +
        ' Hz · ' +
        fmt(range.semitones) +
        ' 半音'
      : '缺少可靠的持续音段'
    $('report-voiced').textContent = fmt(r.voicedSec, 2) + ' s'
    $('report-stability').textContent = fmt(r.stabilityMadCents) + ' ¢'
    $('report-motion').textContent =
      r.notes.filter((n) => n.vibrato).length +
      ' 段疑似颤音 · ' +
      r.notes.filter((n) => n.kind === 'glide').length +
      ' 段滑音'
    $('report-extremes').textContent = r.observedHz
      ? '有效帧最低 / 最高 ' +
        r.observedHz.map((x) => fmt(x) + ' Hz').join(' / ')
      : '未检测到有效音高'
    const hist = $('pitch-distribution')
    hist.replaceChildren()
    const max = Math.max(0, ...r.distribution.map((b) => b.seconds))
    for (const b of r.distribution) {
      const line = make('div', ''),
        bar = make('i', '')
      bar.style.width = (100 * b.seconds) / max + '%'
      const track = make('span', '')
      track.append(bar)
      line.append(
        make('b', b.note),
        track,
        make('small', fmt(b.seconds, 2) + ' s'),
      )
      hist.append(line)
    }
    table()
    reviews()
    timeline()
  }
  function view(value) {
    panel.hidden = !value
    chart.hidden = value
    chart.style.display = value ? 'none' : ''
    toggle.setAttribute('aria-pressed', String(value))
    back.setAttribute('aria-pressed', String(!value))
    if (value) timeline()
  }
  $('report-prev').onclick = () => {
    page--
    table()
  }
  $('report-next').onclick = () => {
    page++
    table()
  }
  $('review-prev').onclick = () => {
    reviewPage--
    reviews()
  }
  $('review-next').onclick = () => {
    reviewPage++
    reviews()
  }
  async function load(m, allowLegacyWav = false) {
    const token = ++generation
    session = m
    report = null
    page = reviewPage = 0
    selected = -1
    $('report-content').hidden = true
    $('report-status').textContent = '正在分析麦克风音轨…'
    $('report-retry').hidden = true
    try {
      const r = await api.report(m.id, allowLegacyWav)
      if (token !== generation) return
      report = r
      document.dispatchEvent(new CustomEvent('session-metadata',{detail:{id:m.id,hasReport:true}}))
      $('report-status').textContent = [
        r.source === 'saved-mpm'
          ? '使用录音时测得的音高'
          : '从演唱录音重新分析音高',
        ...r.warnings,
      ].join(' · ')
      $('report-content').hidden = false
      render()
    } catch (e) {
      if (token === generation) {
        $('report-status').textContent = '报告未生成 · ' + e.message
        $('report-retry').hidden = false
      }
    }
  }
  $('report-retry').onclick = () => {
    if (session) void load(session, true)
  }
  return {
    view,
    load,
    clear() {
      generation++
      session = report = null
      view(false)
    },
  }
}
