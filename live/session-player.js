import {mixHistory} from './mix-history.js'
import { replayWave } from './replay-wave.js'
import { drawChart } from './chart.js'
import { historyFrame } from './audio/microphone-frame.js'
import reportMarkup from './vocal-report.html?raw'
import { bindVocalReport, playbackStart } from './vocal-panel.js'
import { bindMelody } from './melody/panel.js'
import {playbackSettings} from './audio/mix-engine.mjs'
import {hybridPresets,hybridRanges} from './audio/hybrid-settings.mjs'
import {balanceControl, mixMessage, supportsBalance} from './mix-controls.js'
import {sessionMix} from './session-mix.js'
import {spatialControls} from './spatial-controls.js'
import {isSpacePreset} from './audio/spatial-return.mjs'
const $ = (id) => document.getElementById(id)
export function bindSessionPlayer(api, beforePlay) {
  const box = $('session-player'),
    seek = $('session-seek'),
    button = $('session-play')
  box.insertAdjacentHTML('beforeend', reportMarkup)
  const wave = replayWave($('replay-wave'),seekTo)
  const report = bindVocalReport(api, seekTo)
  const melody = bindMelody(api, seekTo, useVocalAudio)
  function view(name) {
    report.view(name === 'report')
    $('show-melody').setAttribute('aria-pressed', String(name === 'melody'))
    if (name === 'melody') {
      $('show-history').setAttribute('aria-pressed', 'false')
      $('session-chart').hidden = true
      $('session-chart').style.display = 'none'
      void melody.show()
    } else melody.hide()
  }
  for (const name of ['history', 'report', 'melody'])
    $('show-' + name).onclick = () => view(name)
  const tracks = ['reference', 'microphone'].map((key) => {
    const audio = $(key + '-replay'),
      mute = $(key + '-mute'),
      volume = $(key + '-volume')
    mute.onchange = () => {
      audio.muted = mute.checked
    }
    volume.oninput = () => {
      audio.volume = Number(volume.value)
    }
    return { key, audio }
  })
  let selected = null,
    t = 0,
    playing = false,
    base = 0,
    raf = 0,
    revision = 0,
    lastPage = '',
    cache = [],
    lastDraw = 0
  let transport=null, edits=null, edit=null, mixDuration=0
  const micFader=$('microphone-volume'), room=$('session-room')
  const style=()=>$('recording-style').querySelector('select')
  const origin=()=>selected?.mix?.startSec ?? Math.min(0,(selected?.tracks.microphone?.startSec??0)+(selected?.offsetMs??0)/1000)
  function settings() {return playbackSettings(edit.style,selected.mix?.gains,selected.offsetMs,edit)}
  const advancedFields={inputDb:'人声输入增益 dB',highpass:'高通 Hz',bodyHz:'低中频中心 Hz',body:'低中频 dB',presence:'清晰度 dB',compression:'压缩量',thresholdDb:'压缩门限 dB',deess:'去齿音',duck:'伴奏避让',predelay:'混响预延迟 ms',space:'空间（短房间 → 长房间）',drive:'柔和饱和',echo:'短延迟发送',master:'总输出'}
  const parameterInputs={system:$('backing-gain')}
  const refreshSpace=spatialControls($('session-spatial'),()=>edit?.spatial,value=>{
    if(value)edit.spatial=value
    else delete edit.spatial
    updateFaders();updateMix()
  },()=>persist())
  for(const [key,title] of Object.entries(advancedFields)){
    const label=document.createElement('label'),input=document.createElement('input')
    input.type='range';[input.min,input.max]=hybridRanges[key];input.step=['bodyHz','predelay','highpass','thresholdDb'].includes(key)?1:.01
    label.append(title,input,document.createElement('output'));$('hybrid-advanced').querySelector('div').append(label);parameterInputs[key]=input
  }
  for(const [key,input] of Object.entries(parameterInputs)){
    input.oninput=()=>{edit[key]=Number(input.value);if(key==='system')refreshBalance();input.nextElementSibling.value=key==='system'?Math.round(edit[key]*100)+'%':input.value;updateMix()}
    input.onchange=()=>persist()
  }
  const refreshBalance=balanceControl($('session-balance'), settings, gains=>{
    Object.assign(edit,gains)
    updateFaders()
    updateMix()
  },persist,()=>edits.center)
  $('auto-mix').onclick=async()=>{
    const record=selected,originalEdit=JSON.stringify(edit),revisionBefore=writeRevision,button=$('auto-mix')
    button.disabled=true;$('auto-mix-result').textContent='正在本机分析双轨…'
    try {
      const result=await api.autoMix(record.id)
      if(selected!==record||JSON.stringify(edit)!==originalEdit||writeRevision!==revisionBefore){if(selected===record)$('auto-mix-result').textContent='设置已变更，可重新分析';return}
      $('listen-mode').value='mix'
      transport.listen(false)
      edits.recommend(result)
      applyStyle('natural2',result.edit)
      $('auto-mix-result').textContent=mixMessage(result)
    }catch(e){if(selected===record)$('auto-mix-result').textContent=e.message}
    finally{button.disabled=false}
  }
  function updateMix(){
    edits.editing($('listen-mode').value==='solo')
    transport.update(settings())
  }
  function applyStyle(name,overrides={}){
    const {loop,loopStart,loopEnd}=edit
    const old=settings()
    const faders=supportsBalance(name)&&supportsBalance(edit.style)?{system:old.system,microphone:old.microphone,master:old.master}:{}
    edit={style:name,loop,loopStart,loopEnd,...faders,...overrides}
    const s=settings()
    if(s.spatial)edit.spatial=s.spatial
    Object.assign(edit,{microphone:s.microphone,room:s.room});style().value=name
    updateFaders();updateMix();persist()
  }
  function updateFaders() {
    refreshBalance()
    const formal=isSpacePreset(edit.style)
    refreshSpace(formal)
    $('room-fader').hidden=!!edit.spatial
    const hybrid=Object.hasOwn(hybridPresets,edit.style)
    $('hybrid-advanced').hidden=!hybrid
    $('backing-control').hidden=!(hybrid||formal)
    if(formal){const input=parameterInputs.system;input.value=settings().system;input.nextElementSibling.value=Math.round(Number(input.value)*100)+'%'}
    if(hybrid){
      const s=settings()
      for(const [k,input] of Object.entries(parameterInputs)){input.value=s[k];input.nextElementSibling.value=k==='system'?Math.round(s[k]*100)+'%':input.value
        if(k==='predelay'||k==='space')input.closest('label').hidden=!!edit.spatial}
    }
    micFader.value=edit.microphone;room.max=edit.style==='ktv'?.20:.12;room.value=edit.room
    $('replay-label').textContent='人声音量 · '+Math.round(edit.microphone*100)+'%'
    room.nextElementSibling.textContent=Math.round(edit.room*1000)/10+'%'
  }
  let writeRevision=0, pendingWrite=Promise.resolve()
  function persist() {
    const record=selected, token=++writeRevision
    edits.commit()
    const snapshot=structuredClone({...edit,comparison:edits.comparison})
    record.playbackMix=snapshot
    $('mix-edit-status').textContent='正在保存…'
    pendingWrite=pendingWrite.then(()=>api.savePlaybackMix(record.id,snapshot)).then(()=>{
      if(selected===record && token===writeRevision)$('mix-edit-status').textContent='本次录音的调整已保存'
    }).catch(e=>{if(selected===record && token===writeRevision)$('mix-edit-status').textContent=e.message})
  }
  function startMix() {
    const zero=origin()
    const loop=edit.loop?[edit.loopStart-zero,edit.loopEnd-zero]:null
    void transport.play(t-zero,loop).catch(e=>{stop();$('mix-edit-status').textContent=e.message})
  }
  function setupMix() {
    const m=selected, zero=origin()
    const modern=m.mixEngineVersion===2||m.mixEngineVersion==='2.3'
    const recorded=modern && m.mix?.gains?.preset?{...m.mix.gains,recorded:true}:{}
    edit={style:m.mixEngineVersion==='2.3'?'space-natural':modern?'natural2':'ktv',loop:false,loopStart:zero,loopEnd:m.duration,...(m.playbackMix??(recorded.preset?{...recorded,style:recorded.preset}:{}))}
    const s=settings()
    if(s.spatial)edit.spatial=s.spatial
    edit.microphone=s.microphone;edit.room=s.room
    micFader.max=2;style().value=edit.style
    $('loop-on').checked=edit.loop;$('loop-in').value=edit.loopStart;$('loop-out').value=edit.loopEnd
    $('listen-mode').value='mix';$('mix-edit-status').textContent=''
    $('auto-mix-result').textContent='';$('hybrid-advanced').open=false
    const comparison=edit.comparison===undefined?m.mix?.comparison:edit.comparison
    delete edit.comparison
    edits=mixHistory($('session-mix-actions'),{
      comparison,settings,
      read:()=>{const {loop,loopStart,loopEnd,...recipe}=edit;return recipe},
      preview:value=>{
        $('listen-mode').value='mix'
        transport.listen(false)
        transport.update(value)
      },
      restore:value=>{
        const {loop,loopStart,loopEnd}=edit
        edit={...value,loop,loopStart,loopEnd}
        style().value=edit.style
        $('auto-mix-result').textContent=''
        updateFaders();updateMix();persist()
      }
    })
    updateFaders()
    transport=sessionMix(api,m.id,s,(seconds,duration)=>{
      t=seconds+zero;mixDuration=duration+zero;seek.max=mixDuration;seek.value=t
      if(performance.now()-lastDraw>45){lastDraw=performance.now();void history();draw()}
    },()=>{stop();seekTo(zero)},msg=>{stop();$('mix-edit-status').textContent=msg})
    style().onchange=()=>{
      $('auto-mix-result').textContent=''
      applyStyle(style().value)
    }
  }
  for (const id of ['loop-on','loop-in','loop-out']) $(id).onchange=()=>{
    if(!transport)return
    const a=$('loop-in').valueAsNumber,b=$('loop-out').valueAsNumber
    if(!Number.isFinite(a)||!Number.isFinite(b)||a<origin()||b>mixDuration+.00001||b-a<.1){
      $('mix-edit-status').textContent='循环范围应在录音内，至少 0.1 秒'
      $('loop-on').checked=edit.loop
      return
    }
    Object.assign(edit,{loopStart:a,loopEnd:b,loop:$('loop-on').checked})
    if(edit.loop && (t<a||t>=b)) seekTo(a)
    else if(playing)startMix()
    persist()
  }
  $('listen-mode').onchange=()=>{if(transport){updateMix();transport.listen($('listen-mode').value==='solo')}}
  const legacyVolume=micFader.oninput
  micFader.oninput=()=>{
    if(!transport)return legacyVolume()
    edit.microphone=Number(micFader.value);updateFaders();updateMix()
  }
  room.oninput=()=>{if(transport){edit.room=Number(room.value);updateFaders();updateMix()}}
  micFader.onchange=room.onchange=()=>{if(transport)persist()}
  const timestamp = (n) =>
    (n < 0 ? '−' : '') +
    Math.floor(Math.abs(n) / 60) +
    ':' +
    String(Math.floor(Math.abs(n) % 60)).padStart(2, '0')
  const stop = () => {
    transport?.stop()
    playing = false
    cancelAnimationFrame(raf)
    for (const { audio } of tracks) audio.pause()
    button.textContent = '播放'
  }
  function clear() {
    stop()
    if(transport) {
      style().onchange=null;micFader.max=1;micFader.value=tracks[1].audio.volume
      transport=null;edit=null;edits=null
    }
    revision++
    selected = null
    wave.clear()
    report.clear()
    melody.open(null)
    view('history')
    cache = []
    lastPage = ''
    box.hidden = true
    for (const track of tracks) {
      const {audio} = track
      track.normal = null
      audio.onloadedmetadata = audio.onerror = null
      audio.removeAttribute('src')
      audio.load()
    }
  }
  async function history() {
    const marker = revision,
      idx = Math.floor(t / 5)
    if (lastPage === idx) return
    lastPage = idx
    const pages = Array.from({ length: 5 }, (_, i) => idx - 3 + i).filter(
      (n) => n >= 0,
    )
    try {
      const [mic, ref] = await Promise.all(
        ['microphone', 'system'].map(async (key) =>
          (
            await Promise.all(pages.map((n) => api.page(selected.id, key, n)))
          ).flat(),
        ),
      )
      if (marker !== revision || idx !== lastPage) return
      const mixTime = (row, lane) => {
        const ppm=selected.mix?.clockPpm?.[lane]
        if (!ppm) return row
        return {...row,t:row.t+(row.t-selected.tracks[lane].startSec)*ppm/1e6}
      }
      cache = [
        mic.filter(r => r.gap || 'midi' in r || 'correctedF0' in r)
          .map(r => mixTime(historyFrame(r, selected.parameters?.pitch?.algorithmVersion), 'microphone')),
        ref
          .filter((r) => r.gap || r.spectrum)
          .map((r) => ({
            t: mixTime(r,'system').t,
            points: (r.spectrum?.candidates || []).map((c) => ({
              id: c.trackId,
              midi: 69 + 12 * Math.log2(c.hz / 440),
            })),
          })),
      ]
      draw()
    } catch (e) {
      if (marker === revision) $('studio-status').textContent = e.message
    }
  }
  function draw() {
    if (!selected) return
    wave.draw(t)
    const until = t,
      offset = selected.offsetMs / 1000
    melody.draw(t)
    const visible = (rows, shift) =>
      rows.filter((r) => r.t + shift >= until - 8 && r.t + shift <= until)
    drawChart(
      $('session-chart'),
      visible(cache[0] || [], offset),
      until,
      visible(cache[1] || [], 0),
      null,
      offset,
    )
    $('session-time').textContent =
      timestamp(t) + ' / ' + timestamp(Math.round(transport?mixDuration:selected.duration))
  }
  function useVocalAudio(config) {
    if (!selected || selected.mix) return
    const track = tracks[0]
    if (!track.normal) return
    const next = config ? {src:track.vocalSrc, at:config.offset, from:0, speed:config.speed, length:Infinity} : track.normal
    if (track.audio.getAttribute('src') === next.src && track.at === next.at && track.speed === next.speed) return
    if (track.audio.getAttribute('src') !== next.src) {
      track.audio.pause()
      if (next.src) track.audio.src = next.src
      else { track.audio.removeAttribute('src'); track.audio.load() }
    }
    Object.assign(track,{at:next.at,from:next.from,length:next.length,speed:next.speed})
    track.audio.playbackRate = next.speed
    sync(true)
  }
  function sync(force = false) {
    for (const track of tracks) {
      const { audio, from, at, length } = track
      if (!audio.hasAttribute('src') || audio.readyState === 0) continue
      const relative = t - at,
        target = from + Math.max(0, relative) * track.speed
      const needed =
        relative >= 0 && relative < length && target < audio.duration
      if (force || (needed && Math.abs(audio.currentTime - target) > 0.075))
        audio.currentTime = Math.min(audio.duration, target)
      if (playing && needed) {
        if (audio.paused && !track.starting) {
          const epoch = revision
          track.starting = true
          audio
            .play()
            .catch((e) => {
              if (epoch === revision && playing && e.name !== 'AbortError') {
                stop()
                $('studio-status').textContent = e.message
              }
            })
            .finally(() => {
              track.starting = false
            })
        }
      } else if (!audio.paused) audio.pause()
    }
  }
  function tick() {
    if (!playing) return
    t = Math.min(selected.duration, (performance.now() - base) / 1000)
    seek.value = t
    sync()
    if (performance.now() - lastDraw > 50) {
      lastDraw = performance.now()
      void history()
      draw()
    }
    if (t >= selected.duration) {
      stop()
      draw()
    } else raf = requestAnimationFrame(tick)
  }
  button.onclick = () => {
    if (!selected) return
    if (playing) {
      stop()
      return
    }
    beforePlay()
    if(transport){
      if(t>=mixDuration)t=origin()
      playing=true;button.textContent='暂停';startMix();return
    }
    if (t >= selected.duration) t = selected.mix?.startSec ?? 0
    playing = true
    base = performance.now() - t * 1000
    button.textContent = '暂停'
    sync(true)
    tick()
  }
  function seekTo(value) {
    if (!selected) return
    t = Math.max(transport?origin():playbackStart(selected), Math.min(transport?mixDuration:selected.duration, value))
    seek.value = t
    base = performance.now() - t * 1000
    if(transport){if(playing)startMix()}else sync(true)
    void history()
    draw()
  }
  document.addEventListener('appearance-change', draw)
  seek.oninput = () => seekTo(Number(seek.value))
  return {
    mixEdits:()=>edit?{...edit}:undefined,
    clear,
    stop,
    open(m, prefix) {
      clear()
      selected = m
      $('recording-mix').open=false
      if(document.body.dataset.route==='sessions'){
        $('session-chart').hidden=true
        $('session-chart').style.display='none'
        $('show-history').setAttribute('aria-pressed','false')
      }
      melody.open(m, prefix)
      void report.load(m)
      box.hidden = false
      t = m.mix?.startSec ?? 0
      seek.min = m.mix?.startSec ?? playbackStart(m)
      seek.max = m.duration
      wave.open(m,prefix,Number(seek.min),m.duration)
      seek.value = t
      const mTrack = m.tracks.microphone,
        sys = m.tracks.system
      const editable=m.mode==='external' && mTrack?.samples && sys?.samples && (m.internalStems || (mTrack.wav && sys.wav))
      $('track-trims').open=!editable
      $('simple-mix').hidden=$('session-listening').hidden=$('recording-modes').hidden=$('room-fader').hidden=!editable
      $('backing-control').hidden=true
      $('replay-mute-control').hidden=!!editable
      $('reference-mute').closest('label').hidden = !!m.mix || !!editable
      $('replay-label').textContent = m.mix ? '完整录音' : '我的演唱'
      if(editable){
        mixDuration=m.duration
        setupMix()
        if(edit.loop)seekTo(edit.loopStart)
        void history();draw();return
      }
      tracks.forEach((track, i) => {
        const fileRef = !i && m.mode === 'file',
          s = i ? mTrack : sys
        track.from = fileRef ? m.referenceSec || 0 : 0
        track.at = fileRef ? 0 : (s?.startSec || 0) + (i ? m.offsetMs / 1000 : 0)
        track.length = fileRef
          ? (m.captureDuration ?? m.duration)
          : s ? (s.samples || 0) / s.rate : 0
        if (m.mix && i) {
          track.from = 0
          track.at = m.mix.startSec
          track.length = m.mix.frames / m.mix.rate
          track.audio.src = prefix + 'session/' + m.id + '/recording'
        } else if (!m.mix && (fileRef || s?.samples))
          track.audio.src =
            prefix +
            'session/' +
            m.id +
            '/' +
            (fileRef ? 'reference' : i ? 'microphone' : 'system')
        track.speed = track.audio.playbackRate = 1
        track.normal = {src:track.audio.getAttribute('src'),at:track.at,from:track.from,length:track.length,speed:1}
        track.vocalSrc = prefix+'session/'+m.id+'/vocals'
        track.audio.onloadedmetadata = () => {
          if (selected === m) sync(true)
        }
        track.audio.onerror = () => {
          if (selected === m && track.audio.hasAttribute('src')) {
            $('studio-status').textContent =
              '无法解码回放音轨，请检查导出文件。'
            stop()
          }
        }
      })
      void history()
      draw()
    },
  }
}
