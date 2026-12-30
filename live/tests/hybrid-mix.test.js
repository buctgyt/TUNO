import test from 'node:test'
import assert from 'node:assert/strict'
import meter from '../../desktop/auto-mix.cjs'
import {hybridSettings} from '../audio/hybrid-settings.mjs'
import {createMixEngine,Q} from '../audio/mix-engine.mjs'
function sources(v,b,sibilant=false,leak=false){
  const assistant=meter.assistant()
  let seed=1234
  for(let j=0;j<40;j++){
    const mic=new Float32Array(9600),back=mic.slice()
    for(let i=0;i<4800;i++){
      seed=(Math.imul(1664525,seed)+1013904223)>>>0
      const noise=seed/2147483648-1
      const backing=b*(leak?noise:Math.sin(i*Math.PI/100))
      back[2*i]=back[2*i+1]=backing
      mic[2*i]=mic[2*i+1]=leak?backing*.55:v*(j%10<4?.25:1)*(sibilant?Math.sin(i*Math.PI*.36):Math.sin(i*Math.PI/60))
    }
    assistant.push(back,mic)
  }
  return assistant.finish()
}
test('assistant balances coincident phrases, handles contrasting dynamics, dry and sibilant sources',()=>{
  const weak=sources(.035,.25), loud=sources(.35,.06),equal=sources(.13,.13)
  const ratio=x=>x.edit.microphone/x.edit.system
  assert.ok(ratio(weak)>ratio(equal)&&ratio(equal)>ratio(loud))
  assert.ok(equal.vocal.dynamicDb>8 && equal.edit.room>0)
  assert.ok(sources(.13,.13,true).edit.deess>equal.edit.deess)
  const bleed=sources(.13,.13,false,true)
  assert.equal(bleed.bleed.suspected,true);assert.equal(bleed.edit.duck,0)
  assert.throws(()=>sources(0,.1))
})
test('original passes stereo unchanged below ceiling; room, saturation and delay sends never receive backing',()=>{
  const b=new Float32Array(2*Q),v=new Float32Array(2*Q),out=v.slice()
  for(let i=0;i<Q;i++){b[2*i]=.25;b[2*i+1]=-.12}
  for(const style of ['original2','natural2','pop2']){
    const settings=hybridSettings(style,0,{system:1,drive:.3,echo:.1,room:.1})
    const engine=createMixEngine(settings)
    for(let i=0;i<140;i++)engine.block(b,v,out)
    assert.deepEqual(out,b)
  }
})
