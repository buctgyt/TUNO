import { plotColors } from './plot-colors.js'
const SPAN = 8
const trackToken = id => 'track' + ((id - 1) % 6 + 1)
export const trackColor = (id, colors) => colors ? colors[trackToken(id)] : 'var(--' + trackToken(id) + ')'

export function createTrackHistory() {
  const frames = []
  return {
    frames,
    clear() {
      frames.length = 0
    },
    push(frame) {
      const t = frame.time
      // Retain only measured points. No PCM, FFT bands, extrapolated observations or DOM nodes.
      frames.push({
        t,
        points: frame.candidates.map((c) => ({ id: c.trackId, hz: c.hz })),
      })
      while (frames.length > (frame.dense ? 512 : 128) || frames[0].t < t - SPAN) frames.shift()
    },
  }
}

function draw(canvas, frames, pinned) {
  const width = canvas.clientWidth,
    height = canvas.clientHeight
  if (!width || !height) return
  const scale = Math.min(devicePixelRatio || 1, 2)
  const w = Math.round(width * scale),
    h = Math.round(height * scale)
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w
    canvas.height = h
  }
  const ctx = canvas.getContext('2d')
  ctx.setTransform(scale, 0, 0, scale, 0, 0)
  ctx.clearRect(0, 0, width, height)
  const left = 32,
    right = width - 16,
    top = 10,
    bottom = height - 19
  const now = frames.at(-1)?.t ?? 0
  const x = (t) => right + ((t - now) * (right - left)) / SPAN
  const y = (hz) =>
    bottom - (Math.log(hz / 60) / Math.log(1500 / 60)) * (bottom - top)
  const colors = plotColors(canvas)
  ctx.font = '10px Consolas, monospace'
  ctx.fillStyle = colors.muted
  ctx.strokeStyle = colors.grid
  ctx.lineWidth = 1
  ctx.beginPath()
  for (const hz of [100, 250, 500, 1000]) {
    ctx.moveTo(left, y(hz))
    ctx.lineTo(right, y(hz))
    ctx.fillText(String(hz), 2, y(hz) + 3)
  }
  for (const ago of [8, 6, 4, 2, 0]) {
    const px = x(now - ago)
    ctx.moveTo(px, top)
    ctx.lineTo(px, bottom)
    ctx.fillText(ago ? '−' + ago + 's' : '0s', px - 5, height - 2)
  }
  ctx.stroke()
  let previous = new Map()
  for (const f of frames) {
    const current = new Map()
    for (const p of f.points) {
      const px = x(f.t),
        py = y(p.hz),
        last = previous.get(p.id)
      ctx.strokeStyle = ctx.fillStyle = trackColor(p.id, colors)
      ctx.globalAlpha = pinned !== null && p.id !== pinned ? 0.35 : 1
      ctx.lineWidth = p.id === pinned ? 2.8 : 1.6
      if (last) {
        ctx.beginPath()
        ctx.moveTo(last.x, last.y)
        ctx.lineTo(px, py)
        ctx.stroke()
      } else ctx.fillRect(px - 1, py - 1, 2, 2)
      current.set(p.id, { x: px, y: py })
    }
    previous = current
  }
  ctx.globalAlpha = 1
}

export function createTrackPanel(panel, invalidate) {
  const canvas = panel.querySelector('#track-graph')
  const choices = panel.querySelector('#track-choices')
  const message = panel.querySelector('#track-selection')
  const unpin = panel.querySelector('#unpin-track')
  const history = createTrackHistory()
  let pinned = null
  function select(id) {
    pinned = id
    invalidate()
  }
  unpin.addEventListener('click', () => select(null))
  choices.addEventListener('click', (e) => {
    const button = e.target.closest('button')
    if (button) select(Number(button.dataset.id))
  })
  new ResizeObserver(invalidate).observe(canvas)
  return {
    get pinnedId() { return pinned },
    update(frame) {
      if (frame) history.push(frame)
      else {
        history.clear()
        pinned = null
      }
    },
    paint(frame) {
      const candidates = frame?.candidates ?? []
      for (const old of [...choices.children]) {
        if (!candidates.some((c) => c.trackId === Number(old.dataset.id)))
          old.remove()
      }
      for (const c of candidates) {
        let button = choices.querySelector('[data-id="' + c.trackId + '"]')
        if (!button) {
          button = choices.appendChild(document.createElement('button'))
          button.type = 'button'
          button.dataset.id = c.trackId
          button.style.setProperty('--track-color', trackColor(c.trackId))
        }
        button.textContent = '#' + c.trackId + ' · ' + c.note
        button.setAttribute('aria-pressed', String(c.trackId === pinned))
      }
      const current = candidates.find((c) => c.trackId === pinned)
      message.textContent =
        pinned === null
          ? '选择轨迹可固定查看'
          : '已固定 #' +
            pinned +
            ' · ' +
            (current
              ? current.note + ' · ' + current.hz.toFixed(1) + ' Hz'
              : '当前无观测')
      unpin.hidden = pinned === null
      draw(canvas, history.frames, pinned)
    },
  }
}
