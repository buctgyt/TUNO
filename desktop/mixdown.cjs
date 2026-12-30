const fs = require('node:fs/promises')
const path = require('node:path')
const { parentPort, workerData, Worker } = require('node:worker_threads')
const { randomUUID } = require('node:crypto')
const {options,peakMeter,clockPpm} = require('./mix-processing.cjs')

const {createMixEngine,RATE,Q,LOOKAHEAD,ROOM_TAIL,KTV_TAIL,playbackSettings}=require('../live/audio/mix-engine.mjs')
const {loudness,bleedMeter}=require('./mix-meter.cjs')
const {spatialTail,isSpacePreset}=require('../live/audio/spatial-return.mjs')
const CHUNK=8192
const RADIUS = 16, PHASES = 256

function wavHeader(rate, frames, channels = 1,bits=16) {
  const align = channels * (bits/8), bytes = frames * align
  if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > 0xffffffff - 36)
    throw Error('录音超过标准 WAV 容量上限')
  const h = Buffer.alloc(44)
  h.write('RIFF'); h.writeUInt32LE(bytes + 36,4); h.write('WAVEfmt ',8)
  h.writeUInt32LE(16,16); h.writeUInt16LE(1,20); h.writeUInt16LE(channels,22)
  h.writeUInt32LE(rate,24); h.writeUInt32LE(rate*align,28); h.writeUInt16LE(align,32)
  h.writeUInt16LE(bits,34); h.write('data',36); h.writeUInt32LE(bytes,40)
  return h
}

async function readExact(file, bytes, pos) {
  let n = 0
  while (n < bytes.length) {
    const {bytesRead} = await file.read(bytes,n,bytes.length-n,pos+n)
    if (!bytesRead) throw Error('音频文件不完整，请保留草稿重试')
    n += bytesRead
  }
}

async function verify(file, rate, frames, channels,bits=16) {
  const h = Buffer.alloc(44)
  await readExact(file,h,0)
  if (!h.equals(wavHeader(rate,frames,channels,bits)) || (await file.stat()).size !== 44+frames*channels*(bits/8))
    throw Error('WAV 文件长度或格式与录音清单不符')
}

async function measureInput(file, frames, channels) {
  const block=Buffer.allocUnsafe(CHUNK*channels*2)
  let peak=0, squareSum=0, clippedSamples=0
  for(let start=0;start<frames;start+=CHUNK) {
    const bytes=block.subarray(0,Math.min(CHUNK,frames-start)*channels*2)
    await readExact(file,bytes,44+start*channels*2)
    for(let i=0;i<bytes.length;i+=2) {
      const pcm=bytes.readInt16LE(i), v=pcm/32768
      squareSum+=v*v
      peak=Math.max(peak,Math.abs(v))
      if(pcm===-32768 || pcm===32767) clippedSamples++
    }
  }
  return {peak,rms:Math.sqrt(squareSum/(frames*channels)),clippedSamples}
}

// Windowed sinc with a lower cutoff when decimating. The same kernel is used on L and R.
function kernels(rate) {
  const cutoff = Math.min(1,RATE/rate) * .96
  return Array.from({length:PHASES},(_,p)=>{
    const taps = Float64Array.from({length:2*RADIUS},(_,j)=>{
      const x = j-RADIUS+1-p/PHASES
      const sinc = x === 0 ? cutoff : Math.sin(Math.PI*cutoff*x)/(Math.PI*x)
      return sinc * (.5+.5*Math.cos(Math.PI*x/RADIUS))
    })
    const sum = taps.reduce((a,b)=>a+b)
    return taps.map(v=>v/sum)
  })
}

async function addLane(out, first, lane) {
  const {track, file, offset, channels, gain, table} = lane
  const scale = lane.scale
  const begin = Math.max(0,offset-first)
  const end = Math.min(out.length/2,offset-first+Math.ceil(track.samples/scale))
  if (end <= begin || !gain) return
  const low = Math.max(0,Math.floor((first+begin-offset)*scale)-RADIUS)
  const high = Math.min(track.samples,Math.floor((first+end-1-offset)*scale)+RADIUS+1)
  const bytes = Buffer.allocUnsafe((high-low)*channels*2)
  await readExact(file,bytes,44+low*channels*2)
  for (let i=begin;i<end;i++) {
    const position=(first+i-offset)*scale, center=Math.floor(position)
    let left=0,right=0
    if (!table) {
      const k=(center-low)*channels*2
      left=bytes.readInt16LE(k)
      right=channels===1 ? left : bytes.readInt16LE(k+2)
    } else {
      const taps=table[Math.min(PHASES-1,Math.floor((position-center)*PHASES))]
      for (let j=0;j<taps.length;j++) {
        const index=center-RADIUS+1+j
        if (index<low || index>=high) continue
        const k=(index-low)*channels*2
        left+=bytes.readInt16LE(k)*taps[j]
        if (channels===2) right+=bytes.readInt16LE(k+2)*taps[j]
      }
      if (channels===1) right=left
    }
    out[2*i]+=gain*left/32768
    out[2*i+1]+=gain*right/32768
  }
}

async function withLanes(dir,m,gains,task) {
  const handles=[], lanes=[]
  try {
    for(const key of ['system','microphone']) {
      const track=m.tracks[key]
      if(!track.samples) continue
      const file=await fs.open(path.join(dir,key+'.wav'),'r')
      handles.push(file)
      const channels=track.channels||1, ppm=clockPpm(track)
      await verify(file,track.rate,track.samples,channels)
      const effectiveRate=track.rate/(1+ppm/1e6)
      const offset=Math.round(RATE*(track.startSec+(key==='microphone'?gains.offsetMs/1000:0)))
      lanes.push({key,file,track,offset,gain:1,channels,ppm,scale:effectiveRate/RATE,table:effectiveRate===RATE?null:kernels(effectiveRate)})
    }
    if(!lanes.length) throw Error('没有可混合的录音样点')
    const first=Math.min(0,...lanes.map(l=>l.offset))
    function tail(key){
      if(!gains[key])return 0
      if(gains.spatial)return key==='microphone'?Math.max(spatialTail(gains.spatial),gains.echo?KTV_TAIL:0):0
      if(!(key==='microphone'?(gains.room||gains.echo):gains.backSend))return 0
      return ['ktv','lead'].includes(gains.preset)||gains.preset?.endsWith('2')?KTV_TAIL:ROOM_TAIL
    }
    const end=Math.max(...lanes.map(l=>l.offset+Math.ceil(l.track.samples/l.scale)+tail(l.key)))
    return await task(lanes,first,end)
  } finally {await Promise.all(handles.map(f=>f.close()))}
}

async function aligned(lanes,start,count) {
  const samples={system:new Float32Array(2*count),microphone:new Float32Array(2*count)}
  for(const lane of lanes) await addLane(samples[lane.key],start,lane)
  return samples
}

async function previewBlock(dir,m,s,position,count) {
  if(!Number.isSafeInteger(position)||position<0||!Number.isInteger(count)||count<1||count>24576)
    throw Error('试听区间无效')
  return withLanes(dir,m,options(s,m.offsetMs),async(lanes,first,end)=>({
    ...await aligned(lanes,first+position,count),frames:end-first
  }))
}

async function render(dir,m,settings,outputDir=dir) {
  const started=performance.now(), gains=options(settings,m.offsetMs)
  return withLanes(dir,m,gains,async(lanes,first,end)=>{
    const frames=end-first, tmp=path.join(outputDir,'recording.rendering')
    const bits=gains.spatial||gains.preset?.endsWith('2')?24:16, stride=bits/8, scale=2**(bits-1)
    const engine=createMixEngine(gains), meter=peakMeter(), loud=loudness(), bleed=bleedMeter()
    const inputMeters={system:loudness(),microphone:loudness()}, inputs={}
    const waveform=Array.from({length:Math.min(640,frames)},()=>[0,0])
    let peak=0,square=0,rails=0
    const file=await fs.open(tmp,'w+')
    try {
      try {
        await file.writeFile(wavHeader(RATE,frames,2,bits))
        for(const lane of lanes) inputs[lane.key]=await measureInput(lane.file,lane.track.samples,lane.channels)
        // Feed the DSP two additional quanta and omit its priming latency in the WAV.
        const out=new Float32Array(2*Q)
        for(let pos=0;pos<frames+LOOKAHEAD;pos+=CHUNK) {
          const count=Math.min(CHUNK,Math.ceil((frames+LOOKAHEAD-pos)/Q)*Q)
          const source=await aligned(lanes,first+pos,count)
          const valid=Math.min(count,Math.max(0,frames-pos))
          const back=source.system.subarray(0,2*valid), mic=source.microphone.subarray(0,2*valid)
          inputMeters.system.push(back);inputMeters.microphone.push(mic);bleed.push(back,mic)
          const bytes=Buffer.allocUnsafe(count*2*stride)
          let used=0
          for(let i=0;i<count;i+=Q) {
            engine.block(source.system.subarray(2*i,2*(i+Q)),source.microphone.subarray(2*i,2*(i+Q)),out)
            const origin=pos+i-LOOKAHEAD
            if(origin<0 || origin>=frames) continue
            const n=Math.min(Q,frames-origin)
            for(let j=0;j<2*n;j++) {
              const pcm=Math.round(out[j]*scale)
              if(pcm< -scale || pcm>=scale) throw Error('输出超出 PCM 范围，请降低总音量或开启峰值保护')
              bytes.writeIntLE(pcm,used,stride);used+=stride
              const v=pcm/scale
              out[j]=v;peak=Math.max(peak,Math.abs(v));square+=v*v
              if(pcm===scale-1 || pcm===-scale) rails++
              const bin=waveform[Math.floor((origin+(j>>1))*waveform.length/frames)]
              bin[0]=Math.min(bin[0],Math.round(v*32768));bin[1]=Math.max(bin[1],Math.round(v*32768))
            }
            meter.push(out.subarray(0,2*n));loud.push(out.subarray(0,2*n))
          }
          if(used) await file.writeFile(bytes.subarray(0,used))
        }
        await file.sync();await verify(file,RATE,frames,2,bits)
      } finally {await file.close()}
      const tp=meter.finish()
      if(gains.limiter && tp>10**(-1/20)) throw Error('真峰值超出保护目标，请降低总音量后重试')
      for(const key of Object.keys(inputs)) inputs[key].lufs=inputMeters[key].result()
      const difference=inputs.microphone?.lufs!=null && inputs.system?.lufs!=null ?
        inputs.microphone.lufs-inputs.system.lufs:null
      await fs.rename(tmp,path.join(outputDir,'recording.wav'))
      return {revision:randomUUID(),file:'recording.wav',rate:RATE,channels:2,bits,frames,
        startSec:first/RATE,endSec:end/RATE,gains,engine:isSpacePreset(gains.preset)?'spatial-2.3':gains.spatial?'spatial-2.2':bits===24?'hybrid-2':'bus-1',shortTermP50:loud.shortTerm(),...engine.stats(),peakAfter:peak,
        estimatedTruePeak:tp,rms:Math.sqrt(square/(2*frames)),lufs:loud.result(),clippedSamples:rails,
        inputs,bleed:bleed.result(),balanceDb:difference===null?null:Math.max(-4,Math.min(4,-1-difference)),
        clockPpm:Object.fromEntries(lanes.map(l=>[l.key,l.ppm])),exportMs:performance.now()-started,
        waveform,protectionGain:1,ceilingDbfs:-1,created:Date.now()}
    } finally {await fs.rm(tmp,{force:true})}
  })
}
async function analyze(dir,m) {
  return withLanes(dir,m,options({},m.offsetMs),async(lanes,first,end)=>{
    const assistant=require('./auto-mix.cjs').assistant()
    for(let pos=first;pos<end;pos+=CHUNK){
      const data=await aligned(lanes,pos,Math.min(CHUNK,end-pos))
      assistant.push(data.system,data.microphone)
    }
    return assistant.finish()
  })
}
function runMix(dir,m,gains,outputDir=dir) {
  return new Promise((resolve,reject)=>{
    const worker=new Worker(__filename,{workerData:{dir,m,gains,outputDir}})
    worker.once('message',resolve)
    worker.once('error',reject)
    worker.once('exit',()=>reject(Error('混音线程已结束')))
  })
}
if(parentPort && workerData?.analyze)analyze(workerData.dir,workerData.m).then(v=>parentPort.postMessage(v))
if (parentPort && workerData?.gains)
  render(workerData.dir,workerData.m,workerData.gains,workerData.outputDir).then(v=>parentPort.postMessage(v))

function exportSettings(style, faders, offset=0, edit) {
  return options(playbackSettings(style,faders,offset,edit),offset)
}
module.exports={analyze,wavHeader,runMix,verify,previewBlock,exportSettings}
