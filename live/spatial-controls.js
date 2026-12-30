import {spaces,spacePresets,spatialRanges,spatialSettings} from './audio/spatial-return.mjs'

export function fillMixStyles(select){
  select.setAttribute('aria-label','混音风格')
  for(const [id,{label}] of Object.entries(spacePresets))select.add(new Option(label,id))
  select.add(new Option('自然人声','natural2'))
  select.add(new Option('流行人声','pop2'))
  const legacy=document.createElement('optgroup')
  legacy.label='旧版预设'
  for(const [id,label] of Object.entries({
    original2:'原声直通',ktv:'自然 KTV',lead:'贴耳主唱',raw:'原始声音（旧版）',natural:'自然人声（旧版）',clear:'清晰人声'
  }))legacy.append(new Option(label,id))
  select.append(legacy)
}

// Both recording review and saved sessions edit the same optional recipe.
export function spatialControls(root,read,change,save){
  root.innerHTML='<label>人声空间 <select aria-label="人声空间"><option value="legacy">沿用当前混响</option><option value="off">关闭</option><option value="room">Room · 短房间</option><option value="plate">Plate · 板式</option><option value="blend">Room + Plate</option></select></label><div data-amount></div><details><summary>高级空间设置</summary><div class="studio-fields"></div></details>'
  const select=root.querySelector('select'), advanced=root.querySelector('details')
  const fields={}
  for(const [key,title,unit,step] of [
    ['amount','空间感','%',.01],['preMs','预延迟',' ms',1],['decay','衰减时间',' s',.01],
    ['tone','返回高频截止',' Hz',50],['width','立体声宽度','%',.01]
  ]){
    const input=document.createElement('input'),label=document.createElement('label'),output=document.createElement('output')
    input.type='range';input.dataset.spatial=key;[input.min,input.max]=spatialRanges[key];input.step=step
    label.append(title,input,output)
    const group=key==='amount'?root.querySelector('[data-amount]'):advanced.querySelector('div')
    group.append(label)
    fields[key]={input,output,unit}
    input.oninput=()=>{change({...read(),[key]:Number(input.value)});refresh()}
    input.onchange=save
  }
  function refresh(formal=root.dataset.formal==='true'){
    const s=read()
    root.dataset.formal=String(formal)
    const holder=formal?advanced:root
    if(select.parentElement.parentElement!==holder)holder.insertBefore(select.parentElement,formal?advanced.querySelector('div'):root.firstChild)
    select.options[0].disabled=formal
    select.value=s?.mode??'legacy'
    root.querySelector('[data-amount]').hidden=!s||s.mode==='off'
    advanced.hidden=!formal && (!s||s.mode==='off')
    if(!s)return
    for(const [key,{input,output,unit}] of Object.entries(fields)){
      input.value=s[key];output.value=Number((s[key]*(unit==='%'?100:1)).toFixed(2))+unit
    }
  }
  select.onchange=()=>{
    const mode=select.value,previous=read()
    change(Object.hasOwn(spaces,mode)?spatialSettings({mode,amount:previous?.amount}):undefined)
    refresh();save()
  }
  return refresh
}
