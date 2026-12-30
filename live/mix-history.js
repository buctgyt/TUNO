import {hybridSettings} from './audio/hybrid-settings.mjs'

// Estimate the combined dry level from the same paired windows as smart mix.
// Only attenuate A. Never write preview compensation into a recipe or boost either side.
export function previewBefore({before, gap}, current) {
  const level = s => s.master * Math.hypot(s.system * 10 ** (gap / 20),
    s.microphone * 10 ** ((s.inputDb ?? 0) / 20))
  const a = level(before), b = level(current)
  return {...before, offsetMs:current.offsetMs, master:before.master * (a > b && b > 0 ? b/a : 1)}
}

export function mixHistory(root, {read, restore, settings, preview, comparison = null}) {
  root.innerHTML = `<div role="group" aria-label="智能混音对比">
    <button type="button" data-before>A 混音前</button><button type="button" data-after>B 当前</button>
    </div><div><button type="button" data-undo>撤销</button><button type="button" data-reset>恢复初始</button></div>
    <small aria-live="polite"></small>`
  const [a,b,undo,reset] = root.querySelectorAll('button')
  const note = root.querySelector('small')
  const snapshot = () => structuredClone({value:read(), comparison})
  const initial = snapshot(), stack = []
  let last = initial, audition = false, solo = false
  function paint() {
    a.disabled = b.disabled = !comparison
    a.setAttribute('aria-pressed', String(audition))
    b.setAttribute('aria-pressed', String(!!comparison && !audition && !solo))
    undo.disabled = !stack.length
    reset.disabled = JSON.stringify(initial) === JSON.stringify(last)
    note.textContent = audition ? 'A 仅供试听，音量过高时会按估算值调低。保存和导出使用 B。' : ''
  }
  function listen(before) {
    solo = false
    audition = before
    paint()
    preview(before ? previewBefore(comparison, settings()) : settings())
  }
  function commit() {
    const next = snapshot()
    if (JSON.stringify(last) === JSON.stringify(next)) return
    stack.push(last)
    if (stack.length > 30) stack.shift()
    last = next
    paint()
  }
  function apply(entry) {
    comparison = structuredClone(entry.comparison)
    audition = false
    restore(structuredClone(entry.value))
    paint()
  }
  a.onclick = () => listen(true)
  b.onclick = () => listen(false)
  undo.onclick = () => {last = stack.pop();apply(last)}
  reset.onclick = () => {apply(initial);commit()}
  paint()
  return {
    commit,
    editing(isSolo=false) {
      if (audition || solo!==isSolo) {audition = false;solo = isSolo;paint()}
    },
    recommend(result) {
      const before = structuredClone(settings())
      // Running the same suggestion twice should not replace A with a copy of B.
      const next = hybridSettings('natural2',before.offsetMs,{master:before.master,...result.edit})
      if (comparison && comparison.center===result.delta && !before.spatial &&
          Object.entries(next).every(([key,value])=>before[key]===value)) return
      comparison = {before, center:result.delta, gap:result.overlapBackingMinusVocalDb}
    },
    get comparison() {return comparison},
    get center() {return comparison?.center}
  }
}
