let palettes = new WeakMap()
globalThis.document?.addEventListener('appearance-change', () => { palettes = new WeakMap() })
export function plotColors(canvas) {
  if (!palettes.has(canvas)) {
    const style = canvas.ownerDocument?.defaultView?.getComputedStyle(canvas)
    if (!style) return {muted:"#99a7b4", line:"#3c444d", grid:"#2b323a", voice:"#71e8bd", accent:"#71e8bd", track1:"#81c7ff", track2:"#edc77d"}
    palettes.set(canvas, Object.fromEntries(['muted','line','grid','accent','ink','voice','reference','goal','track1','track2','track3','track4','track5','track6']
      .map(key => [key, style.getPropertyValue('--' + key).trim()])))
  }
  return palettes.get(canvas)
}
