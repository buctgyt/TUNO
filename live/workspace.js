import {decorateWorkspace} from './studio-design.js'
import markup from './workspace.html?raw'
import './workspace.css'
import { createDemo } from './guided-demo.js'
const $ = (id) => document.getElementById(id)
const pages = {
  home:'首页', live:'实时测试音高', solo:'清唱 / 外部伴奏', file:'使用本地音乐',
  external:'跟着伴奏唱', tools:'其他功能', sessions:'我的录音', library:'音乐库',
  advanced:'双路输入诊断', system:'回环输入诊断', demo:'体验演示',
}
const singing = ['solo','file','external']
const practiceViews = [...singing,'library','advanced']

export function bindWorkspace({studio, changeInput, stopMonitor}) {
  const main = document.querySelector('main.shell')
  main.insertAdjacentHTML('beforebegin', markup)
  if (window.tunoDesktop?.studio?.about) {
    const panel = $('about-tuno')
    panel.hidden = false
    panel.ontoggle = async () => {
      if (!panel.open) return
      try {
        const info = await window.tunoDesktop.studio.about()
        $('about-build').textContent = `TUNO ${info.version} · Windows Desktop · ${info.channel}`
        const date = info.builtAt ? new Date(info.builtAt).toLocaleString('zh-CN', {hour12:false}) : '未知'
        $('about-source').textContent = `提交 ${info.commit?.slice(0,12) ?? '未记录'} · 构建时间 ${date}`
      } catch {
        $('about-build').textContent = '无法读取构建信息'
        $('about-source').textContent = ''
      }
    }
  }
  const nav = document.createElement('nav')
  nav.className = 'workspace-nav'
  nav.setAttribute('aria-label','页面导航')
  nav.innerHTML = `<button data-go="home"><span data-icon="home"></span>练唱</button>
    <button data-go="sessions"><span data-icon="wave"></span>我的录音</button>
    <button data-go="library"><span data-icon="music"></span>音乐库</button>`
  $('workspace').insertAdjacentHTML('afterbegin','<button id="nav-back">← 返回</button>')
  document.querySelector('.header-inner .local').before(nav)
  nav.insertAdjacentHTML('afterend','<button id="studio-settings" aria-label="设置与帮助" title="设置与帮助"><span data-icon="settings"></span></button>')
  decorateWorkspace()
  const notice = document.createElement('p')
  notice.id = 'workspace-status'
  notice.setAttribute('role','status')
  $('workspace').prepend(notice)
  const source = $('input-source'), mic = $('devices').parentElement
  const micAnchor = document.createComment('麦克风选择')
  mic.before(micAnchor)
  source.parentElement.hidden = true
  $('pitch-settings').append($('sensitivity').parentElement)
  const player = $('saved-sessions').closest('.studio-panel')
  $('practice').prepend($('studio'))
  const demo = createDemo(), history = []
  let current = null
  function navigate(next, back = false, takeId) {
    if (next === 'sessions' && current === next && !$('archive-player').hidden) {
      studio.backToRecordings()
      return
    }
    if (!(next in pages) || current === next) return
    if (($('studio').dataset.phase || 'idle') !== 'idle' || $('music-import').disabled) {
      notice.textContent = '请先完成当前操作，或试听后选择保存或放弃。'
      return
    }
    notice.textContent = ''
    if (current === 'demo') demo.close()
    if (current === 'sessions') studio.closeReplay()
    if (practiceViews.includes(current)) changeInput('microphone')
    if (current === 'live' || current === 'system') stopMonitor()
    const returnToHelp = back && next === 'tools' && ['advanced','demo'].includes(current)
    if (back) history.pop()
    else if (current && next !== 'home') history.push(current)
    if (next === 'home') history.length = 0
    if (history.length > 32) history.shift()
    current = next
    const practice = practiceViews.includes(next)
    const live = next === 'live' || next === 'system'
    document.body.dataset.page = practice ? 'practice' : live ? 'live' : next
    document.body.dataset.route = next
    const group = ['sessions','library'].includes(next) ? next : next === 'tools' ? null : 'home'
    for (const item of nav.children) {
      if (item.dataset.go === group) item.setAttribute('aria-current','page')
      else item.removeAttribute('aria-current')
    }
    $('nav-back').hidden = history.length <= 1 && next !== 'sessions'
    $('nav-back').disabled = history.length === 0
    for (const name of ['home','tools','sessions','demo']) $(name+'-page').hidden = next !== name
    main.hidden = !practice && !live
    if (practice) {
      $('practice').append(player)
      $('step-mic').append(mic)
      changeInput('practice')
      studio.setMode(['file','library'].includes(next) ? 'file' : next === 'solo' ? 'solo' : 'external')
      $('file-config').hidden = !['file','library','advanced'].includes(next)
      document.querySelector('.melody-import').open = false
      document.querySelector('main h1').textContent = pages[next]
      $('singing-instrument').hidden = !singing.includes(next)
      $('sing-system').parentElement.hidden = next !== 'external'
      $('sing-headphones').hidden = next !== 'external'
      $('studio-status').textContent = ''
    } else {
      micAnchor.after(mic)
      if (live) {
        changeInput(next === 'system' ? 'system' : 'microphone')
        document.querySelector('main h1').textContent = pages[next]
      } else source.value = ''
      if (next === 'sessions') $('archive-player').append(player)
      if (next === 'sessions' || next === 'tools' || next === 'home') {
        void studio.archive().then(() => {
          if (current === 'sessions' && takeId) studio.openRecent(takeId)
          if (current === 'home' && !$('draft-recovery').hidden)
            notice.textContent = '有未保存的录音，可到「其他功能」试听或清理。'
        }).catch(e => { notice.textContent = e.message })
      }
      if (next === 'demo') demo.open()
    }
    if (returnToHelp) $('help-page').showModal()
    document.title = pages[next] + ' · TUNO'
    window.scrollTo(0,0)
  }
  $('nav-back').onclick = () => {
    if (current === 'sessions' && !$('archive-player').hidden) {
      studio.backToRecordings()
    } else navigate(history.at(-1) || 'home', true)
  }
  for (const b of document.querySelectorAll('[data-go]')) b.onclick = () => {
    if (b.closest('#help-page')) $('help-page').close()
    navigate(b.dataset.go)
  }
  $('recent-takes').onclick = event => {
    const row = event.target.closest('button')
    if (!row) return
    navigate('sessions', false, row.dataset.take)
  }
  $('check-loopback').onclick = () => navigate('system')
  $('studio-settings').onclick = $('open-help').onclick = () => $('help-page').showModal()
  document.addEventListener('use-backing', () => { if (current === 'library') navigate('file') })
  $('close-help').onclick = () => $('help-page').close()
  // Use the same stop action as the web monitor before returning home.
  $('stop').addEventListener('click', () => { if (current === 'live') navigate('home') })
  navigate('home')
  return {inputChanged(value) { navigate(value === 'practice' ? 'advanced' : value === 'system' ? 'system' : 'live') }}
}
