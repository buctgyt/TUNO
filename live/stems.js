import { plotColors } from './plot-colors.js'
import { lowerBound } from './melody/compare.js'

export function bindStems(root, api, type, seek, onBacking) {
  const session = type === 'session'
  root.innerHTML = `<details class="vocal-stems"><summary>原唱人声分离与试听</summary>
    <div class="stem-binding"><label>曲库原版<select></select></label>
    <button data-act="link">关联原版</button><button data-act="unlink">解除手动关联</button></div>
    <div class="actions"><button data-act="start">提取人声</button><button data-act="cancel" hidden>取消提取</button><button data-act="remove">删除共享分轨</button></div>
    <p role="status"></p><progress max="1" hidden></progress>
    <div class="stem-result" hidden><label>试听音轨<select><option value="vocals">Vocals · 人声</option>
      <option value="instrumental">Instrumental · 伴奏</option><option value="original">Original · 原版</option></select></label>
      <button data-act="practice" hidden>使用分离伴奏练唱</button>
      <audio controls preload="metadata"></audio>
      <label class="stem-offset">分轨预览起点（原版秒，仅此预览）<input type="number" step="0.01" value="0"></label>
      <p class="step-help"></p><canvas style="width:100%;height:160px" aria-label="原唱与演唱音高曲线"></canvas>
    </div></details>`
  const q = (s) => root.querySelector(s),
    act = (s) => q('[data-act="' + s + '"]')
  const details = q('details'),
    status = q('[role=status]'),
    result = q('.stem-result'),
    audio = q('audio'),
    source = q('.stem-result select'),
    selection = q('.stem-binding select'),
    offset = q('input'),
    bar = q('progress'),
    canvas = q('canvas'),
    caption = q('.step-help')
  q('.stem-binding').hidden = q('.stem-offset').hidden = !session
  caption.textContent = session
    ? '虚线为原唱参考，实线为麦克风。点击曲线定位，空白处未测到稳定音高。'
    : '曲线显示原唱音高。空白处未测到稳定音高。'
  let item = null,
    prefix = '',
    version = 0,
    revision = 0,
    timer,
    curve = null,
    mic = null,
    time = 0,
    chartLeft = 0,
    sourceId = ''
  function pause() {
    audio.pause()
  }
  function clear() {
    pause()
    audio.removeAttribute('src')
    audio.load()
    result.hidden = true
    curve = null
  }
  function audition() {
    if (item) audio.src = prefix + type + '/' + item.id + '/' + source.value
  }
  act('practice').hidden = !onBacking
  act('practice').onclick = () => { pause(); onBacking?.(item.id) }
  source.onchange = audition
  function draw(position = time, series = mic) {
    time = position
    mic = series
    if (!curve || result.hidden || !details.open || !canvas.clientWidth) return
    const w = canvas.clientWidth,
      h = 160
    if (canvas.width !== w) canvas.width = w
    if (canvas.height !== h) canvas.height = h
    const ctx = canvas.getContext('2d')
    ctx.clearRect(0, 0, w, h)
    const play = session ? time : audio.currentTime
    const start = session ? Number(offset.value) || 0 : 0
    chartLeft = Math.max(0, play - 3)
    const span = 8,
      x = (s) => 36 + ((s - chartLeft) * (w - 40)) / span,
      y = (m) => h - 22 - ((m - 30) * (h - 32)) / 68
    const colors = plotColors(canvas)
    ctx.font = '11px Consolas, monospace'
    for (let m = 36; m <= 96; m += 12) {
      ctx.fillStyle = colors.grid
      ctx.fillRect(34, y(m), w - 34, 1)
      ctx.fillStyle = colors.muted
      ctx.fillText('C' + (m / 12 - 1), 4, y(m) + 3)
    }
    function line(values, index, at, gap, color, octaveSteps) {
      ctx.strokeStyle = color
      ctx.lineWidth = 1.6
      ctx.beginPath()
      let prev = -Infinity
      for (let i = index; i < values.length; i++) {
        const t = at(i),
          v = values[i]
        if (t > chartLeft + span) break
        if (!Number.isFinite(v)) {
          prev = -Infinity
          continue
        }
        if (octaveSteps?.[i] || t - prev > gap) ctx.moveTo(x(t), y(v))
        else ctx.lineTo(x(t), y(v))
        prev = t
      }
      ctx.stroke()
    }
    const interval = curve.hop / curve.rate,
      first = curve.window / 2 / curve.rate - start
    ctx.setLineDash([4,3])
    line(
      curve.pitches,
      Math.max(0, Math.floor((chartLeft - first) / interval)),
      (i) => first + i * interval,
      interval * 1.51,
      colors.reference,
    )
    ctx.setLineDash([])
    if (session && mic) {
      const shift = (mic.offsetMs || 0) / 1000
      line(
        mic.pitches,
        lowerBound(mic.times, chartLeft - shift),
        (i) => mic.times[i] + shift,
        (1.51 * mic.hop) / mic.rate,
        colors.voice,
        mic.octaveSteps,
      )
    }
    ctx.fillStyle = colors.ink
    ctx.fillRect(x(play), 4, 1, h - 24)
    ctx.fillText(chartLeft.toFixed(1) + ' s', 36, h - 3)
    ctx.fillText((chartLeft + span).toFixed(1) + ' s', w - 42, h - 3)
  }
  document.addEventListener('appearance-change', () => draw())
  canvas.onclick = (e) => {
    const t = Math.max(
      0,
      chartLeft + ((e.offsetX - 36) * 8) / (canvas.clientWidth - 40),
    )
    if (session) seek(t)
    else if (audio.readyState) audio.currentTime = Math.min(audio.duration, t)
  }
  offset.oninput = () => draw()
  audio.ontimeupdate = () => {
    if (!session) draw()
  }
  function open(record, base, eager = true) {
    if (item?.id === record?.id && prefix === base && item) return
    clearTimeout(timer)
    version++
    revision++
    clear()
    sourceId = ''
    mic = null
    time = 0
    item = record
    prefix = base
    root.hidden = !record
    status.textContent = ''
    bar.hidden = true
    act('remove').hidden = true
    act('cancel').hidden = true
    act('start').disabled = true
    if (record && eager && details.open) void refresh()
  }
  async function refresh(updateChoices = true) {
    clearTimeout(timer)
    if (!item || !api.stemStatus || !details.open) return
    const stamp = ++revision,
      key = item.id
    try {
      const s = await api.stemStatus(type, key)
      if (stamp !== revision) return
      if (session && updateChoices) {
        const catalog = await api.list()
        if (stamp !== revision) return
        const old = selection.value
        selection.replaceChildren(
          new Option('选择 Original', ''),
          ...catalog.music
            .filter((m) => m.kind === 'Original')
            .map((m) => new Option(m.song + ' · ' + m.filename, m.id)),
        )
        selection.value = old
      }
      if (session) {
        act('unlink').hidden = !s.manual
        act('unlink').disabled = s.state === 'running'
        act('link').disabled = !!s.manual || item.backing === 'instrumental' || s.state === 'running'
      }
      act('start').disabled = ['unlinked', 'running', 'ready'].includes(s.state)
      act('remove').hidden = s.state !== 'ready'
      bar.hidden = s.state !== 'running'
      act('cancel').hidden = s.state !== 'running'
      act('cancel').disabled = false
      bar.value = s.progress || 0
      if (s.state === 'running') timer = setTimeout(() => refresh(false), 650)
      if (type === 'music') document.dispatchEvent(new CustomEvent('library-stem-state', {
        detail:{id:key,label:({idle:'待提取人声',ready:'已分离',running:'正在分离',error:'提取失败'})[s.state] || '状态未知'}
      }))
      const label = s.original ? s.original.song + ' · ' : ''
      status.textContent =
        label +
        {
          unlinked: '请关联一首曲库原版。',
          idle: '点击提取人声，检查本机组件并开始分离。',
          running:
            '正在提取人声和音高：' + Math.round(100 * (s.progress || 0)) + '%',
          error: s.message,
          ready:
            '分轨已保存 · 原唱音高 ' + (s.meta?.pitch.valid ?? 0) + ' 个有效测量点。和声、残留伴奏和混响可能影响参考音高。',
        }[s.state]
      if (s.state !== 'ready') {
        if (curve) clear()
        return
      }
      if (!curve || sourceId !== s.original.id) {
        const track = await api.stemCurve(type, key)
        if (stamp !== revision || !track) return
        curve = track
        sourceId = s.original.id
        offset.value =
          session && item.reference?.id === sourceId
            ? item.referenceSec || 0
            : 0
        audition()
      }
      result.hidden = false
      draw()
    } catch (e) {
      if (stamp === revision) status.textContent = e.message
    }
  }
  details.ontoggle = () => {
    if (details.open) void refresh()
    else {
      pause()
      clearTimeout(timer)
      revision++
    }
  }
  function action(name, fn) {
    act(name).onclick = async () => {
      const v = version,
        key = item?.id
      if (!key) return
      act(name).disabled = true
      try {
        await fn(key)
        if (v === version) {
          await refresh()
          if (['link','unlink','remove'].includes(name))
            root.dispatchEvent(new CustomEvent('stem-source-change',{bubbles:true,detail:{type,key}}))
        }
      } catch (e) {
        if (v === version) status.textContent = e.message
      } finally {
        if (v === version && (name === 'remove' || name === 'unlink'))
          act(name).disabled = false
        if (v === version && name === 'start' && bar.hidden && result.hidden)
          act(name).disabled = false
        if (
          v === version &&
          name === 'link' &&
          act('unlink').hidden &&
          bar.hidden
        )
          act(name).disabled = false
      }
    }
  }
  action('cancel', (key) => api.stemCancel(type,key))
  action('start', (key) => api.stemStart(type, key))
  action('link', (key) => {
    if (!selection.value) throw Error('先选择曲库原版')
    return api.stemBind(key, selection.value)
  })
  action('unlink', (key) => api.stemUnlink(key))
  action('remove', async (key) => {
    if (
      !confirm(
        '删除此原版的共享人声、伴奏及音高数据？关联的练习也将失去这些分轨。',
      )
    )
      return
    clear()
    await api.stemRemove(type, key)
  })
  root.hidden = true
  return { open, refresh, pause, draw }
}
