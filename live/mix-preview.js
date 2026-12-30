import url from './audio/mix-worklet.js?worker&url'
import {RATE,Q,LOOKAHEAD} from './audio/mix-engine.mjs'
const CHUNK=8192
export function mixPreview(api,id,initial,onPosition,onStop,onError,onApplied) {
  let settings=initial, active=null, revision=0
  function stop(){
    const run=active;active=null
    if(run){
      if(run.node){run.node.port.onmessage=null;run.node.port.postMessage({stop:true});run.node.disconnect();run.node.port.close()}
      void run.ctx.close().catch(()=>{})
    }
    onStop()
  }
  function fail(e,run){if(active===run){stop();onError(e.message)}}
  async function play(position) {
    stop()
    const start=Math.max(0,Math.floor(position*RATE/Q)*Q)
    let ctx
    try {ctx=new AudioContext({sampleRate:RATE,latencyHint:'interactive'})}
    catch(e){onError(e.message);return}
    const run={ctx,queued:0,read:start+LOOKAHEAD,busy:false}
    active=run
    async function fill(){
      if(run.busy || active!==run) return
      run.busy=true
      try {
        while(active===run && run.queued<3 && (run.total===undefined || run.read<run.total+LOOKAHEAD)){
          const data=await api.previewBlock(id,{...settings},run.read,CHUNK)
          if(active!==run) return
          run.total=data.frames
          const audio={system:data.system,microphone:data.microphone}
          run.node.port.postMessage({audio,remaining:Math.max(0,data.frames-start)},[audio.system.buffer,audio.microphone.buffer])
          run.read+=CHUNK;run.queued++
        }
      } catch(e){fail(e,run)} finally {run.busy=false}
    }
    try {
      await Promise.all([run.ctx.resume(),run.ctx.audioWorklet.addModule(url)])
      if(active!==run) return
      run.node=new AudioWorkletNode(run.ctx,'tuno-review-mixer',{numberOfInputs:0,numberOfOutputs:1,outputChannelCount:[2],processorOptions:{settings:{...settings},primed:true}})
      run.node.onprocessorerror=()=>fail(Error('试听处理已中断，请重新播放'),run)
      run.node.port.onmessage=({data})=>{
        if(active!==run) return
        if(data.applied) onApplied(data.applied)
        if(data.ended){stop();onPosition(0);return}
        if(data.position!==undefined) onPosition((start+data.position)/RATE)
        if(data.consumed!==undefined){run.queued--;void fill()}
      }
      // Restore the return and limiter on the export quantum grid before playback.
      for(let pos=Math.max(0,start-3*RATE);pos<run.read;){
        const count=Math.min(CHUNK,run.read-pos)
        const {system,microphone}=await api.previewBlock(id,{...settings},pos,count)
        if(active!==run)return
        run.node.port.postMessage({prime:{system,microphone}},[system.buffer,microphone.buffer])
        pos+=count
      }
      run.node.connect(run.ctx.destination)
      await fill()
    } catch(e){fail(e,run)}
  }
  return {play,stop,get playing(){return !!active},update(next=initial){
    settings=next
    const id=++revision
    active?.node?.port.postMessage({settings:{...settings},id})
    return id
  }}
}
