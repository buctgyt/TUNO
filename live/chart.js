import { plotColors } from './plot-colors.js'
import { nearestNote, midiHz } from '../src/audio/music/note-conversion.js'
import { trackColor } from './track-panel.js'

export const SPAN = 8
export function drawChart(
  canvas,
  history,
  now,
  accompaniment = [],
  pinnedId = null,
  micShift = 0,
) {
  const w = canvas.clientWidth,
    h = canvas.clientHeight
  if (!w || !h) return
  const dpr = Math.min(globalThis.devicePixelRatio || 1, 2)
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
  const left = 42,
    right = w - 12,
    top = 15,
    bottom = h - 29
  const pitched = history.filter((f) => f.midi != null)
  const notes = pitched.map((f) => f.midi)
  for (const frame of accompaniment) {
    for (const point of frame.points)
      if (pinnedId === null || point.id === pinnedId) notes.push(point.midi)
  }
  const low = Math.floor(Math.min(48, ...notes) / 6) * 6
  const high = Math.ceil(Math.max(72, ...notes) / 6) * 6
  const y = (m) => bottom - ((m - low) / (high - low)) * (bottom - top)
  const x = (t) => right - ((now - t) / SPAN) * (right - left)
  const colors = plotColors(canvas)
  ctx.font = '11px Consolas, monospace'
  ctx.textAlign = 'left'
  ctx.fillStyle = colors.muted
  ctx.lineWidth = 1
  for (let m = low; m <= high; m += 3) {
    const py = y(m)
    ctx.strokeStyle = m % 12 === 0 ? colors.line : colors.grid
    ctx.beginPath()
    ctx.moveTo(left, py)
    ctx.lineTo(right, py)
    ctx.stroke()
    if (m % 6 === 0) ctx.fillText(nearestNote(midiHz(m)).name, 5, py + 4)
  }
  for (let i = 0; i <= 8; i++) {
    const px = x(now - i)
    ctx.strokeStyle = colors.grid
    ctx.beginPath()
    ctx.moveTo(px, top)
    ctx.lineTo(px, bottom)
    ctx.stroke()
    if (i % 2 === 0) {
      ctx.textAlign = 'center'
      ctx.fillText(i ? '−' + i + 's' : '0s', px, bottom + 19)
    }
  }
  ctx.textAlign = 'left'
  ctx.save()
  ctx.beginPath()
  ctx.rect(left, top - 3, right - left, bottom - top + 6)
  ctx.clip()
  ctx.strokeStyle = colors.voice
  ctx.lineWidth = 2.2
  ctx.lineJoin = 'round'
  ctx.beginPath()
  let previous = false
  for (const frame of history) {
    if (frame.midi == null) {
      previous = false
      continue
    }
    const px = x(frame.t + micShift),
      py = y(frame.midi)
    if (!previous || frame.octaveStep) ctx.moveTo(px, py)
    else ctx.lineTo(px, py)
    previous = true
  }
  ctx.stroke()
  const last = history.at(-1)
  if (last?.midi != null) {
    ctx.beginPath()
    ctx.fillStyle = colors.voice
    ctx.arc(x(last.t + micShift), y(last.midi), 3, 0, Math.PI * 2)
    ctx.fill()
  }
  if (accompaniment.length) {
    ctx.setLineDash([5, 3])
    ctx.lineWidth = 2
    let lastPoints = new Map()
    for (const frame of accompaniment) {
      const current = new Map()
      for (const point of frame.points) {
        if (pinnedId !== null && pinnedId !== point.id) continue
        const px = x(frame.t),
          py = y(point.midi),
          last = lastPoints.get(point.id)
        ctx.strokeStyle = ctx.fillStyle = trackColor(point.id, colors)
        if (last) {
          ctx.beginPath()
          ctx.moveTo(last.x, last.y)
          ctx.lineTo(px, py)
          ctx.stroke()
        } else ctx.fillRect(px - 1, py - 1, 2, 2)
        current.set(point.id, { x: px, y: py })
      }
      lastPoints = current
    }
    ctx.setLineDash([])
  }
  ctx.restore()
}
