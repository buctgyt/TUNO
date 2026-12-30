import {createPreviewEngine,Q,LOOKAHEAD} from './mix-engine.mjs'

class ReviewMixer extends AudioWorkletProcessor {
  constructor({processorOptions}) {
    super()
    this.engine=createPreviewEngine(processorOptions.settings)
    this.latency=processorOptions.primed?0:LOOKAHEAD
    this.blocks=[]
    this.index=0
    this.out=new Float32Array(Q*2)
    this.processed=0
    this.frames=Infinity
    this.pending=null
    this.port.onmessage=({data})=>{
      if(data.prime){
        const {system,microphone}=data.prime
        for(let j=0;j<system.length;j+=2*Q)this.engine.block(system.subarray(j,j+2*Q),microphone.subarray(j,j+2*Q),this.out)
      }else if(data.audio) {
        this.blocks.push(data.audio)
        this.frames=data.remaining
        if(data.notifyQueued)this.port.postMessage({queued:true})
      } else if(data.settings) {
        this.engine.update(data.settings)
        this.pending={id:data.id,at:this.processed+(data.settings.spatial?1440:480)+LOOKAHEAD}
      } else if(data.stop) this.closed=true
    }
  }
  process(_inputs,outputs) {
    const dst=outputs[0]
    if(this.closed) return false
    const head=this.blocks[0]
    if(!head) return true // Do not advance either lane on starvation.
    this.engine.block(head.system.subarray(this.index,this.index+2*Q),head.microphone.subarray(this.index,this.index+2*Q),this.out)
    const valid=Math.min(Q,this.frames+this.latency-this.processed)
    for(let i=0;i<valid;i++){dst[0][i]=this.out[2*i];dst[1][i]=this.out[2*i+1]}
    this.index+=2*Q
    this.processed+=Q
    if(this.processed%2048===0) this.port.postMessage({position:Math.max(0,this.processed-this.latency)})
    if(this.pending && this.processed>=this.pending.at) {
      this.port.postMessage({applied:this.pending.id});this.pending=null
    }
    if(this.processed>=this.frames+this.latency) {
      this.port.postMessage({ended:true});return false
    }
    if(this.index===head.system.length) {
      this.blocks.shift();this.index=0
      this.port.postMessage({consumed:Math.max(0,this.processed-LOOKAHEAD)})
    }
    return true
  }
}
registerProcessor('tuno-review-mixer',ReviewMixer)
