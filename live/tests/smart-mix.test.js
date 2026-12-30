import test from 'node:test'
import assert from 'node:assert/strict'
import {assistant} from '../../desktop/auto-mix.cjs'
import {soundcheck} from '../audio/soundcheck.js'
import {previewBefore} from '../mix-history.js'
import {balancedGains} from '../mix-controls.js'
import {hybridSettings} from '../audio/hybrid-settings.mjs'
import {createMixEngine, Q} from '../audio/mix-engine.mjs'

function tone(hz, amplitude) {
  return Float32Array.from({length:9600},(_,i)=>amplitude*Math.sin(2*Math.PI*hz*(i>>1)/48000))
}
function pair(gap, count=25) {
  const back=tone(330, .5*10**(Math.min(0,gap)/20))
  const mic=tone(440, .5*10**(-Math.max(0,gap)/20))
  const meter=assistant()
  for(let i=0;i<count;i++)meter.push(back,mic)
  return {back,mic,...meter.finish()}
}

test('v3 preserves the requested gain ratio at both boost caps',()=>{
  for(const gap of [-27,-12,0,12,27,34]) {
    const {edit,delta,version}=pair(gap)
    assert.equal(version,3)
    assert.equal(delta,gap)
    assert.ok(edit.microphone<=1.901 && edit.system<=1.18)
    assert.ok(Math.abs(20*Math.log10(edit.microphone/edit.system)-gap)<.01)
    assert.deepEqual(balancedGains(edit,0),{system:Math.max(edit.system,edit.microphone),microphone:Math.max(edit.system,edit.microphone)})
  }
  assert.equal(pair(37).delta,36)
  assert.equal(pair(27,9).delta,10)
  assert.throws(()=>pair(27,4),/半秒/)
  const meter=assistant(), silent=tone(0,0), active=tone(330,.2)
  for(let i=0;i<15;i++){meter.push(active,silent);meter.push(silent,active)}
  assert.throws(()=>meter.finish(),/半秒/)
})

test('27 dB imbalance: compare tone magnitudes after actual dynamics and linked limiter',t=>{
  const {mic,back,edit}=pair(27)
  const engine=createMixEngine(hybridSettings('natural2',0,edit))
  const out=new Float32Array(2*Q), b=out.slice(), v=out.slice()
  const bins=[330,440].map(hz=>({hz,x:0,y:0}))
  for(let i=0;i<96000;i+=Q){
    for(let j=0;j<2*Q;j++){
      b[j]=back[(2*i+j)%9600]; v[j]=mic[(2*i+j)%9600]
    }
    engine.block(b,v,out)
    if(i>=48000)for(let j=0;j<Q;j++)for(const bin of bins){
      const phase=2*Math.PI*bin.hz*(i+j)/48000
      bin.x+=out[2*j]*Math.sin(phase)
      bin.y+=out[2*j]*Math.cos(phase)
      assert.ok(Math.abs(out[2*j])<.892)
    }
  }
  const [music,voice]=bins.map(bin=>Math.hypot(bin.x,bin.y))
  const diff=20*Math.log10(music/voice)
  t.diagnostic('rendered backing minus voice = '+diff.toFixed(2)+' dB')
  assert.ok(Math.abs(diff)<2)
})

function simulate(micDb, musicDb, voiced=true, peak=.1){
  const check=soundcheck(musicDb!==null)
  for(let i=0;i<100;i++){
    for(const [key,level,rate] of [['microphone',micDb,44100],['system',musicDb,48000]]){
      if(level===null)continue
      check.packet(key,{start:i*rate/100,end:(i+1)*rate/100,peak,rms:10**(level/20),results:[{vocal:{voiced}}]},rate,{originMs:0})
    }
  }
  return check.result()
}

test('preflight uses simultaneous, voiced microphone levels and gives actionable warnings',()=>{
  assert.equal(simulate(-42,-15).gap,27)
  assert.match(simulate(-42,-15).message,/调低播放器/)
  assert.match(simulate(-18,-19).message,/接近/)
  assert.match(simulate(-18,-36).message,/提高伴奏/)
  assert.match(simulate(-18,-80).message,/播放音乐/)
  assert.match(simulate(-18,null,false).message,/未检测/)
  assert.match(simulate(-18,null,true,.99).message,/降低输入/)
  assert.doesNotMatch(simulate(-18,null).message,/伴奏/)
})

test('A/B dry level estimate only trims the preview, preserves alignment and never changes B',()=>{
  const a={master:1,system:.82,microphone:.82,offsetMs:0}
  const b={...pair(27).edit,master:1,offsetMs:45}
  const original=structuredClone({a,b})
  const preview=previewBefore({before:a,gap:27},b)
  const level=s=>Math.hypot(s.microphone, s.system*10**(27/20))*s.master
  assert.ok(Math.abs(level(preview)-level(b))<1e-6)
  assert.ok(preview.master<a.master)
  assert.equal(preview.offsetMs,45)
  assert.equal(previewBefore({before:b,gap:27},a).master,b.master)
  assert.deepEqual({a,b},original)
})
