import {createPreviewEngine, RATE, Q, LOOKAHEAD} from './audio/mix-engine.mjs'
import {isSpacePreset} from './audio/spatial-return.mjs'

// The same aligned PCM and quantum grid as the WAV writer. Seek/loop pre-roll
// restores compression, reverb and lookahead before the first audible sample.
const CHUNK=2048, PREFILL=24576
export function sessionMix(api,id,initial,onPosition,onEnd,onError) {
  let settings=initial, solo=false, active=null
  function route(r,immediate=false) {
    for(const [bus,target] of [[r.mix,solo?0:1],[r.dry,solo?1:0]]) {
      const p=bus.gain, now=r.ctx.currentTime
      if(immediate) p.value=target
      else {p.cancelAndHoldAtTime(now);p.linearRampToValueAtTime(target,now+.008)}
    }
  }
  function stop() {
    const r=active
    active=null
    if(r){clearInterval(r.timer);void r.ctx.close().catch(()=>{})}
  }
  function position(r) {
    const now=r.ctx.currentTime
    while(r.queue.length>1 && r.queue[1].at<=now) r.queue.shift()
    const piece=r.queue[0]
    if(piece) onPosition((piece.start+Math.min(piece.count,Math.max(0,(now-piece.at)*RATE)))/RATE,r.total/RATE)
  }
  async function play(seconds,loop) {
    stop()
    const ctx=new AudioContext({sampleRate:RATE,latencyHint:'interactive'})
    const r={ctx,mix:ctx.createGain(),dry:ctx.createGain(),queue:[],at:0,total:Infinity}
    active=r
    r.mix.connect(ctx.destination);r.dry.connect(ctx.destination);route(r,true)
    const lo=loop && Math.round(loop[0]*RATE), hi=loop && Math.round(loop[1]*RATE)
    const hybrid=settings.spatial||settings.preset?.endsWith('2')
    const ahead=isSpacePreset(settings.preset)?.085:hybrid?.065:.115,chunk=hybrid?1024:CHUNK
    let pos=Math.round(seconds*RATE), pass, nextPass, busy=false
    if(loop && (pos<lo || pos>=hi)) pos=lo
    async function read(start,n) {
      const pcm=await api.previewBlock(id,settings,start,n,'session')
      r.total=pcm.frames
      return pcm
    }
    async function prime(first) {
      const initialSettings=settings, engine=createPreviewEngine(initialSettings), out=new Float32Array(Q*2)
      const end=Math.floor(first/Q)*Q+LOOKAHEAD
      let feed=Math.max(0,end-LOOKAHEAD-Math.ceil((settings.spatial?3:2)*RATE/Q)*Q)
      while(feed<end && active===r) {
        const n=Math.min(PREFILL,end-feed), pcm=await read(feed,n)
        for(let i=0;i<n;i+=Q) engine.block(pcm.system.subarray(2*i,2*(i+Q)),pcm.microphone.subarray(2*i,2*(i+Q)),out)
        feed+=n
      }
      return {engine,feed,out,settings:initialSettings}
    }
    // The backing and vocal PCM are independent of the playback quantum.
    // Batch disk/IPC reads, but apply live DSP controls on the next unscheduled quantum.
    async function nextPcm(pass,first,count){
      let cache=pass.cache
      if(!cache || cache.settings!==settings || first<cache.first || first+count>cache.end){
        const snapshot=settings, size=8*chunk+LOOKAHEAD
        const pcm=await read(first,size)
        cache=pass.cache={first,end:first+size,pcm,settings:snapshot}
      }
      const a=2*(first-cache.first),b=a+2*count
      return {system:cache.pcm.system.subarray(a,b),microphone:cache.pcm.microphone.subarray(a,b)}
    }
    function schedule(buffer,bus,at) {
      const source=ctx.createBufferSource()
      source.buffer=buffer;source.connect(bus);source.start(at)
      source.onended=()=>source.disconnect()
    }
    async function fill() {
      if(busy || active!==r)return
      busy=true
      try {
        while(active===r && r.at<ctx.currentTime+(loop && pos>hi-RATE*.75?Math.max(.12,ahead):ahead)) {
          const limit=Math.min(r.total,loop?hi:Infinity)
          if(pos>=limit) {
            if(!loop || lo>=limit) {
              if(ctx.currentTime>=r.at){stop();onEnd()}
              return
            }
            pos=lo;pass=await (nextPass??prime(lo));nextPass=null
          }
          pass??=await prime(pos)
          if(active!==r)return
          // Leave enough wall time to prime a separate DSP state before wrapping.
          if(loop && !nextPass && pos>hi-RATE/2 && hi-lo>RATE/2)
            nextPass=prime(lo).then(value=>value,e=>({error:e}))
          if(pass.error) throw pass.error
          const first=pass.feed-LOOKAHEAD
          const n=chunk, pcm=await nextPcm(pass,first,n+LOOKAHEAD)
          if(active!==r)return
          const end=Math.min(r.total,loop?hi:Infinity,first+n)
          const count=end-pos
          if(count<=0)continue
          if(pass.settings!==settings){pass.engine.update(settings);pass.settings=settings}
          const mix=ctx.createBuffer(2,count,RATE),dry=ctx.createBuffer(2,count,RATE)
          const left=mix.getChannelData(0),right=mix.getChannelData(1)
          for(let i=0;i<n;i+=Q) {
            const j=2*(i+LOOKAHEAD)
            pass.engine.block(pcm.system.subarray(j,j+2*Q),pcm.microphone.subarray(j,j+2*Q),pass.out)
            for(let k=Math.max(0,pos-first-i);k<Math.min(Q,end-first-i);k++) {
              left[first+i+k-pos]=pass.out[k*2];right[first+i+k-pos]=pass.out[k*2+1]
            }
          }
          const mic=dry.getChannelData(0)
          for(let k=0;k<count;k++) mic[k]=pcm.microphone[2*(pos-first+k)]
          dry.copyToChannel(mic,1)
          const now=ctx.currentTime,at=r.at?Math.max(r.at,now):now+.004
          schedule(mix,r.mix,at);schedule(dry,r.dry,at)
          r.queue.push({at,start:pos,count});r.at=at+count/RATE
          pos=end;pass.feed+=n
        }
      } catch(e) {if(active===r){stop();onError(e.message)}}
      finally {busy=false;if(active===r)position(r)}
    }
    try {
      await ctx.resume()
      if(active===r){r.timer=setInterval(fill,16);await fill()}
    } catch(e){if(active===r){stop();onError(e.message)}}
  }
  return {play,stop,listen(value){solo=value;if(active)route(active)},
    update(value){settings=value}}
}
