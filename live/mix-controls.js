import {hybridPresets} from './audio/hybrid-settings.mjs'
import {isSpacePreset} from './audio/spatial-return.mjs'

export const supportsBalance = name => isSpacePreset(name) || Object.hasOwn(hybridPresets, name)

// Keep the louder fader fixed and trim the other. This is a gain ratio,
// not an estimate of the perceived loudness of the processed stems.
export function balancedGains(settings, db) {
  const top = Math.max(settings.microphone, settings.system) || 1
  const low = top * 10 ** (-Math.abs(db) / 20)
  return db >= 0 ? {microphone: top, system: low} : {microphone: low, system: top}
}

export function balanceControl(root, read, change, commit, center = () => null) {
  root.classList.add('voice-balance')
  root.innerHTML = '<label>人声平衡 <output></output><input type="range" min="-36" max="36" step=".5" aria-label="人声与伴奏平衡"></label><div><span>伴奏突出</span><button type="button" hidden>回到推荐</button><span>人声突出</span></div>'
  const slider = root.querySelector('input'), output = root.querySelector('output')
  const reset = root.querySelector('button')
  reset.onclick = () => {change(balancedGains(read(), center()));commit()}
  slider.oninput = () => change(balancedGains(read(), slider.valueAsNumber + (center() ?? 0)))
  slider.onchange = commit
  return () => {
    const {preset, system, microphone} = read()
    root.hidden = !supportsBalance(preset)
    const anchor = center()
    const db = microphone && system ? 20*Math.log10(microphone/system) - (anchor ?? 0) : 0
    reset.hidden = anchor == null || (microphone && system && Math.abs(db)<.25)
    slider.value = microphone && system ? db : Math.sign(microphone-system)*36
    output.value = !microphone && !system ? '双轨静音' : !system ? '伴奏静音' : !microphone ? '人声静音' :
      Math.abs(db)<.25 ? (anchor == null ? '原比例' : '推荐') : (db > 0 ? '人声 +' : '伴奏 +') + Math.abs(db).toFixed(1) + ' dB'
    slider.setAttribute('aria-valuetext', (anchor != null && !reset.hidden ? '相对推荐，' : '') + output.value)
  }
}

export function mixMessage({overlapBackingMinusVocalDb: gap, limited, bleed}) {
  const source = gap === 0 ? '原始双轨电平接近' : (gap > 0 ? '原始伴奏' : '原始人声') + '高约 ' + Math.abs(gap) + ' dB'
  const note = bleed.suspected ? '疑似串音，已限制调整并关闭伴奏避让' :
    limited ? '已限制调整幅度，请试听微调' : '可拖动人声平衡微调'
  return source + '，已应用智能混音。' + note + '。'
}
