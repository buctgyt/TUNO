import {hybridPresets,hybridSettings} from './hybrid-settings.mjs'
import {isSpacePreset,spaceRecipe,spatialReturn,spatialSettings} from './spatial-return.mjs'
// Fixed render quantum shared by the playback worklet and the WAV writer.
export const RATE=48000, Q=128, LOOKAHEAD=2*Q, ROOM_TAIL=4154
export const KTV_TAIL = Math.round(.85 * RATE)
export const presets={
  raw: {highpass:0,compression:0,body:0,presence:0,deess:0,room:0,backSend:0},
  natural: {highpass:60,compression:.35,body:0,presence:0,deess:0,room:.025,backSend:0},
  clear: {highpass:75,compression:.45,body:-1.2,presence:1,deess:.25,room:.015,backSend:0}
}
export function reviewSettings(draft){
  const saved=draft.mix?.gains??draft.previousMixSettings
  if(!saved && draft.mixEngineVersion==='2.3')return spaceRecipe('space-natural',draft.offsetMs)
  const defaults=draft.mixEngineVersion===2?hybridSettings('natural2',draft.offsetMs):
    {system:1,microphone:1,master:1,offsetMs:draft.offsetMs,limiter:true,preset:'natural',...presets.natural}
  return {...defaults,...saved}
}
const gain=db=>10**(db/20)
// Start from the recorded faders exactly once; saved adjustments are absolute.
export function playbackSettings(style, faders={}, offset=0, edit={}) {
  const {system=1,microphone=1,master=1,offsetMs=offset,limiter=true}=faders
  if(isSpacePreset(style))return spaceRecipe(style,offsetMs,edit)
  if(Object.hasOwn(hybridPresets,style))return hybridSettings(style,offsetMs,edit)
  if(style!=='ktv' && style!=='lead' && !Object.hasOwn(presets,style)) throw Error('未知导出风格')
  const base = edit.recorded && faders.preset===style ? faders : style==='lead' ? {system:system*.82,microphone:Math.min(2,microphone*.82),
    limiter:true,highpass:48,body:0,presence:1.4,deess:.12,compression:.38,room:.105,backSend:0}
    : style==='ktv' ? {system:system*.76,microphone:Math.min(2,microphone*1.19),
    limiter:true,highpass:72,body:-.8,presence:1.5,deess:.18,compression:.65,room:.18,backSend:0}
    : {system,microphone,limiter,...presets[style]}
  const {spatial:recordedSpace,...channelSettings}=base
  return {...channelSettings,preset:style,master,offsetMs,microphone:edit.microphone??base.microphone,room:edit.room??base.room,
    ...(edit.spatial && {spatial:spatialSettings(edit.spatial)})}
}
const alpha=ms=>1-Math.exp(-1000/(ms*RATE))
const attack=alpha(15), release=alpha(150), fast=alpha(3), relax=alpha(75)
const phaseTaps=[.25,.5,.75].map(phase=>{
  const taps=Array.from({length:24},(_,i)=>{
    const x=i-11-phase
    return Math.sin(Math.PI*x)/(Math.PI*x)*(.5+.5*Math.cos(Math.PI*x/12))
  })
  const sum=taps.reduce((a,b)=>a+b)
  return taps.map(v=>v/sum)
})
const ceiling=gain(-1.5)
// All three 2.3 presets use one lead channel and one continuously running return.
// Switching to an older channel topology also keeps the transport and sample clock alive.
export function createPreviewEngine(settings){
  function family(id){
    if(id==='lead'||isSpacePreset(id))return 'lead'
    if(Object.hasOwn(hybridPresets,id))return 'hybrid'
    return id==='ktv'?'ktv':'basic'
  }
  let kind=family(settings.preset),engine=createMixEngine(settings),prior=null,fade=0,cursor=0
  const history=Array.from({length:2},()=>({back:new Float32Array(Q*2),mic:new Float32Array(Q*2)}))
  const other=new Float32Array(Q*2),duration=Q*12
  return {
    update(next){
      const nextKind=family(next.preset)
      if(nextKind===kind){engine.update(next);return}
      prior=engine;kind=nextKind;engine=createMixEngine(next)
      for(let k=0;k<history.length;k++){
        const {back,mic}=history[(cursor+k)%2];engine.block(back,mic,other)
      }
      fade=0
    },
    block(back,mic,out){
      engine.block(back,mic,out)
      if(prior){
        prior.block(back,mic,other)
        for(let i=0;i<Q;i++){
          const fraction=++fade/duration
          for(let ch=0;ch<2;ch++){const j=i*2+ch;out[j]=other[j]+(out[j]-other[j])*fraction}
        }
        if(fade>=duration)prior=null
      }
      history[cursor].back.set(back);history[cursor].mic.set(mic);cursor=1-cursor
    }
  }
}
const absoluteBound=Math.max(...phaseTaps.map(a=>a.reduce((s,x)=>s+Math.abs(x),0)))
const delays=[719,1301,2111,3701,953,1583,2671,4153], weights=[.4,.29,.19,.12]
function filter(hz) {
  let x=0,y=0,g,k
  function tune(f){g=Math.tan(Math.PI*f/RATE);k=1/(1+g*(g+Math.SQRT2))}
  tune(hz)
  return {tune, run(v,high){
    const band=k*(x+g*(v-y)), low=y+g*band
    x=2*band-x; y=2*low-y
    return high?v-Math.SQRT2*band-low:Math.SQRT2*band
  }}
}
export function createMixEngine(initial) {
  const ktv = initial.preset === 'ktv'
  const lead = initial.preset === 'lead' || isSpacePreset(initial.preset)
  const hybrid=Object.hasOwn(hybridPresets,initial.preset)
  const echoLine=hybrid?new Float32Array(8192):null
  let duckEnvelope=0
  const duckAttack=alpha(45),duckRelease=alpha(320)
  const feedback=lead ? .18 : ktv ? .26 : 0
  const extraPredelay=lead ? 480 : 0
  const threshold = ktv ? gain(-22) : .1258925
  const hp=filter(60), body=filter(320), clear=filter(2900)
  const delay=new Float32Array(8192)
  let pos=0, damping=0, envelope=0, hiss=0, low=0
  // One control point per quantum. Read the mic alone before gain and effects;
  // shape the next quantum continuously so word attacks retain their envelope.
  let phrasePower=0, presencePower=0, phraseGain=1, presenceMix=0
  const integration=1-Math.exp(-Q/(RATE*.12)), rideSpeed=1-Math.exp(-Q/(RATE*.15))
  const highSplit=1-Math.exp(-2*Math.PI*5800/RATE)
  let prev=new Float32Array(2*Q), mid=new Float32Array(2*Q), next=new Float32Array(2*Q)
  const extended=new Float32Array(2*(Q+24))
  let priorTarget=1, applied=1, minGain=1, peakBefore=0, ticks=0
  const current={}, dest={}, inc={}
  const keys=['system','microphone','master','hpMix','body','presence','compress','deess','room','backSend']
  if(hybrid)keys.push('trim','duck','predelay','space','echo','drive','threshold','bodyHz')
  let remaining=0, target, cutoff=60
  let spatial=null
  function update(s,first=false) {
    if(s.spatial && !spatial){
      spatial=spatialReturn()
      if(!first)spatial.update(undefined,true)
    }
    spatial?.update(s.spatial,first)
    target={...s}
    if(first && s.highpass){cutoff=s.highpass;hp.tune(cutoff)}
    Object.assign(dest,{system:s.system,microphone:s.microphone,master:s.master,hpMix:s.highpass?1:0,
      body:gain(s.body||0)-1,presence:gain(s.presence||0)-1,compress:1/(1+s.compression)-1,
      deess:s.deess||0,room:s.room,backSend:s.backSend||0})
    if(hybrid)Object.assign(dest,{trim:gain(s.inputDb??0),duck:s.duck,predelay:s.predelay*48,space:s.space,echo:s.echo,drive:s.drive,threshold:gain(s.thresholdDb),bodyHz:s.bodyHz})
    remaining=first?0:480
    for(const k of keys) {
      if(first) current[k]=dest[k]
      inc[k]=(dest[k]-current[k])/480
    }
  }
  update(initial,true)
  function block(back,mic,output,returnTap) {
    if(hybrid)body.tune(current.bodyHz)
    let voiceEnergy=0, bandEnergy=0, rideStep=0
    if(lead) {
      const db=10*Math.log10(phrasePower+1e-12)
      const ramp=x=>Math.max(0,Math.min(1,x))
      const lift=4.8*ramp((db+46)/10)*ramp((-17-db)/10)
      rideStep=(gain(lift)-phraseGain)*rideSpeed/Q
      presenceMix=ramp((.11-presencePower/(phrasePower+1e-12))/.09)
    }
    if(target.highpass && cutoff!==target.highpass){
      cutoff=remaining>Q ? cutoff+(target.highpass-cutoff)*Q/remaining : target.highpass
      hp.tune(cutoff)
    }
    for(let i=0;i<Q;i++) {
      if(remaining>0) {
        for(const k of keys) current[k]+=inc[k]
        if(--remaining===0) Object.assign(current,dest)
      }
      const s=current, j=i*2
      let v=hybrid?mic[j]*s.trim:mic[j]
      v+=(hp.run(v,true)-v)*s.hpMix
      v+=s.body*body.run(v,false)
      const articulation=clear.run(v,false)
      if(lead) {
        voiceEnergy+=v*v;bandEnergy+=articulation*articulation
        phraseGain+=rideStep
        v=(v+s.presence*presenceMix*articulation)*phraseGain
      } else v+=s.presence*articulation
      envelope+=(Math.abs(v)-envelope)*(Math.abs(v)>envelope?attack:release)
      const knee=hybrid?s.threshold:threshold
      if(envelope>knee && s.compress) v*=(envelope/knee)**s.compress
      low+=highSplit*(v-low)
      const band=v-low, mag=Math.abs(band)
      hiss+=(mag-hiss)*(mag>hiss?fast:relax)
      v-=band*s.deess*.45*Math.max(0,Math.min(1,(hiss-.018)/(.025+.24*envelope)))
      v*=s.microphone
      let backingGain=s.system,echo=0
      if(hybrid){
        if(s.drive)v+=s.drive*(Math.tanh(v*1.6)/1.6-v)
        const activity=Math.min(1,Math.max(0,(Math.abs(v)-.012)*12))
        duckEnvelope+=(activity-duckEnvelope)*(activity>duckEnvelope?duckAttack:duckRelease)
        backingGain*=1-s.duck*duckEnvelope
        echo=echoLine[(pos-5376)&8191];echoLine[pos]=v*s.echo
      }
      const l=back[j]*backingGain, r=back[j+1]*backingGain
      // Post-fader stereo return. The dry backing is untouched.
      const roomFeedback=hybrid?.15+.09*s.space:feedback
      const returnSend=roomFeedback ? roomFeedback*(delay[(pos-3491)&8191]+delay[(pos-4259)&8191]) : (l+r)*.5*s.backSend
      const send=v*s.room+returnSend
      damping+=.4*(send-damping);delay[pos]=damping
      spatial?.run(v)
      for(let ch=0;ch<2;ch++) {
        let wet=0
        for(let t=0;t<4;t++) wet+=weights[t]*delay[(pos-delays[4*ch+t]-(hybrid?Math.round(s.predelay):extraPredelay))&8191]
        if(spatial)wet=wet*spatial.legacy+spatial.out[ch]
        if(returnTap){returnTap.wet[j+ch]=wet;returnTap.dry[j+ch]=v}
        next[j+ch]=((ch?r:l)+v+wet+echo)*s.master
        peakBefore=Math.max(peakBefore,Math.abs(next[j+ch]))
      }
      pos=(pos+1)&8191
    }
    if(lead) {
      phrasePower+=integration*(voiceEnergy/Q-phrasePower)
      presencePower+=integration*(bandEnergy/Q-presencePower)
    }
    // Inspect the middle quantum with real neighbours on both sides.
    extended.set(prev.subarray(prev.length-24))
    extended.set(mid,24); extended.set(next.subarray(0,24),24+mid.length)
    let peak=0
    for(const x of extended) peak=Math.max(peak,Math.abs(x))
    if(target.limiter && peak*absoluteBound>ceiling) {
      for(let i=0;i<2*Q;i++) for(const taps of phaseTaps) {
        let sample=0
        for(let t=0;t<24;t++) sample+=extended[i+2+2*t]*taps[t]
        peak=Math.max(peak,Math.abs(sample))
      }
    }
    const cap=target.limiter?Math.min(1,ceiling/(peak||1e-20)):1
    const end=Math.min(cap,priorTarget,applied+(1-applied)*.02632)
    if(ticks===1) applied=end
    for(let i=0;i<Q;i++) {
      const g=applied+(end-applied)*i/Q
      output[2*i]=prev[2*i]*g;output[2*i+1]=prev[2*i+1]*g
    }
    applied=end; minGain=Math.min(minGain,end); priorTarget=cap; ticks++
    const spare=prev;prev=mid;mid=next;next=spare
  }
  return {update,block,stats:()=>({minimumLimiterGain:minGain,peakBefore})}
}
