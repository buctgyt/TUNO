import {createMixEngine,Q,LOOKAHEAD,presets} from '../audio/mix-engine.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, readFile, readdir, rm, truncate, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import storage from '../../desktop/studio-store.cjs'
import {buildReport} from '../../desktop/vocal-report.mjs'
import processing from '../../desktop/mix-processing.cjs'
import mixer from '../../desktop/mixdown.cjs'
import {reviewSettings} from '../audio/mix-engine.mjs'

test('new external drafts default to Natural Space, edits round-trip in full and legacy drafts keep their recipe',async t=>{
  const {root,store,id,append}=await fixture(t)
  await append('microphone',0,0,4800,i=>Math.round(1200*Math.sin(i*.04)))
  await append('system',0,0,4800,()=>500)
  const draft=await store.finish(id,'complete')
  assert.equal(draft.mixEngineVersion,'2.3')
  assert.equal(reviewSettings({mixEngineVersion:2,offsetMs:0}).preset,'natural2')
  assert.equal(reviewSettings({offsetMs:0}).preset,'natural')
  const first=await store.mixDraft(id)
  assert.equal(first.gains.preset,'space-natural')
  assert.equal(first.gains.spatial.amount,.42)
  await store.saveDraft(id,first.revision)
  const edit=mixer.exportSettings('space-enhanced',first.gains,0,{microphone:.67,system:.71})
  edit.spatial.decay=1.21
  await store.savePlaybackMix(id,{...edit,style:edit.preset,loop:false,loopStart:0,loopEnd:.1})
  const session=(await (await storage.storeAt(root)).list()).sessions.find(s=>s.id===id)
  for(const [k,v] of Object.entries(edit))assert.deepEqual(session.playbackMix[k],v)
  assert.deepEqual(session.mix.gains,first.gains)
})

async function fixture(t, offsetMs=0, rate=48000) {
  const root=await mkdtemp(join(tmpdir(),'tuno-mix-'))
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:3}))
  const store=await storage.storeAt(root)
  const id=await store.begin({mode:'external',output:'recording.wav',offsetMs,
    devices:{microphone:{contextRate:rate},system:{contextRate:48000,captureChannels:2}}})
  async function append(lane,start,startSec,count,sample) {
    const channels=lane==='system'?2:1, pcm=Buffer.alloc(count*channels*2)
    for (let i=0;i<count;i++) for(let c=0;c<channels;c++)
      pcm.writeInt16LE(sample(i,c),(i*channels+c)*2)
    await store.append(id,lane,{start,startSec,count,pcm,rows:[]})
  }
  return {root,store,id,append}
}
test('offset, 44.1 kHz resampling, stereo polarity, missing frames and short system tail',async t=>{
  const {store,id,append}=await fixture(t,-20,44100)
  await append('microphone',0,0,8820,i=>Math.round(7200*Math.sin(i*2*Math.PI*660/44100)))
  await append('system',0,.01,480,(_,c)=>c?2400:-2400)
  await append('system',960,.03,480,(_,c)=>c?2400:-2400)
  await store.finish(id,'系统轨道已结束')
  const m=await store.mixDraft(id,{system:1,microphone:1})
  assert.equal(m.startSec,-.02)
  assert.equal(m.frames,9600)
  const b=await readFile(await store.media('draft',id,'recording'))
  for(let i=25;i<9575;i++){
    const hasSystem=(i>=1440 && i<1920)||(i>=2400 && i<2880)
    const left=b.readInt16LE(44+4*i),right=b.readInt16LE(46+4*i)
    assert.equal(right-left,hasSystem?4800:0)
    assert.ok(Math.abs((left+right)/2-7200*Math.sin(2*Math.PI*660*i/48000))<7)
  }
})
test('linked peak attenuation preserves channel ratios; failure retains retryable inputs',async t=>{
  const {root,store,id,append}=await fixture(t)
  await append('microphone',10,0,3000,()=>20000)
  await append('system',20,0,3000,(_,c)=>c?18000:12000)
  await store.finish(id,'complete')
  const stem=await store.media('draft',id,'system')
  const original=await readFile(stem)
  await truncate(stem,100)
  await assert.rejects(store.mixDraft(id,{system:2,microphone:2}))
  assert.equal((await store.list()).sessions.length,0)
  assert.equal((await readFile(await store.media('draft',id,'microphone'))).length,6044)
  await writeFile(stem,original)
  const first=await store.mixDraft(id,{system:2,microphone:2})
  assert.ok(first.peakBefore>2)
  assert.ok(first.minimumLimiterGain<.5 && first.estimatedTruePeak<=10**(-1/20))
  const b=await readFile(await store.media('draft',id,'recording'))
  assert.ok(b.readInt16LE(46)>20000 && 20*Math.log10(b.readInt16LE(46)/32768)<=-1)
  assert.ok(Math.abs(b.readInt16LE(44)/b.readInt16LE(46)-32/38)<.0001)
  const muted=await store.mixDraft(id,{system:1,microphone:0})
  await assert.rejects(store.saveDraft(id,first.revision))
  await store.saveDraft(id,muted.revision)
  const dir=join(root,'sessions',id)
  assert.deepEqual((await readdir(dir)).sort(),['analysis','recording.wav','session.json','stems'])
  assert.equal((await readdir(join(root,'sessions'))).length,1)
  const actual=await readFile(join(dir,'recording.wav'))
  assert.equal(actual.readInt16LE(44),12000)
  assert.equal(actual.readInt16LE(46),18000)
  assert.equal((await buildReport(dir)).source,'saved-mpm')
  assert.deepEqual(await readFile(join(dir,'stems','system.wav')),original)
  const copy=await store.remixCopy(id)
  const changed=await store.mixDraft(copy.id,{system:0,microphone:1,master:.5,offsetMs:25,limiter:false})
  assert.equal(changed.gains.offsetMs,25)
  assert.equal((await readFile(await store.media('draft',copy.id,'recording'))).readInt16LE(44+1200*4),10000)
  await assert.rejects(store.mixDraft(copy.id,{system:2,microphone:2,limiter:false}),/超出 PCM/)
  await store.discardDraft(copy.id)
  assert.deepEqual(await readFile(join(dir,'recording.wav')),actual)
})
test('standalone KTV export preserves stems and saved mix; only vocal feeds the room',async t=>{
  const {root,store,id,append}=await fixture(t)
  const dest=await mkdtemp(join(tmpdir(),'tuno-export-test-'))
  t.after(()=>rm(dest,{recursive:true,force:true}))
  for(const lane of ['system','microphone']) {
    await append(lane,0,0,4800,i=>i<2000?Math.round(8000*Math.sin(i*.04)):0)
  }
  await store.finish(id,'complete')
  const draftWav=join(dest,'draft.wav')
  const mix=await store.exportMix('draft',id,'ktv',draftWav,{system:1,microphone:1})
  const bytes=await readFile(draftWav)
  assert.ok(mix.frames>4800 && mix.estimatedTruePeak<=10**(-1/20))
  assert.ok(bytes.subarray(44+4*8000,44+4*10000).some(v=>v!==0))
  const backing=join(dest,'backing.wav')
  const dry=await store.exportMix('draft',id,'ktv',backing,{microphone:0})
  assert.equal(dry.frames,4800)
  assert.ok((await readFile(backing)).subarray(44+4*2000).every(v=>v===0))
  const raw=await store.mixDraft(id,{system:1,microphone:1})
  await store.saveDraft(id,raw.revision)
  const dir=join(root,'sessions',id)
  const files=['recording.wav','session.json','stems/system.wav','stems/microphone.wav']
  const snapshot=()=>Promise.all(files.map(f=>readFile(join(dir,f))))
  const before=await snapshot()
  const savedWav=join(dest,'saved.wav')
  await store.exportMix('session',id,'ktv',savedWav)
  assert.deepEqual(await readFile(savedWav),bytes)
  await assert.rejects(store.exportMix('session',id,'ktv',savedWav),/同名/)
  await assert.rejects(store.exportMix('session',id,'ktv',join(dir,'recording.wav')),/之外/)
  assert.deepEqual(await snapshot(),before)
})

test('interrupted mic-only draft can be mixed and discarded after restart',async t=>{
  const {root,id,append}=await fixture(t)
  await append('microphone',0,0,100,i=>i*20)
  const reopened=await storage.storeAt(root)
  assert.equal((await reopened.list()).drafts[0].status,'partial')
  const m=await reopened.mixDraft(id,{system:1,microphone:.5})
  assert.equal(m.frames,100)
  const b=await readFile(await reopened.media('draft',id,'recording'))
  for(let i=0;i<100;i++){
    assert.equal(b.readInt16LE(44+4*i),i*10)
    assert.equal(b.readInt16LE(46+4*i),i*10)
  }
  await reopened.discardDraft(id)
  assert.deepEqual(await readdir(join(root,'sessions')),[])
})

test('graph-clock drift uses consistent long segments and rejects arrival jitter, steps and short takes',()=>{
  function track(origin,seconds,gap) {
    const result={rate:44100,firstSample:100}
    for(let t=0;t<=seconds;t+=2) {
      if(t===gap) processing.clockObservation(result,{gap:true})
      processing.clockObservation(result,{originMs:origin(t),sample:100+t*44100})
    }
    return result
  }
  const ppm=x=>processing.clockPpm(x)
  assert.ok(Math.abs(ppm(track(t=>1000+.12*t+(t>=150?178:0),300,150))-120)<1e-6)
  assert.equal(ppm(track(t=>400+.15*t,20)),0)
  assert.equal(ppm(track(t=>200+3*Math.sin(t*.3),600)),0)
  assert.equal(ppm(track(t=>t>=150?40:0,300)),0)
  assert.equal(ppm(track(t=>t*.7,180)),0)
})

test('hybrid Original places a 44.1 kHz mono marker against stereo backing on the 48 kHz timeline',async t=>{
  const {store,id,append}=await fixture(t,0,44100)
  await append('microphone',0,.020,8820,i=>i===4410?16000:0)
  await append('system',0,0,12000,(_,c)=>c?-2000:2000)
  await store.finish(id,'complete')
  await store.mixDraft(id,mixer.exportSettings('original2',{},0))
  const wav=await readFile(await store.media('draft',id,'recording'))
  let peak=-1,index=-1
  for(let i=0;i<12000;i++){
    const a=wav.readIntLE(44+i*6,3),b=wav.readIntLE(47+i*6,3)
    assert.ok(Math.abs((a-b)/256-4000)<1)
    if(a+b>peak){peak=a+b;index=i}
  }
  assert.equal(index,5760)
})
test('hybrid draft saves 24-bit WAV, original stereo stems and reproducible recommendations',async t=>{
  const {root,store,id,append}=await fixture(t)
  await append('microphone',0,0,48000,i=>Math.round(2000*Math.sin(i/24)))
  await append('system',0,.01,48000,(i,c)=>Math.round((c?4100:5500)*Math.cos(i/32)))
  await store.finish(id,'complete')
  const rec=await store.autoMix(id,'draft'),s=mixer.exportSettings('natural2',{},0,rec.edit)
  const mix=await store.mixDraft(id,s)
  await store.saveDraft(id,mix.revision)
  const bytes=await readFile(join(root,'sessions',id,'recording.wav'))
  assert.equal(bytes.readUInt16LE(34),24)
  assert.equal(bytes.length,44+6*mix.frames)
  assert.deepEqual((await store.autoMix(id)).edit,rec.edit)
})
test('room bypass, stereo tail, smooth compression and true peak across chunk boundaries',()=>{
  const tone=Float32Array.from({length:48000*2},(_,i)=>.5*Math.sin(Math.PI/2*(i>>1)+Math.PI/4))
  const dry=tone.slice()
  function vocal(settings, input) {
    const engine=createMixEngine({system:1,microphone:1,master:1,limiter:true,...presets.raw,...settings})
    const result=new Float32Array(input.length), silence=new Float32Array(Q*2), out=silence.slice()
    for(let frame=0;frame<input.length/2+LOOKAHEAD;frame+=Q) {
      const chunk=silence.slice();chunk.set(input.subarray(2*frame,2*(frame+Q)))
      engine.block(silence,chunk,out)
      if(frame>=LOOKAHEAD) result.set(out.subarray(0,Math.min(out.length,result.length-2*(frame-LOOKAHEAD))),2*(frame-LOOKAHEAD))
    }
    return result
  }
  dry.set(vocal({},tone))
  assert.deepEqual(dry,tone)
  const meter=processing.peakMeter()
  for(let i=0;i<tone.length;i+=178) meter.push(tone.subarray(i,i+178))
  assert.ok(meter.finish()>.49)
  dry.set(vocal({compression:.5},dry))
  assert.ok(Math.abs(dry.at(-1))<Math.abs(tone.at(-1))*.9)
  const impulse=new Float32Array(10000)
  impulse[0]=impulse[1]=.7
  impulse.set(vocal({room:.08},impulse))
  assert.ok(impulse[2*719]>0 && impulse[2*719+1]===0 && impulse[2*4153+1]>0)
})

test('qualified graph-clock slope alters the rendered marker time and preserves dry meter counts',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'tuno-clock-fit-'))
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:3}))
  const mic={rate:48000,channels:1,firstSample:0,startSec:0,samples:96000}
  for(let sec=0;sec<=180;sec+=2) processing.clockObservation(mic,{sample:sec*48000,originMs:2000+sec*.2})
  const pcm=Buffer.alloc(mic.samples*2)
  pcm.writeInt16LE(32767,90000*2)
  await writeFile(join(dir,'microphone.wav'),Buffer.concat([mixer.wavHeader(48000,mic.samples),pcm]))
  const mix=await mixer.runMix(dir,{offsetMs:0,tracks:{microphone:mic,system:{samples:0}}},
    {system:0,microphone:1,limiter:false})
  assert.ok(Math.abs(mix.clockPpm.microphone-200)<1e-6)
  assert.equal(mix.inputs.microphone.clippedSamples,1)
  const wav=await readFile(join(dir,'recording.wav'))
  let max=0, index=-1
  for(let i=89900;i<90100;i++) {
    const v=Math.abs(wav.readInt16LE(44+4*i))
    if(v>max) { max=v;index=i }
  }
  assert.equal(index,90018)
})

test('lead phrase gain lifts sustained soft singing without lifting settled floor or loud notes',()=>{
  const settings=mixer.exportSettings('lead',{microphone:1,system:1})
  const engine=createMixEngine({...settings,microphone:1,compression:0,presence:0,highpass:0,room:0,deess:0})
  const silence=new Float32Array(2*Q), mic=silence.slice(), out=silence.slice()
  for(const [amplitude,min,max] of [[.001,.99,1.01],[.05,1.6,1.8],[.35,.99,1.01]]) {
    for(let i=0;i<Q;i++) mic[2*i]=mic[2*i+1]=amplitude*Math.sin(i*2*Math.PI/Q)
    for(let n=0;n<750;n++) engine.block(silence,mic,out)
    const ratio=out[2*(Q/4)]/amplitude
    assert.ok(ratio>=min && ratio<=max,String(ratio))
  }
})

test('mix comparison and title survive retry and restart without rewriting audio on rename',async t=>{
  const {root,store,id,append}=await fixture(t)
  await append('microphone',0,0,4800,()=>1200)
  await append('system',0,0,4800,()=>500)
  const draft=await store.finish(id,'complete')
  const comparison={before:reviewSettings(draft),center:-10,gap:-27}
  const settings=mixer.exportSettings('natural2',{},0,{system:1,microphone:10**(-10/20)})
  const mix=await store.mixDraft(id,settings,comparison)
  await assert.rejects(store.mixDraft(id,settings,{...comparison,center:Infinity}),/对比/)
  await assert.rejects(store.saveDraft(id,mix.revision,'  '),/名称/)
  assert.equal((await store.list()).drafts[0].mix.revision,mix.revision)
  await store.saveDraft(id,mix.revision,'  测试  ')
  const saved=await readFile(await store.media('session',id,'recording'))
  await assert.rejects(store.renameSession(id,'a'.repeat(241)),/名称/)
  assert.equal((await store.list()).sessions[0].song,'测试')
  await store.renameSession(id,'新名称')
  const reopened=await storage.storeAt(root)
  const session=(await reopened.list()).sessions[0]
  assert.equal(session.song,'新名称')
  assert.deepEqual(session.mix.comparison,comparison)
  assert.deepEqual(saved,await readFile(await reopened.media('session',id,'recording')))
})
