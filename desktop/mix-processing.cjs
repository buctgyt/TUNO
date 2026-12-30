// Offline only. The microphone capture and pitch detector never see these samples.


function options(input, offset) {
  const defaults = {system:1, microphone:1, master:1, highpass:0, compression:0, room:0, offsetMs:offset, limiter:true,body:0,presence:0,deess:0,backSend:0}
  const value = {...defaults, ...input}
  for (const [key, min, max] of [['system',0,2],['microphone',0,2],['master',0,2],['highpass',0,120],['compression',0,1],['room',0,value.preset==='ktv'?.20:.12],['offsetMs',-500,500],['body',-3,3],['presence',-3,3],['deess',0,1],['backSend',0,.12]]) {
    if (!Number.isFinite(value[key]) || value[key]<min || value[key]>max) throw Error('混音参数超出范围 · '+key)
  }
  const {hybridPresets,hybridSettings}=require('../live/audio/hybrid-settings.mjs')
  if(Object.hasOwn(hybridPresets,value.preset))return hybridSettings(value.preset,value.offsetMs,value)
  if (typeof value.limiter !== 'boolean') throw Error('峰值保护参数无效')
  if(value.spatial)value.spatial=require('../live/audio/spatial-return.mjs').spatialSettings(value.spatial)
  return value
}

// 4x bandlimited interpolation. Keep history across chunks and flush the end.
const TAPS=24
const phases = [.25,.5,.75].map(phase=>{
  const taps=Array.from({length:TAPS},(_,j)=>{
    const x=j-(TAPS/2-1)-phase
    return Math.sin(Math.PI*x)/(Math.PI*x)*(.5+.5*Math.cos(Math.PI*x/(TAPS/2)))
  })
  const sum=taps.reduce((a,b)=>a+b)
  return taps.map(x=>x/sum)
})
function peakMeter() {
  let history=new Float32Array((TAPS-1)*2), peak=0
  return {
    push(block) {
      const data=new Float32Array(history.length+block.length)
      data.set(history); data.set(block,history.length)
      history.set(data.subarray(data.length-history.length))
      for(let i=0;i<block.length;i++) peak=Math.max(peak,Math.abs(block[i]))
      for(let i=0;i<block.length;i++) {
        for(const taps of phases) {
          let v=0
          for(let j=0;j<TAPS;j++) v+=data[i+2*j]*taps[j]
          peak=Math.max(peak,Math.abs(v))
        }
      }
    },
    finish() { this.push(new Float32Array(2*TAPS)); return peak }
  }
}

// Pool within-segment linear fits. Transport pauses and graph-clock resets
// start independent fits. Absolute arrival times and musical onsets never enter the fit.
function clockObservation(track, row) {
  const c=track.clockFit ??= {n:0,x:0,y:0,xx:0,xy:0,yy:0,last:null,span:0}
  if (row.gap) { c.n=0; c.last=null; return }
  if (!Number.isFinite(row.originMs) || !Number.isFinite(row.sample)) return
  const x=(row.sample-track.firstSample)/track.rate, y=row.originMs
  if (c.last!==null && x-c.last<2) return
  if (c.last!==null && (Math.abs(y-c.lastY)>10 || x-c.last>5)) c.n=0
  if (!c.n) { c.x=x; c.y=y }
  else c.span+=x-c.last
  c.n++
  const dx=x-c.x, dy=y-c.y
  c.x+=dx/c.n; c.y+=dy/c.n
  c.xx+=dx*(x-c.x); c.xy+=dx*(y-c.y); c.yy+=dy*(y-c.y)
  c.last=x; c.lastY=y
}
function clockPpm(track) {
  const c=track.clockFit
  if (!c || c.span<60 || !c.xx || !c.yy) return 0
  const ppm=1000*c.xy/c.xx
  const r2=c.xy*c.xy/(c.xx*c.yy)
  return r2>=.90 && Math.abs(ppm)>=10 && Math.abs(ppm)<=300 ? ppm : 0
}
module.exports={options,peakMeter,clockObservation,clockPpm}
