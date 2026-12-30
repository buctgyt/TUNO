import {plotColors} from './plot-colors.js'

export function replayWave(root, seekTo) {
  const canvas = root.querySelector('canvas')
  let worker, bins, start, span, trackStart, trackLength, position
  function draw(t = position) {
    position = t
    if (!bins || !canvas.clientWidth) return
    const ctx = canvas.getContext('2d'), w = canvas.width, h = canvas.height
    const colors = plotColors(canvas)
    ctx.clearRect(0,0,w,h)
    ctx.fillStyle = colors.grid
    ctx.fillRect(0,h/2,w,1)
    ctx.fillStyle = colors.voice
    const x = sec => (sec - start) / span * w
    const width = trackLength / span * w / bins.length
    bins.forEach(([lo,hi],i) => ctx.fillRect(x(trackStart)+i*width,h/2-hi*h/65536,
      Math.max(1,width),Math.max(1,(hi-lo)*h/65536)))
    ctx.fillStyle = colors.ink
    ctx.fillRect(x(t),0,2,h)
  }
  canvas.onclick = e => seekTo(start + span * e.offsetX / canvas.clientWidth)
  new ResizeObserver(() => draw()).observe(canvas)
  function clear() {
    worker?.terminate(); worker = null; bins = null
    root.hidden = true
  }
  return {clear,draw,open(m,prefix,left,right) {
    clear()
    start = position = left; span = right-left
    if (!(span>0)) return
    const track = m.tracks.microphone
    const mixed = !!m.mix
    trackStart = mixed ? m.mix.startSec : (track?.startSec || 0) + (m.offsetMs || 0)/1000
    trackLength = mixed ? m.mix.frames/m.mix.rate : (track?.samples || 0)/track?.rate
    if (!(trackLength>0)) return
    root.querySelector('figcaption').textContent = mixed ? '完整录音波形' : '麦克风录音波形'
    function show(data) { bins = data; root.hidden = !bins?.length; draw() }
    if (m.mix?.waveform?.length) return show(m.mix.waveform)
    worker = new Worker(new URL('./waveform.worker.js',import.meta.url),{type:'module'})
    worker.onmessage = e => { worker.terminate(); worker=null; show(e.data) }
    worker.onerror = clear
    worker.postMessage(prefix+'session/'+m.id+'/'+(mixed?'recording':'microphone'))
  }}
}
