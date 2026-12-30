import { plotColors } from './plot-colors.js'
import { createTrackPanel } from './track-panel.js'

function drawSpectrum(canvas, frame) {
  const w = canvas.clientWidth,
    h = canvas.clientHeight
  if (w < 20 || h < 20) return
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  if (
    canvas.width !== Math.round(w * dpr) ||
    canvas.height !== Math.round(h * dpr)
  ) {
    canvas.width = Math.round(w * dpr)
    canvas.height = Math.round(h * dpr)
  }
  const ctx = canvas.getContext('2d')
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, w, h)
  const left = 34,
    right = w - 18,
    top = 12,
    bottom = h - 24
  const low = frame?.lowHz ?? 45,
    high = frame?.highHz ?? 8000
  const x = (hz) =>
    left + (Math.log(hz / low) / Math.log(high / low)) * (right - left)
  const y = (db) => top + (Math.min(96, Math.max(0, -db)) / 96) * (bottom - top)
  const colors = plotColors(canvas)
  ctx.font = '10px Consolas, monospace'
  ctx.fillStyle = colors.muted
  ctx.strokeStyle = colors.grid
  ctx.lineWidth = 1
  ctx.beginPath()
  for (const db of [0, -24, -48, -72, -96]) {
    ctx.moveTo(left, y(db))
    ctx.lineTo(right, y(db))
    ctx.fillText(String(db), 4, y(db) + 3)
  }
  for (const hz of [63, 125, 250, 500, 1000, 2000, 4000, 8000]) {
    if (hz > high || (w < 420 && [63, 250, 1000, 4000].includes(hz))) continue
    ctx.moveTo(x(hz), top)
    ctx.lineTo(x(hz), bottom)
    const label = hz >= 1000 ? hz / 1000 + 'k' : String(hz)
    ctx.fillText(label, x(hz) - 7, bottom + 16)
  }
  ctx.stroke()
  if (!frame) return
  const bands = frame.bands
  const trace = new Path2D()
  bands.forEach((db, i) => {
    const px = left + ((i + 0.5) / bands.length) * (right - left)
    if (i === 0) trace.moveTo(px, y(db))
    else trace.lineTo(px, y(db))
  })
  ctx.strokeStyle = colors.reference
  ctx.lineWidth = 1.5
  ctx.stroke(trace)
  trace.lineTo(right, bottom)
  trace.lineTo(left, bottom)
  trace.closePath()
  ctx.fillStyle = colors.reference
  ctx.globalAlpha = .14
  ctx.fill(trace)
  ctx.globalAlpha = 1
  ctx.fillStyle = colors.reference
  for (const peak of frame.peaks) {
    ctx.beginPath()
    ctx.arc(x(peak.hz), y(peak.dbfs), 2.5, 0, 2 * Math.PI)
    ctx.fill()
  }
}

export function createSpectrumPanel(panel) {
  const canvas = panel.querySelector('canvas')
  const status = panel.querySelector('#candidate-status')
  const peakList = panel.querySelector('#spectrum-peaks')
  const candidateList = panel.querySelector('#spectrum-candidates')
  const peaks = Array.from({ length: 5 }, () =>
    peakList.appendChild(document.createElement('li')),
  )
  const rows = Array.from({ length: 3 }, () => {
    const row = candidateList.appendChild(document.createElement('li'))
    row.innerHTML =
      '<b></b><span></span><small></small><i aria-hidden="true"></i>'
    return row
  })
  let frame = null,
    dirty = true
  const tracks = createTrackPanel(panel, () => {
    dirty = true
  })
  document.addEventListener('appearance-change', () => { dirty = true })
  new ResizeObserver(() => {
    dirty = true
  }).observe(canvas)
  return {
    get pinnedId() { return tracks.pinnedId },
    update(next) {
      frame = next
      tracks.update(next)
      dirty = true
    },
    paint() {
      if (!dirty || panel.hidden) return
      dirty = false
      drawSpectrum(canvas, frame)
      tracks.paint(frame)
      peaks.forEach((node, i) => {
        const p = frame?.peaks[i]
        node.hidden = !p
        if (p)
          node.textContent =
            p.note +
            ' · ' +
            p.hz.toFixed(1) +
            ' Hz · ' +
            p.dbfs.toFixed(1) +
            ' dBFS'
      })
      rows.forEach((row, i) => {
        const c = frame?.candidates[i]
        row.hidden = !c
        if (!c) return
        const score = Math.round(100 * c.score)
        row.children[0].textContent = c.inferred ? c.note + ' · 推断' : c.note
        row.children[1].textContent = c.hz.toFixed(1) + ' Hz'
        row.children[2].textContent = score + ' / 100'
        row.style.setProperty('--support', score + '%')
      })
      status.textContent = !frame
        ? '等待输入'
        : frame.uncertain
          ? '不确定 · 频谱解释不唯一'
          : frame.candidates.length
            ? '候选支持评分'
            : '无显著音高'
      status.classList.toggle('uncertain', Boolean(frame?.uncertain))
    },
  }
}
