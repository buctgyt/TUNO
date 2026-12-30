import { soundcheck } from './audio/soundcheck.js'
import { MIC_PITCH_VERSION } from './audio/microphone-frame.js'
import { bindStems } from './stems.js'
import { openMixReview } from './mix-review.js'
import { WINDOW, HOP, BLOCK } from './audio/pitch.js'
import { defaults } from '../src/audio/pitch/mpm.js'
import { createTake } from './recording.js'
import { bindSessionPlayer } from './session-player.js'
import { fillMixStyles } from './spatial-controls.js'

export function createStudio(api, practice) {
  const $ = (id) => document.getElementById(id)
  const player = $('library-player'),
    music = $('music-choice'),
    sessions = $('saved-sessions'),
    mode = $('record-source')
  let instrumentalId = null
  const stems = bindStems($('library-stems'),api,'music',null,(id) => {
    if (phase !== 'idle' || selected()?.id !== id) return
    instrumentalId = id
    practice().reference(null)
    fileSource()
    say('已选择分离伴奏，原唱参考将随录音保存')
    document.dispatchEvent(new Event('use-backing'))
  })
  $('library-stems').addEventListener('stem-source-change', () => {
    if (instrumentalId) $('use-original').click()
  })
  $('use-original').onclick = () => {
    instrumentalId = null
    practice().reference(null)
    fileSource()
  }
  const replay = bindSessionPlayer(api, () => player.pause())
  let catalog = { music: [], sessions: [] },
    prefix = '',
    phase = 'idle',
    take = null,
    cancelled = false,
    entered = false
  let libraryBusy = false, draft = null, interruptedLane = ''
  let check = null
  let closeMix, previewRevision = null
  const review = $('draft-review')
  const dialog=document.createElement('dialog')
  dialog.id='recording-dialog'
  dialog.setAttribute('aria-labelledby','recording-question')
  dialog.setAttribute('aria-describedby','recording-detail')
  dialog.innerHTML=`<form method="dialog">
    <h2 id="recording-question"></h2><p id="recording-detail"></p>
    <input id="rename-title" aria-label="录音名称" maxlength="240" required pattern=".*\\S.*" autocomplete="off">
    <div><button value="cancel" formnovalidate>取消</button>
    <button id="recording-confirm" value="confirm"></button></div>
    </form>`
  document.body.append(dialog)
  function recordingPrompt(record,kind) {
    const rename=kind==='rename', discard=kind==='discard'
    const input=$('rename-title'), confirm=$('recording-confirm'), cancel=dialog.querySelector('button')
    const name=discard?$('draft-name').value.trim()||record.song:record.song
    const seconds=record.mix?record.mix.frames/record.mix.rate:record.duration
    $('recording-question').textContent=rename?'重命名录音':discard?'放弃这次录音？':'删除这条录音？'
    $('recording-detail').textContent='《'+name+'》 · '+seconds.toFixed(1)+' 秒'+
      (rename?'':discard?'。未保存的录音和调整将永久删除。':'。录音、分轨和分析结果将永久删除。')
    input.hidden=input.disabled=!rename
    input.value=name
    input.onkeydown=event=>{
      if(event.key==='Enter'&&!event.isComposing){event.preventDefault();confirm.click()}
    }
    confirm.textContent=rename?'保存名称':discard?'确认放弃':'确认删除'
    confirm.className=rename?'primary':'danger'
    cancel.textContent=discard?'保留录音':'取消'
    dialog.returnValue=''
    dialog.showModal()
    if(rename){input.focus();input.select()}else cancel.focus()
    return new Promise(resolve=>dialog.addEventListener('close',()=>{
      resolve(dialog.returnValue==='confirm'?(rename?input.value.trim():true):false)
    },{once:true}))
  }
  const say = (message) => {
    $('studio-status').classList.remove('check-result')
    $('studio-status').textContent = message
    if (['sessions','tools'].includes(document.body.dataset.page))
      $('workspace-status').textContent = message
  }
  const selected = () => catalog.music.find((m) => m.id === music.value)
  const fileMode = () => mode.value === 'file'
  function bindWavExport(root, type) {
    root.innerHTML='<label>混音风格 <select></select></label> <button type="button">导出伴奏＋人声</button> <span role="status"></span>'
    const preset=root.querySelector('select')
    fillMixStyles(preset)
    preset.value='space-natural'
    if(type==='draft')preset.parentElement.hidden=true
    if(type==='session') $('recording-style').append(preset.parentElement)
    const status=root.querySelector('[role=status]')
    const button=root.querySelector('button')
    button.onclick=async()=>{
      const isDraft=type==='draft'
      if ((isDraft && closeMix?.analyzing) || button.disabled || libraryBusy || phase!==(isDraft?'review':'idle')) return
      const id=isDraft?draft.id:sessions.value
      libraryBusy=true
      controls()
      button.disabled=true
      if(isDraft) review.inert=true
      status.textContent='正在准备导出…'
      try {
        const saved=await api.exportMix(type,id,isDraft?closeMix.settings.preset:preset.value,
          isDraft?{...closeMix.settings}:replay.mixEdits())
        status.textContent=saved?'已导出到 '+saved:''
      } catch(e) { status.textContent=e.message }
      finally { button.disabled=false;libraryBusy=false;if(isDraft) review.inert=false;controls() }
    }
  }
  bindWavExport($('draft-wav-export'),'draft')
  bindWavExport($('saved-wav-export'),'session')
  const reference = {
    name: '文件伴奏',
    async acquire() {
      if (!selected()) throw Error('请先导入并选择参考音频')
      if (player.readyState < 2)
        await new Promise((resolve, reject) => {
          const controller = new AbortController()
          const done = (error) => {
            clearTimeout(timer)
            controller.abort()
            error ? reject(error) : resolve()
          }
          const timer = setTimeout(() => done(Error('文件解码超时')), 6000)
          player.addEventListener('loadeddata', () => done(), {
            signal: controller.signal,
          })
          player.addEventListener('error', () => done(Error('文件无法解码')), {
            signal: controller.signal,
          })
        })
      const stream = player.captureStream()
      if (!stream.getAudioTracks().length) throw Error('文件没有可播放的音轨')
      return stream
    },
  }
  function controls() {
    const busy = phase !== 'idle' || libraryBusy
    for (const id of [
      'use-original',
      'music-import',
      'music-song',
      'music-kind',
      'music-choice',
      'record-source',
      'mic-offset',
      'sensitivity',
      'devices',
      'input-source',
      'saved-sessions',
    ])
      $(id).disabled = busy
    for (const id of ['music-save', 'music-delete'])
      $(id).disabled = busy || !selected()
    $('take-start').disabled = busy || (fileMode() && !selected())
    const checking = phase === 'checking'
    $('check-level').hidden = (!checking && busy) || document.body.dataset.route === 'advanced'
    $('check-level').textContent = checking ? '取消试唱' : '试唱测电平 · 6 秒'
    $('check-meter').hidden = !checking
    $('take-start').hidden = phase !== 'idle'
    $('take-start').textContent = '开始演唱'
    $('take-end').hidden = !['arming','recording','paused'].includes(phase)
    $('take-end').disabled = $('take-end').hidden
    $('take-pause').hidden = !['recording','paused'].includes(phase)
    $('take-pause').textContent = phase === 'paused' ? '继续演唱' : '暂停'
    $('draft-discard').disabled = phase !== 'review' || !!closeMix?.analyzing
    $('draft-wav-export').querySelector('button').disabled = libraryBusy || !!closeMix?.analyzing
    $('draft-save').disabled = phase !== 'review' || (draft?.output === 'recording.wav' && !previewRevision)
    $('session-export').disabled = $('session-delete').disabled =
      busy || !sessions.value
    $('session-player').inert = busy
    $('saved-actions').hidden =
      busy || !sessions.value || document.body.dataset.page !== 'practice'
    $('library-stems').inert = busy
    if (busy) stems.pause()
    player.controls = !busy
    $('take-clock').hidden = !['recording','paused'].includes(phase)
    $('studio').dataset.phase = phase
  }
  function fileSource() {
    player.pause()
    const m = selected()
    const separated = fileMode() && m?.kind === 'Original' && instrumentalId === m.id
    $('use-original').hidden = !separated
    stems.open(fileMode() && m?.kind === 'Original' ? m : null, prefix)
    if (fileMode() && m) {
      const url = prefix + 'music/' + m.id + (separated ? '/instrumental' : '/audio')
      if (player.getAttribute('src') !== url) {
        player.src = url
        player.load()
      }
    } else if (player.hasAttribute('src')) {
      player.removeAttribute('src')
      player.load()
    }
    player.hidden = !fileMode() || !m
    practice().reference(fileMode() ? reference : null)
  }
  function fields() {
    const m = selected()
    if (m) {
      $('music-song').value = m.song
      $('music-kind').value = m.kind
    }
  }
  function openSession() {
    const m = catalog.sessions.find((m) => m.id === sessions.value)
    const savedExport=$('saved-wav-export')
    savedExport.hidden=!(m?.mode==='external' && m.tracks.system?.samples && m.tracks.microphone?.samples &&
      (m.internalStems || (m.tracks.system.wav && m.tracks.microphone.wav)))
    savedExport.querySelector('[role=status]').textContent=''
    if (m) {
      player.pause()
      if(document.body.dataset.route==='sessions') {
        $('archive-list').hidden=true
        $('archive-player').hidden=false
        $('archive-song').textContent=m.song
        $('archive-date').textContent=recordedAt(m)
        $('nav-back').textContent='← 我的录音'
        $('archive-song').focus({preventScroll:true})
        window.scrollTo(0,0)
      }
      replay.open(m, prefix)
    } else replay.clear()
    controls()
  }
  function recordedAt(m) {
    return new Date(m.created).toLocaleString('zh-CN',{
      year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false,
    })
  }
  function closeArchive() {
    replay.clear()
    sessions.value=''
    $('archive-list').hidden=false
    $('archive-player').hidden=true
    $('nav-back').textContent='← 返回'
    controls()
  }
  function renderLibrary() {
    const list = $('library-songs')
    list.replaceChildren()
    $('archive-count').textContent=catalog.sessions.length+' 条'
    if (document.body.dataset.route !== 'library') return
    if (!catalog.music.length) list.textContent = '音乐库还是空的。选择类型，导入第一首歌。'
    for (const item of catalog.music) {
      const row = document.createElement('button')
      const title = document.createElement('strong'), kind = document.createElement('span'), state = document.createElement('small')
      title.textContent = item.song
      kind.textContent = {Original:'原版', Instrumental:'伴奏', Other:'其他'}[item.kind] || item.kind
      state.textContent = item.kind === 'Original' ? '读取分离状态…' : '可播放'
      row.append(title,kind,state)
      row.setAttribute('aria-pressed', String(item.id === music.value))
      row.onclick = () => {
        if (phase !== 'idle' || libraryBusy) return
        music.value = item.id
        music.onchange()
        for (const other of list.children) other.setAttribute('aria-pressed',String(other === row))
      }
      list.append(row)
      if (item.kind === 'Original') {
        const labels = {idle:'待提取人声',ready:'已分离',running:'正在分离',error:'提取失败'}
        api.stemStatus('music',item.id).then(s => {state.textContent = labels[s.state] || '状态未知'})
          .catch(() => {state.textContent = '状态不可用'})
        row.dataset.musicId = item.id
      }
    }
  }
  document.addEventListener('library-stem-state', e => {
    const row = Array.from($('library-songs').children).find(b => b.dataset.musicId === e.detail.id)
    if (row) row.querySelector('small').textContent = e.detail.label
  })
  function renderCards() {
    const list = $('session-cards')
    if (!list) return
    list.replaceChildren()
    const recent = $('recent-takes')
    recent.replaceChildren()
    $('first-take').hidden = !!catalog.sessions.length
    for (const m of catalog.sessions.slice(0,3)) {
      const item = document.createElement('button')
      item.dataset.take = m.id
      item.innerHTML = '<span aria-hidden="true">▶</span><strong></strong><time></time><small></small>'
      item.querySelector('strong').textContent = m.song
      item.querySelector('time').textContent = recordedAt(m)
      const sec = Math.round(m.mix ? m.mix.frames/m.mix.rate : m.duration)
      item.querySelector('small').textContent = Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0')
      recent.append(item)
    }
    if (!catalog.sessions.length) {
      const p = document.createElement('p')
      p.className = 'archive-empty'
      p.textContent =
        '还没有录音。进入练唱工作室，完成第一次录音后即可在这里回听。'
      list.append(p)
    }
    for (const m of catalog.sessions) {
      const card=document.createElement('article')
      card.className='session-tile'
      card.dataset.id=m.id
      card.innerHTML='<button class="recording-row"><strong></strong><time></time><span></span></button><details class="recording-more" name="recording-actions"><summary aria-label="更多操作">⋯</summary><div class="recording-menu"></div></details>'
      const row=card.querySelector('.recording-row'), menu=card.querySelector('details'), actions=card.querySelector('.recording-menu')
      const date=recordedAt(m), seconds=Math.round(m.mix?m.mix.frames/m.mix.rate:m.duration)
      row.querySelector('strong').textContent=m.song
      row.querySelector('time').textContent=date
      row.lastElementChild.textContent=Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0')
      row.setAttribute('aria-label','打开回放 · '+m.song+' · '+date)
      row.onclick=()=>{
        if(phase!=='idle'||libraryBusy)return
        sessions.value=m.id
        openSession()
      }
      const flags=catalog.sessionInfo[m.id], meta=document.createElement('small')
      meta.textContent=[m.status==='complete'?'完整录音':'部分录音',flags.hasMelody?'已关联乐谱':'未关联乐谱',flags.hasReport?'报告已生成':'报告待生成'].join(' · ')
      const rename=document.createElement('button')
      rename.textContent='重命名'
      rename.onclick=action(async()=>{
        menu.open=false
        const title=await recordingPrompt(m,'rename')
        if(!title||title===m.song)return
        await api.renameSession(m.id,title)
        await refresh()
        say('录音已重命名')
      })
      actions.append(meta,rename)
      for(const [label,id] of [['练习报告','show-report'],['导出录音档案','session-export'],['删除录音','session-delete']]) {
        const b=document.createElement('button')
        b.textContent=label
        b.onclick=()=>{
          if(phase!=='idle'||libraryBusy)return
          menu.open=false
          sessions.value=m.id
          if(id==='show-report')openSession()
          else controls()
          $(id).click()
        }
        actions.append(b)
      }
      if (m.internalStems) {
        const remix=document.createElement('button')
        remix.textContent='重新混音副本'
        remix.onclick=action(async()=>{
          menu.open=false
          replay.clear()
          const copy=await api.remixCopy(m.id)
          list.after(review)
          openDraft(copy)
        })
        actions.append(remix)
      }
      list.append(card)
    }
  }
  document.addEventListener('session-metadata', (e) => {
    const m = catalog.sessionInfo?.[e.detail.id]
    if (m) {
      Object.assign(m, e.detail)
      renderCards()
    }
  })
  document.addEventListener('pointerdown', e => {
    const menu=document.querySelector('.recording-more[open]')
    if(menu && !menu.contains(e.target))menu.open=false
  })
  document.addEventListener('keydown', e => {
    const menu=e.key==='Escape' && document.querySelector('.recording-more[open]')
    if(menu) {
      menu.open=false
      menu.querySelector('summary').focus()
    }
  })
  async function refresh(musicId = music.value, sessionId = sessions.value) {
    catalog = await api.list()
    prefix = catalog.prefix
    music.replaceChildren(
      new Option('选择参考音频', ''),
      ...catalog.music.map(
        (m) => new Option(m.song + ' · ' + ({Original:'原版', Instrumental:'伴奏', Other:'其他'}[m.kind] || m.kind), m.id),
      ),
    )
    music.value = musicId
    renderLibrary()
    $('song-names').replaceChildren(
      ...[...new Set(catalog.music.map((m) => m.song))].map(
        (s) => new Option(s, s),
      ),
    )
    sessions.replaceChildren(
      new Option('选择一次练习', ''),
      ...catalog.sessions.map(
        (m) =>
          new Option(
            m.song +
              ' · ' +
              new Date(m.created).toLocaleString() +
              ' · ' +
              (m.mix ? m.mix.frames/m.mix.rate : m.duration).toFixed(1) +
              ' 秒' +
              (m.status === 'partial' ? ' · 部分录音' : ''),
            m.id,
          ),
      ),
    )
    sessions.value = sessionId
    stems.open(fileMode() && selected()?.kind === 'Original' ? selected() : null,prefix)
    renderCards()
    const recovery = $('recovery-list')
    if (recovery) {
      recovery.replaceChildren()
      for (const item of catalog.drafts || []) {
        const button = document.createElement('button')
        button.textContent = item.song + ' · ' + new Date(item.created).toLocaleString() + ' · 试听与处理'
        button.onclick = () => {
          if (phase !== 'idle') return
          $('draft-recovery').append(review)
          openDraft(item)
        }
        recovery.append(button)
      }
      $('draft-recovery').hidden = !catalog.drafts?.length
    }
    if (catalog.warnings.length)
      say('有本地项目需要检查：' + catalog.warnings.join('；'))
    controls()
  }
  function action(fn, lockLibrary = true) {
    return async () => {
      if (phase !== 'idle' || libraryBusy) return
      if (lockLibrary) {
        libraryBusy = true
        controls()
      }
      try {
        await fn()
      } catch (e) {
        say(e.message)
      } finally {
        if (lockLibrary) {
          libraryBusy = false
          controls()
        }
      }
    }
  }
  mode.onchange = () => {
    if (phase === 'idle') {
      replay.stop()
      fileSource()
      controls()
    }
  }
  music.onchange = () => {
    if (phase !== 'idle') return
    replay.stop()
    instrumentalId = null
    if (selected()) mode.value = 'file'
    practice().reference(null)
    fields()
    fileSource()
    controls()
  }
  $('music-import').onclick = action(async () => {
    const name = $('music-song').value.trim()
    const result = await api.import(
      document.body.dataset.route === 'file' ? '' : name,
      $('music-kind').value,
    )
    if (result.length) {
      await refresh(result[0].id)
      music.onchange()
      say('已导入 ' + result.length + ' 个本地文件')
    }
  })
  $('music-save').onclick = action(async () => {
    await api.edit(music.value, $('music-song').value, $('music-kind').value)
    await refresh()
    fileSource()
    say('歌曲归属与类型已保存')
  })
  $('music-delete').onclick = action(async () => {
    const m = selected()
    if (
      !m ||
      !confirm(
        '从曲库删除「' + m.filename + '」？已有录音 会保留参考音频。',
      )
    )
      return
    practice().reference(null)
    player.pause()
    player.removeAttribute('src')
    player.load()
    await api.remove('music', m.id)
    await refresh('')
    fileSource()
    say('曲库条目已删除')
  })
  sessions.onchange = openSession
  $('session-export').onclick = action(async () => {
    const dest = await api.export(sessions.value)
    if (dest) say('已导出到 ' + dest)
  })
  $('session-delete').onclick = action(async () => {
    const m=catalog.sessions.find(item=>item.id===sessions.value)
    if (!m || !await recordingPrompt(m,'delete')) return
    replay.clear()
    await api.remove('session', m.id)
    await refresh(music.value, '')
    say('录音已删除')
  })
  async function end(reason = 'complete') {
    if (phase === 'arming') {
      cancelled = true
      practice().stop()
      say('正在取消录音…')
      return
    }
    if (!['recording','paused'].includes(phase)) return
    phase = 'saving'
    controls()
    const writer = take
    take = null
    practice().record(false)
    player.pause()
    practice().stop()
    say('正在准备试听…')
    try {
      const m = await writer.finish(reason === 'complete' && interruptedLane ? interruptedLane : reason)
      $('saved-actions').before(review)
      openDraft(m)
    } catch (e) {
      phase = 'idle'
      say('请在其他功能中检查未保存的录音 · ' + e.message)
      controls()
    }
  }
  function openDraft(m) {
    draft = m
    phase = 'review'
    $('draft-name').value=m.song
    $('draft-name').placeholder=m.song
    $('draft-progress').hidden=true
    $('draft-duration').textContent = '录制 ' + m.duration.toFixed(1) + ' 秒' +
      (m.status === 'partial' ? ' · 部分录音：' + m.reason : '')
    const tracks = $('draft-tracks')
    closeMix?.()
    closeMix = null
    previewRevision = null
    $('draft-wav-export').hidden=!(m.mode==='external' && m.output==='recording.wav' && m.tracks.system?.samples && m.tracks.microphone?.samples)
    $('draft-wav-export').querySelector('[role=status]').textContent=''
    tracks.replaceChildren()
    if (m.output === 'recording.wav') {
      closeMix = openMixReview(tracks,api,m,prefix,mix=>{
        previewRevision = mix?.revision
        controls()
      })
    } else for (const [key, label] of [['microphone','我的演唱'], ['system','电脑播放的声音'], ['reference','参考音乐']]) {
      if (key === 'reference' ? !m.reference : !m.tracks[key]?.wav) continue
      const group = document.createElement('label'), audio = document.createElement('audio')
      group.textContent = label
      audio.controls = true
      audio.preload = 'metadata'
      audio.src = prefix + 'draft/' + m.id + '/' + key
      if (key === 'reference') audio.onloadedmetadata = () => { audio.currentTime = m.referenceSec || 0 }
      group.append(audio)
      tracks.append(group)
    }
    review.hidden = false
    controls()
    say('')
    review.scrollIntoView({block:'nearest'})
  }
  async function resolveDraft(save) {
    if (phase !== 'review' || (save && draft.output === 'recording.wav' && !previewRevision)) return
    if(libraryBusy)return
    const target=draft
    if(!save && !await recordingPrompt(target,'discard'))return
    if(phase!=='review'||draft!==target||libraryBusy)return
    const progress=$('draft-progress')
    const step=message=>{progress.querySelector('span').textContent=message}
    progress.hidden=false
    progress.querySelector('progress').hidden=false
    step(save?'正在生成并检查录音…':'正在放弃录音…')
    phase = 'saving'
    review.inert=true
    controls()
    progress.scrollIntoView({block:'nearest'})
    for (const a of review.querySelectorAll('audio')) a.pause()
    const id = draft.id
    try {
      if(save){
        if(closeMix) previewRevision=(await closeMix.prepare()).revision
        step('正在保存到我的录音…')
        await api.saveDraft(id,previewRevision,$('draft-name').value.trim()||draft.song)
      }else{
        await closeMix?.settle()
        await api.discardDraft(id)
      }
    } catch (e) {
      progress.querySelector('progress').hidden=true
      step((save?'保存失败，草稿已保留，可重试。':'放弃失败。')+e.message)
      phase='review'
      controls()
      say(e.message)
      return
    } finally { review.inert=false }
    for (const a of review.querySelectorAll('audio')) {
      a.removeAttribute('src')
      a.load()
    }
    closeMix?.()
    closeMix=null
    phase = 'idle'
    draft = null
    review.hidden = true
    $('saved-actions').before(review)
    try {
      await refresh(music.value, save ? id : '')
      if (save && entered) openSession()
      say(save ? '已保存到我的录音' : '已放弃本次录音')
    } catch (e) { say(e.message) }
    controls()
  }
  $('draft-save').onclick = () => void resolveDraft(true)
  $('draft-discard').onclick = () => void resolveDraft(false)
  function finishCheck(message) {
    if (!check) return
    clearInterval(check.timer)
    clearTimeout(check.timeout)
    check = null
    practice().stop()
    phase = 'idle'
    controls()
    say(message)
    $('studio-status').classList.add('check-result')
  }
  $('check-level').onclick = async () => {
    if (check) return finishCheck('已取消试唱，未保存音频')
    if (phase !== 'idle' || libraryBusy) return
    const dual = mode.value === 'external'
    const current = check = {}
    phase = 'checking'
    controls()
    replay.stop()
    player.pause()
    const bar = $('check-meter').querySelector('progress')
    const hint = $('check-meter').querySelector('span')
    bar.value = 0
    hint.textContent = '正在连接…'
    say(dual ? '请播放外部伴奏并跟唱。只测电平，不保存录音。' : '请持续唱一个长音。只测麦克风，不保存录音。')
    current.timeout = setTimeout(() => finishCheck('连接超时，请检查设备权限后重试'), 20000)
    try {
      await practice().connectRecording(dual ? 'external' : 'solo')
      if (check !== current) return
      clearTimeout(current.timeout)
      current.meter = soundcheck(dual)
      const start = performance.now()
      hint.textContent = '请开始唱'
      current.timer = setInterval(() => {
        bar.value = (performance.now() - start) / 1000
        const result = current.meter.result()
        hint.textContent = result.micDb === null ? '请持续演唱' : '人声 ' + result.micDb + ' dBFS'
        if (bar.value >= 6) finishCheck(result.message)
      }, 200)
    } catch (error) {
      if (check === current) finishCheck('无法试唱 · ' + error.message)
    }
  }
  $('take-start').onclick = action(async () => {
    if (phase !== 'idle') return
    phase = 'arming'
    cancelled = false
    interruptedLane = ''
    controls()
    replay.clear()
    sessions.value = ''
    say('正在连接录音轨道…')
    let id
    try {
      const devices = await practice().connectRecording(mode.value)
      if (cancelled) throw Error('已取消录音')
      id = await api.begin({
        mode: mode.value,
        refId: music.value,
        backing: fileMode() && selected()?.kind === 'Original' && instrumentalId === music.value ? 'instrumental' : undefined,
        devices,
        parameters: {
          pitch: {
            algorithm: 'Pitchy / MPM',
            algorithmVersion: MIC_PITCH_VERSION,
            window: WINDOW,
            hop: HOP,
            block: BLOCK,
            minHz: defaults.minHz,
            maxHz: defaults.maxHz,
            clarity: Number($('sensitivity').value),
          },
          spectrum: {
            window: 'periodic Hann',
            hopFraction: 0.25,
            bandUnit: 'rounded dBFS',
            bands: 240,
          },
          wav: { channels: mode.value === 'external' ? 2 : 1, bits: 16, encoding: 'PCM little-endian',
            ...(mode.value === 'external' && {rate:48000, temporaryChannels:{microphone:1,system:devices.system.captureChannels}}) },
        },
        offsetMs: Number($('mic-offset').value) || 0,
      })
      if (fileMode() && !cancelled) {
        if (player.ended) player.currentTime = 0
        await player.play()
      }
      if (cancelled) throw Error('已取消录音')
      const startMs = performance.now(),
        referenceSec = fileMode() ? player.currentTime : 0
      await api.anchor(id, {
        wallOriginMs: performance.timeOrigin,
        startMs,
        referenceSec,
      })
      if (cancelled) throw Error('已取消录音')
      take = createTake({
        api,
        id,
        mode: mode.value,
        startMs,
        onError: (e) => void end(e.message),
      })
      phase = 'recording'
      practice().record(true)
      controls()
      say('正在录音')
    } catch (e) {
      phase = 'saving'
      player.pause()
      practice().stop()
      try {
        if (id) await api.finish(id, e.message, true)
        await refresh()
      } finally {
        phase = 'idle'
        controls()
      }
      throw e
    }
  }, false)
  $('take-pause').onclick = async () => {
    if (phase === 'recording') {
      phase = 'paused'
      take.pause(performance.now())
      practice().record(false)
      player.pause()
      say('录音已暂停 · 麦克风仍连接')
    } else if (phase === 'paused') {
      const writer = take
      $('take-pause').disabled = true
      try {
        if (fileMode()) await player.play()
        if (writer !== take || phase !== 'paused') return
        writer.resume(performance.now())
        phase = 'recording'
        practice().record(true)
        say('正在录音')
      } catch (e) { say('无法继续播放 · ' + e.message) }
      finally { $('take-pause').disabled = false }
    }
    controls()
  }
  $('take-end').onclick = () => void end()
  for (const [id, target] of [
    ['saved-report', 'show-report'],
    ['saved-compare', 'show-melody'],
  ]) {
    $(id).onclick = () => {
      $(target).click()
      $('session-player').scrollIntoView({ block: 'start' })
    }
  }
  player.onended = () => void end()
  player.onpause = () => {
    if (phase === 'recording' && !player.ended) void end('参考音频暂停')
  }
  player.onwaiting = () => {
    if (phase === 'recording' && fileMode()) void end('参考音频缓冲中断')
  }
  player.onerror = () => {
    if (player.hasAttribute('src')) {
      say('此文件无法解码，请检查音频格式')
      if (phase === 'recording') void end('参考音频解码失败')
    }
  }
  player.onplay = () => replay.stop()
  return {
    elapsedSeconds(now) { return take?.elapsedSeconds(now) ?? 0 },
    setMode(value) {
      mode.value = value
      mode.onchange()
    },
    async archive() {
      await refresh()
    },
    openRecent(id) {
      if (phase !== 'idle' || libraryBusy) return
      sessions.value = id
      openSession()
    },
    closeReplay:closeArchive,
    backToRecordings() {
      if(phase!=='idle'||libraryBusy)return
      const id=sessions.value
      closeArchive()
      $('session-cards').querySelector('[data-id="'+CSS.escape(id)+'"] .recording-row')?.focus()
    },
    packet(...args) {
      check?.meter?.packet(...args)
      take?.packet(...args)
    },
    disconnected(message, key, otherActive) {
      if (check) return finishCheck('试唱中断 · ' + message)
      if (phase === 'arming') cancelled = true
      if (!['recording','paused'].includes(phase)) return
      if (mode.value === 'external' && otherActive) {
        interruptedLane = (key === 'system' ? '电脑声音' : '麦克风') + '中断 · ' + message
        say(interruptedLane + '。另一路仍连接，可结束并试听。')
      } else void end(message)
    },
    async enter() {
      entered = true
      try {
        await refresh()
        if (entered) fileSource()
      } catch (e) {
        say(e.message)
      }
    },
    leave() {
      finishCheck('已结束试唱')
      entered = false
      stems.open(null, prefix)
      sessions.value = ''
      void end('退出练唱')
      player.pause()
      player.removeAttribute('src')
      player.load()
      replay.clear()
    },
  }
}
