import options from './appearance-options.json'
const labels = {theme:'界面主题', accent:'强调色', density:'布局密度', curves:'曲线配色'}

export async function bindAppearance(api, root) {
  const system = matchMedia('(prefers-color-scheme: dark)')
  let saved
  const storageKey = 'tuno.appearance'
  try {
    saved = api ? await api.appearance() : JSON.parse(localStorage.getItem(storageKey))
  } catch { /* First use or storage unavailable. */ }
  const prefs = {}
  const status = document.createElement('small')
  status.setAttribute('role','status')
  const apply = () => {
    Object.assign(document.documentElement.dataset,prefs,{
      theme:prefs.theme === 'system' ? (system.matches ? 'dark' : 'light') : prefs.theme,
    })
    document.dispatchEvent(new Event('appearance-change'))
  }
  for (const [key,choices] of Object.entries(options)) {
    prefs[key] = Object.hasOwn(choices,saved?.[key]) ? saved[key] : Object.keys(choices)[0]
    const label = document.createElement('label')
    label.textContent = labels[key]
    const select = document.createElement('select')
    select.id = 'appearance-' + key
    for (const [value,title] of Object.entries(choices)) select.add(new Option(title,value))
    select.value = prefs[key]
    select.onchange = async () => {
      prefs[key] = select.value
      apply()
      try {
        if (api) await api.saveAppearance({...prefs})
        else localStorage.setItem(storageKey,JSON.stringify(prefs))
        status.textContent = '已保存到本机'
      } catch { status.textContent = '外观已应用，本机设置保存失败' }
    }
    label.append(select)
    root.append(label)
  }
  const sample = document.createElement('div')
  sample.className='curve-key'
  sample.innerHTML='<span>我的演唱</span><span>原唱参考</span><span>目标音符</span>'
  root.append(sample,status)
  apply()
  system.addEventListener('change', () => { if (prefs.theme === 'system') apply() })
}
