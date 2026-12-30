import { createSession } from './audio/session.js'
import { microphoneView } from './audio/vocal-pitch.js'
import { drawChart, SPAN } from './chart.js'
import { microphone, systemAudio, defaultOutput } from './audio/sources.js'
import { createSpectrumPanel } from './spectrum-panel.js'
import { createPractice } from './practice.js'

import {createStudio} from './studio.js'
import studioMarkup from './studio.html?raw'
import './studio.css'
import {bindWorkspace} from './workspace.js'
import './instrument.css'
import './studio-design.css'
import {bindAppearance} from './appearance.js'

const el = (id) => document.getElementById(id)
const sourceSelect = el('input-source')
const spectrumPanel = createSpectrumPanel(el('spectrum-panel'))
let input = microphone
let outputKey = null
if (window.tunoDesktop?.windowsLoopback) {
  sourceSelect.options[2].disabled = false
  sourceSelect.options[1].disabled = false
  sourceSelect.options[1].textContent = 'System Audio · 系统声音'
}
const canvas = el('pitch-graph'),
  devices = el('devices'),
  sensitivity = el('sensitivity')
const studioApi=window.tunoDesktop?.studio
if(studioApi)el('practice').insertAdjacentHTML('beforeend',studioMarkup)
const studio=studioApi?createStudio(studioApi,()=>practice):null
const practice = createPractice({spectrum:spectrumPanel, devices, sensitivity, refreshDevices, studio})
const inPractice = () => sourceSelect.value === 'practice'
let session,
  state = 'idle',
  status = '麦克风待连接',
  detail = '',
  rate = 0
let history = [],
  now = 0,
  offset = 0,
  first = null,
  latest = null,
  rms = 0,
  dirty = true,
  lastPacket = 0,
  octaveUntil = 0

function updateControls() {
  document.body.dataset.state = state
  el('start').disabled = ['starting', 'running'].includes(state)
  el('start').querySelector('b').textContent =
    state === 'paused' ? '继续' : '开始'
  el('pause').disabled = state !== 'running'
  el('stop').disabled = !['paused', 'running', 'starting'].includes(state)
  el('status').textContent = status
}
function close(next, message) {
  state = next
  const old = session
  session = null
  old?.close()
  latest = null
  rms = 0
  rate = 0
  spectrumPanel.update(null)
  detail = ''
  octaveUntil = 0
  if (next === 'paused') history.push({ t: now, midi: null })
  else {
    history = []
    now = 0
  }
  status = message
  dirty = true
  updateControls()
}
function errorText(error) {
  if (input === systemAudio) {
    if (['NotAllowedError', 'AbortError'].includes(error.name)) return '系统捕获取消或未获许可，请点击开始重试。'
    return '无法捕获系统音频：' + error.message
  }
  return (
    {
      NotAllowedError: '麦克风授权被拒绝，请在浏览器地址栏允许访问后重试。',
      NotFoundError: '未找到麦克风，请连接输入设备。',
      NotReadableError: '无法打开麦克风，请检查设备占用和系统权限。',
      OverconstrainedError: '所选麦克风不可用，请重新选择。',
    }[error.name] ?? '音频启动失败：' + error.message
  )
}
async function refreshDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) return
  try {
    const list = (await navigator.mediaDevices.enumerateDevices()).filter(
      (d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default',
    )
    const selected = devices.value
    devices.replaceChildren(
      new Option('系统默认麦克风', ''),
      ...list.map(
        (d, i) => new Option(d.label || '麦克风 ' + (i + 1), d.deviceId),
      ),
    )
    if (list.some((d) => d.deviceId === selected)) devices.value = selected
  } catch {
    /* The default input is still available for a permission request. */
  }
}
function packet(data, sampleRate) {
  if (first === null) first = data.start
  now = offset + (data.end - first) / sampleRate
  lastPacket = performance.now()
  if (data.gap) {
    spectrumPanel.update(null)
    latest = null
    history.push({ t: offset + (data.start - first) / sampleRate, midi: null })
  }
  for (const observation of data.results) {
    const frame = microphoneView(observation)
    latest = frame
    history.push({ ...frame, t: offset + (frame.sample - first) / sampleRate })
    if (frame.octaveStep) octaveUntil = now + 0.55
  }
  const cutoff = now - SPAN
  let remove = 0
  while (remove < history.length && history[remove].t < cutoff) remove++
  if (remove) history.splice(0, remove)
  rms = data.rms
  if (data.spectrum) spectrumPanel.update(data.spectrum)
  dirty = true
}
async function start() {
  if (state === 'starting' || state === 'running') return
  const api = input === systemAudio ? 'getDisplayMedia' : 'getUserMedia'
  if (!navigator.mediaDevices?.[api] || !window.AudioContext) {
    close(
      'error',
      '此环境无法采集音频，请使用本机 localhost 或 HTTPS 及支持 Web Audio 的浏览器。',
    )
    return
  }
  offset = now
  first = null
  state = 'starting'
  status = '正在连接' + input.name + '…'
  detail = ''
  updateControls()
  let owner
  try {
    owner = createSession({
      input,
      device: devices.value,
      threshold: Number(sensitivity.value),
      onData: (data, sr) => {
        if (session === owner) packet(data, sr)
      },
      onFail: (message) => {
        if (session === owner) close('error', message)
      },
    })
    session = owner
    const info = await owner.ready
    if (session !== owner || !info) return
    document.body.dataset.capture = info.worklet ? 'worklet' : 'compat'
    state = 'running'
    rate = info.rate
    status = '监听中'
    lastPacket = performance.now()
    dirty = true
    updateControls()
    if (input === microphone) void refreshDevices()
    else {
      outputKey = null
      navigator.mediaDevices.enumerateDevices().then(list => {
        if (session === owner) outputKey = defaultOutput(list)
      }).catch(() => {})
    }
  } catch (error) {
    if (session === owner || !owner) close('error', errorText(error))
  }
}
el('start').onclick = () => inPractice() ? practice.start() : start()
el('pause').onclick = () => inPractice() ? practice.pause() : close('paused', '已暂停 · ' + input.name + '已释放')
el('stop').onclick = () => inPractice() ? practice.stop() : close('idle', '已停止 · ' + input.name + '已释放')
let workspace
function changeInput(value) {
  sourceSelect.value=value
  if (document.body.classList.contains('practice-mode')) practice.leave()
  const dual = inPractice()
  input = sourceSelect.value === 'system' ? systemAudio : microphone
  close('idle', input.name + '待连接')
  devices.parentElement.hidden = input === systemAudio
  el('system-info').hidden = input !== systemAudio
  el('spectrum-panel').hidden = !dual && input !== systemAudio
  document.body.classList.toggle('practice-mode',dual)
  el('practice').hidden = !dual
  const trackPicker = dual ? el('practice-track-picker') : document.querySelector('#spectrum-panel .tracks')
  trackPicker.append(el('track-choices'), el('unpin-track').parentElement)
  document.querySelector('main h1').textContent = dual ? '双路练唱' : '实时音高监测'
  document.querySelector('.mode').textContent = dual ? 'Practice Mode' : '自由监测'
  el('level-label').textContent = input === systemAudio ? '系统输出电平' : '输入电平'
  if (dual) {practice.enter();void studio?.enter()}
  else if (input === microphone) void refreshDevices()
}
sourceSelect.onchange = () => {
  if(!sourceSelect.value)return
  changeInput(sourceSelect.value)
  workspace?.inputChanged(sourceSelect.value)
}
devices.onchange = () => {
  if (inPractice()) return practice.changeMic()
  if (input !== microphone) return
  if (state === 'running' || state === 'starting') {
    close('idle', '切换输入设备')
    void start()
  }
}
sensitivity.onchange = () => inPractice() ? practice.threshold() : session?.setThreshold(Number(sensitivity.value))
navigator.mediaDevices?.addEventListener('devicechange', async () => {
  if (inPractice()) return practice.deviceChange()
  if (input === microphone) return refreshDevices()
  const owner = session
  if (!owner) return
  const list = await navigator.mediaDevices.enumerateDevices().catch(() => [])
  if (session === owner && (!outputKey || outputKey !== defaultOutput(list))) {
    close('paused', '音频设备已变化 · 请确认 Windows 默认输出后继续')
  }
})
document.addEventListener('visibilitychange', () => {
  if (document.hidden && input === microphone && ['running', 'starting'].includes(state))
    close('paused', '页面已暂停 · 麦克风已释放')
})
window.addEventListener('pagehide', () => inPractice() ? practice.stop() : close('idle', '已停止'))
new ResizeObserver(() => {
  dirty = true
}).observe(canvas)
function render() {
  if (inPractice()) {
    practice.paint(performance.now())
    requestAnimationFrame(render)
    return
  }
  if (
    state === 'running' &&
    performance.now() - lastPacket > 600 &&
    status !== '等待音频输入'
  ) {
    latest = null
    rms = 0
    spectrumPanel.update(null)
    history.push({ t: now, midi: null })
    dirty = true
  }
  if (dirty) {
    dirty = false
    const hz = latest?.hz,
      cents = latest?.cents
    el('note').textContent = latest?.note ?? '—'
    el('hz').textContent = hz == null ? '—' : hz.toFixed(1)
    el('cents').textContent =
      cents == null ? '—' : (cents >= 0 ? '+' : '') + cents.toFixed(1)
    el('direction').textContent =
      cents == null
        ? ''
        : Math.abs(cents) < 2
          ? '接近标准音'
          : cents > 0
            ? '偏高 ↑'
            : '偏低 ↓'
    el('needle').hidden = cents == null
    if (cents != null) el('needle').style.left = 50 + cents + '%'
    el('rate').textContent = rate ? rate / 1000 + ' kHz' : ''
    document.querySelector('.meter i').style.width =
      Math.max(0, Math.min(100, (20 * Math.log10(rms || 1e-6) + 65) * 1.6)) +
      '%'
    if (state === 'running') {
      status =
        first === null || performance.now() - lastPacket > 600
          ? '等待音频输入'
          : hz != null
          ? '正在检测音高'
          : rms > 0.002
            ? '监听中 · 无有效音高'
            : '监听中 · 无声'
      detail = hz != null && now < octaveUntil ? '检测到约八度跳变' : ''
      if (latest?.vocal?.octaveAmbiguous) detail = '八度待确认'
      if (latest?.nearestNote && latest.note !== latest.nearestNote)
        detail += ' 音分参照 ' + latest.nearestNote
      if (input === systemAudio && !hz && first !== null && now > 2 && rms < 0.002)
        detail = '请确认播放器使用默认输出。受保护内容可能无法捕获。'
    }
    if (el('status').textContent !== status) el('status').textContent = status
    el('detail').textContent = detail
    drawChart(canvas, history, now)
  }
  spectrumPanel.paint()
  requestAnimationFrame(render)
}
void refreshDevices()
updateControls()
if(studio)workspace=bindWorkspace({api:studioApi,studio,changeInput,stopMonitor:()=>close('idle','监听已停止')})
if (!studio) {
  const settings = document.createElement('details')
  settings.className = 'appearance shell web-appearance'
  settings.innerHTML = '<summary>外观设置</summary><div id="appearance-controls"></div>'
  document.body.append(settings)
}
void bindAppearance(studioApi, el('appearance-controls'))
document.addEventListener('appearance-change', () => { dirty = true })
requestAnimationFrame(render)
