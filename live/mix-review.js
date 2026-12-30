import {mixHistory} from './mix-history.js'
import {balanceControl, mixMessage, supportsBalance} from './mix-controls.js'
import { plotColors } from './plot-colors.js'
import {hybridPresets} from './audio/hybrid-settings.mjs'
import {reviewSettings,playbackSettings} from './audio/mix-engine.mjs'
import {mixPreview} from './mix-preview.js'
import {fillMixStyles,spatialControls} from './spatial-controls.js'
import {isSpacePreset} from './audio/spatial-return.mjs'

export function openMixReview(root,api,draft,prefix,ready) {
  const slider=(key,label,min,max,step=1)=>`<label>${label}<input data-lane="${key}" type="range" min="${min}" max="${max}" step="${step}"><output></output></label>`
  root.innerHTML=`<div class="mix-toolbar"><button type="button" data-auto>智能混音</button><label>混音风格 <select></select></label>
    </div><span role="status"></span><canvas aria-label="录音波形" width="960" height="88"></canvas>
    <div class="mix-seek"><button type="button" data-play>试听</button> <input data-seek aria-label="试听位置" type="range" min="0" step=".01"><span data-time></span></div>
    <div data-balance></div><div data-mix-actions></div>
    <details data-trims><summary>分轨音量</summary><div class="mix-gains">${slider('microphone','人声音量',0,200,.1)}${slider('system','伴奏音量',0,200,.1)}</div></details>
    <div data-spatial-controls></div>
    <details data-mix-advanced><summary>专业调音</summary><div class="mix-gains">
    ${slider('master','总输出音量',0,200)}${slider('highpass','低频滤除',0,120,5)}
    ${slider('body','中低频厚度',-3,3,.1)}${slider('presence','清晰度',-3,3,.1)}
    ${slider('compression','动态压缩',0,100)}${slider('deess','齿音抑制',0,100)}
    ${slider('room','人声混响发送',0,12,.5)}${slider('backSend','伴奏混响发送',0,12,.5)}
    <label>人声偏移（负值提前，ms）<input data-lane="offsetMs" type="number" min="-500" max="500"></label>
    <label><input data-lane="limiter" type="checkbox"> 输出峰值保护</label></div>
    <p data-meters></p>
    <p data-bleed></p></details>`
  const find=sel=>root.querySelector(sel), style=find('select'), seek=find('[data-seek]'), play=find('[data-play]')
  fillMixStyles(style)
  const status=find('[role=status]'), time=find('[data-time]')
  const settings=reviewSettings(draft)
  const refreshBalance=balanceControl(find('[data-balance]'),()=>settings,gains=>{
    Object.assign(settings,gains)
    changed()
  },()=>edits.commit(),()=>edits.center)
  let closed=false, lastMix=null, signature='', position=0, duration=draft.duration, playing=false
  let initial, lastApplied=0
  function setPosition(t){
    position=t;seek.value=t;time.textContent=t.toFixed(1)+' / '+duration.toFixed(1)+' 秒'
  }
  const transport=mixPreview(api,draft.id,settings,setPosition,()=>{playing=false;play.textContent='试听'},
    msg=>{status.textContent=msg},id=>{
      if(id===lastApplied) root.dispatchEvent(new CustomEvent('mix-applied',{detail:id}))
    })
  function start(){const p=transport.play(position);playing=true;play.textContent='暂停';return p}
  play.onclick=()=>playing?transport.stop():void start()
  seek.max=duration;setPosition(0)
  let resumeSeek=false
  seek.oninput=()=>{
    if(playing){resumeSeek=true;transport.stop()}
    setPosition(Number(seek.value))
  }
  seek.onchange=()=>{if(resumeSeek){resumeSeek=false;void start()}}
  const sliders=[...root.querySelectorAll('[data-lane]')]
  const units={highpass:' Hz',body:' dB',presence:' dB',offsetMs:' ms'}
  const refreshSpace=spatialControls(find('[data-spatial-controls]'),()=>settings.spatial,value=>{
    if(value)settings.spatial=value
    else delete settings.spatial
    changed()
  },()=>edits.commit())
  const edits=mixHistory(find('[data-mix-actions]'),{
    read:()=>settings,settings:()=>settings,comparison:draft.mix?.comparison,
    preview:value=>{lastApplied=transport.update(value)},
    restore:value=>{
      const restart=playing && value.offsetMs!==settings.offsetMs
      replace(value)
      if(restart)void start()
    }
  })
  function refresh(){
    refreshBalance()
    refreshSpace(isSpacePreset(settings.preset))
    find('[data-lane=room]').closest('label').hidden=!!settings.spatial
    style.value=settings.preset
    find('[data-lane=backSend]').closest('label').hidden=!!settings.spatial||Object.hasOwn(hybridPresets,settings.preset)
    find('[data-lane=limiter]').disabled=isSpacePreset(settings.preset)||Object.hasOwn(hybridPresets,settings.preset)
    find('[data-lane=room]').max=settings.preset==='ktv'?20:12
    for(const slider of sliders){
      const key=slider.dataset.lane
      if(key==='limiter'){slider.checked=settings.limiter;continue}
      const value=settings[key]*(key in units?1:100)
      slider.value=value
      if(slider.nextElementSibling) slider.nextElementSibling.textContent=Number(value.toFixed(1))+(units[key]||'%')
    }
  }
  function changed(){
    edits.editing()
    refresh()
    lastApplied=transport.update()
    status.textContent=''
  }
  function choose(name,overrides={}){
    const faders=supportsBalance(name)&&supportsBalance(settings.preset)?{system:settings.system,microphone:settings.microphone,master:settings.master}:{}
    const next=playbackSettings(name,{},settings.offsetMs,{...faders,...overrides})
    replace(next)
    edits.commit()
  }
  function replace(next){
    for(const key of Object.keys(settings))delete settings[key]
    Object.assign(settings,next);changed()
  }
  style.onchange=()=>choose(style.value)
  find('[data-auto]').onclick=async()=>{
    const button=find('[data-auto]'),signature=JSON.stringify(settings)
    button.disabled=true
    close.analyzing=true
    ready(null)
    status.textContent='正在本机分析双轨…'
    try{const result=await api.autoMix(draft.id,'draft')
      if(!closed && signature===JSON.stringify(settings)){edits.recommend(result);choose('natural2',result.edit);status.textContent=mixMessage(result)}
      else if(!closed)status.textContent='设置已变更，可重新分析'
    }catch(e){if(!closed)status.textContent=e.message}
    finally{
      button.disabled=false
      close.analyzing=false
      if(!closed)ready({revision:'review'})
    }
  }
  for(const slider of sliders){
    const key=slider.dataset.lane
    slider.onchange=edits.commit
    slider.oninput=()=>{
      if(!slider.validity.valid || (key==='offsetMs' && slider.value==='')) return
      settings[key]=key==='limiter'?slider.checked:Number(slider.value)/(key in units?1:100)
      changed()
      if(key==='offsetMs' && playing) void start()
    }
  }
  function measured(m){
    const canvas=find('canvas'), ctx=canvas.getContext('2d')
    ctx.clearRect(0,0,canvas.width,canvas.height);ctx.fillStyle=plotColors(canvas).accent
    const w=canvas.width/m.waveform.length,mid=canvas.height/2
    m.waveform.forEach(([lo,hi],i)=>ctx.fillRect(i*w,mid-hi/32768*mid,w,Math.max(1,(hi-lo)/32768*mid)))
    duration=m.frames/m.rate;seek.max=duration;setPosition(position)
    const lu=n=>Number.isFinite(n)?n.toFixed(1)+' LUFS':'暂无读数'
    find('[data-meters]').textContent='人声 '+lu(m.inputs.microphone?.lufs)+' · 伴奏 '+lu(m.inputs.system?.lufs)
    find('[data-bleed]').textContent=m.bleed?.suspected?'两路有持续相似的声音。可把伴奏音量调到零，回听停唱时麦克风中是否仍有音乐。':'使用扬声器时，可将伴奏音量调到零，单听麦克风检查串音。'
  }
  const snapshotMix=()=>structuredClone({settings,comparison:edits.comparison})
  async function render(snapshot) {
    // A failed render invalidates the previous WAV revision in the store.
    lastMix=null
    const mix=await api.mixDraft(draft.id,snapshot.settings,snapshot.comparison)
    if(!closed){signature=JSON.stringify(snapshot);measured(mix);lastMix=mix}
    return mix
  }
  async function prepare(){
    transport.stop()
    await initial
    const snapshot=snapshotMix()
    const mix=lastMix && signature===JSON.stringify(snapshot)?lastMix:await render(snapshot)
    // Decode the actual file before publishing; this element never drives live audition.
    const audio=new Audio()
    try{
      await new Promise((ok,fail)=>{audio.onloadeddata=ok;audio.onerror=()=>fail(Error('成品 WAV 无法播放'));audio.src=prefix+'draft/'+draft.id+'/recording';audio.load()})
    }finally{audio.onloadeddata=audio.onerror=null;audio.removeAttribute('src');audio.load()}
    return mix
  }
  refresh()
  ready({revision:'review'})
  initial=render(snapshotMix()).catch(e=>{if(!closed) status.textContent=e.message+'。分轨已保留，可调整后再保存。'})
  const repaint = () => { if (lastMix) measured(lastMix) }
  document.addEventListener('appearance-change',repaint)
  const close=()=>{closed=true;document.removeEventListener('appearance-change',repaint);transport.stop()}
  close.settle=()=>{transport.stop();return initial};close.prepare=prepare;close.settings=settings
  return close
}

