import test from 'node:test'
import assert from 'node:assert/strict'
import {createMixEngine,createPreviewEngine,playbackSettings,Q} from '../audio/mix-engine.mjs'
import {spatialSettings,spatialTail} from '../audio/spatial-return.mjs'

const base=playbackSettings('natural2',{},0)
const buf=()=>new Float32Array(Q*2)
test('正式预设热切换保留正在衰减的尾音，静音输入不产生开关冲击',()=>{
  const natural=playbackSettings('space-natural'),enhanced=playbackSettings('space-enhanced')
  const live=createPreviewEngine(natural),unchanged=createMixEngine(natural)
  const m=buf(),b=buf(),a=buf(),ref=buf()
  for(let n=0;n<160;n++){
    for(let k=0;k<Q;k++)m[2*k]=m[2*k+1]=.23*Math.sin(.035*(n*Q+k))
    live.block(b,m,a);unchanged.block(b,m,ref)
  }
  m.fill(0)
  for(let i=0;i<8;i++){live.block(b,m,a);unchanged.block(b,m,ref)}
  live.update(enhanced)
  let tailEnergy=0
  for(let n=0;n<20;n++){
    live.block(b,m,a);unchanged.block(b,m,ref)
    if(n<2)assert.deepEqual(a,ref)
    if(n===2)assert.ok(Math.abs(a[0]-ref[0])<.001)
    if(n>3)for(const x of a){assert.ok(Number.isFinite(x)&&Math.abs(x)<.4);tailEnergy+=x*x}
  }
  assert.ok(tailEnergy>.001)
  const quiet=createPreviewEngine(natural)
  for(const preset of ['space-enhanced','space-dry','space-natural','pop2','space-enhanced']){
    quiet.update(playbackSettings(preset))
    for(let i=0;i<15;i++){quiet.block(b,m,a);assert.ok(a.every(x=>x===0))}
  }
})
test('关闭空间还原干混音；各类空间只接收人声，伴奏左右声道不变',()=>{
  const mic=buf(),back=buf(),a=buf(),b=buf()
  const tap={wet:buf(),dry:buf()}
  for(let i=0;i<Q;i++){back[2*i]=.13;back[2*i+1]=-.06}
  for(const mode of ['off','room','plate','blend']){
    const reference=createMixEngine({...base,room:0})
    const engine=createMixEngine({...base,spatial:spatialSettings({mode})})
    for(let i=0;i<150;i++){
      mic.fill(mode==='off'&&i%8===0?.31:0)
      reference.block(back,mic,a);engine.block(back,mic,b,tap)
      assert.deepEqual(a,b)
      assert.ok(tap.wet.every(x=>x===0))
    }
  }
})
test('空间切换保留中央干声、返回为立体声，关闭后返回归零',()=>{
  const engine=createMixEngine(base),b=buf(),m=buf(),o=buf(),tap={wet:buf(),dry:buf()}
  let energy=0,stereo=0
  for(let i=0;i<220;i++){
    if(i===10 || i===120 || i===190)engine.update({...base,spatial:spatialSettings({mode:i===10?'plate':i===120?'blend':'off'})})
    for(let k=0;k<Q;k++)m[2*k]=m[2*k+1]=.2*Math.sin(.035*(i*Q+k))
    engine.block(b,m,o,tap)
    for(let k=0;k<Q;k++){
      assert.equal(tap.dry[k*2],tap.dry[k*2+1])
      if(i>40 && i<120){energy+=tap.wet[k*2]**2;stereo+=(tap.wet[2*k]-tap.wet[2*k+1])**2}
    }
    if(i>=202)assert.ok(tap.wet.every(x=>x===0))
  }
  assert.ok(energy>0 && stereo>0)
})
test('历史配方可恢复；高级字段合法范围和尾音保留时长',()=>{
  const custom=spatialSettings({mode:'plate',decay:1.6,width:0})
  assert.ok(spatialTail(custom)>48000*1.6)
  assert.equal(spatialTail(spatialSettings({mode:'off'})),0)
  assert.throws(()=>spatialSettings({mode:'room',decay:Infinity}))
  assert.throws(()=>spatialSettings({mode:'bogus'}))
  const recorded=playbackSettings('lead',{},0,{spatial:custom})
  assert.deepEqual(recorded.spatial,custom)
  assert.equal(playbackSettings('lead',recorded,0,{recorded:true}).spatial,undefined)
  assert.equal(base.spatial,undefined)
})
