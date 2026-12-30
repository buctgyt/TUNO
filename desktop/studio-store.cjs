const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const validId =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
function id(value) {
  if (typeof value !== 'string' || !validId.test(value))
    throw Error('无效的项目 ID')
  return value
}
const read = async (file) => JSON.parse(await fs.readFile(file, 'utf8'))
async function atomic(file, data) {
  const temp = file + '.tmp'
  await fs.writeFile(temp, JSON.stringify(data, null, 2))
  await fs.rename(temp, file)
}
const kinds = ['Original', 'Instrumental', 'Other']
function tags(song, kind) {
  if (
    !kinds.includes(kind) ||
    typeof song !== 'string' ||
    !song.trim() ||
    song.length > 240
  )
    throw Error('请填写歌名和音频类型')
  return { song: song.trim(), kind }
}
async function snapshot(src,dst) {
  try { await fs.link(src,dst) } catch { await fs.copyFile(src,dst) }
}
const {wavHeader, runMix, verify, exportSettings} = require('./mixdown.cjs')
const {isSpacePreset}=require('../live/audio/spatial-return.mjs')
const {clockObservation,options} = require('./mix-processing.cjs')
function recordingTitle(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 240 || /[\x00-\x1f]/.test(value))
    throw Error('请输入 1 到 240 个字符的录音名称')
  return value.trim()
}
function comparisonData(comparison, offset) {
  if (comparison == null) return null
  const {before, center, gap} = comparison
  if (!Number.isFinite(center) || Math.abs(center)>36 || !Number.isFinite(gap) || Math.abs(gap)>60 ||
      !before || typeof before.preset!=='string' || JSON.stringify(before).length>4096)
    throw Error('混音对比参数无效')
  const {playbackSettings}=require('../live/audio/mix-engine.mjs')
  playbackSettings(before.preset,{},offset)
  const recipe=Object.fromEntries(Object.entries(before).filter(([key,value])=>
    ['preset','spatial','limiter','mixEngineVersion'].includes(key) || Number.isFinite(value)))
  return {center,gap,before:options(recipe,offset)}
}
async function writeAt(file, bytes, position) {
  let total = 0
  while (total < bytes.length) {
    const { bytesWritten } = await file.write(
      bytes,
      total,
      bytes.length - total,
      position + total,
    )
    if (!bytesWritten) throw Error('写入磁盘失败')
    total += bytesWritten
  }
}
async function storeAt(root, { development = false } = {}) {
  const library = path.join(root, 'library'),
    sessions = path.join(root, 'sessions')
  await Promise.all([
    fs.mkdir(library, { recursive: true }),
    fs.mkdir(sessions, { recursive: true }),
  ])
  let active = null
  const folder = (base, key) => path.join(base, id(key))
  const draftDir = key => path.join(sessions, '.draft-' + id(key))
  async function entries(base, file, notices) {
    const list = []
    for (const key of await fs.readdir(base)) {
      if (!validId.test(key)) continue
      try {
        list.push(await read(path.join(base, key, file)))
      } catch (error) {
        notices.push(key + ' · ' + error.message)
      }
    }
    return list.sort((a, b) => b.created - a.created)
  }
  async function seal(dir, m, reason) {
    let duration = 0
    const incomplete = []
    for (const [key, t] of Object.entries(m.tracks)) {
      if (t.firstSample == null) {
        incomplete.push(key)
        continue
      }
      if (t.wav) {
        const file = await fs.open(path.join(dir, key + '.wav'), 'r+')
        try {
          const align = 2 * (t.channels || 1)
          t.samples = Math.max(
            0,
            Math.floor(((await file.stat()).size - 44) / align),
          )
          await file.truncate(44 + t.samples * align)
          await writeAt(file, wavHeader(t.rate, t.samples, t.channels), 0)
          await file.sync()
        } finally {
          await file.close()
        }
      }
      if (!t.samples) incomplete.push(key)
      duration = Math.max(duration, t.startSec + (t.samples || 0) / t.rate)
    }
    m.captureDuration = Math.max(0, duration)
    const mic = m.tracks.microphone
    m.duration = Math.max(
      m.captureDuration,
      (mic.startSec || 0) + mic.samples / mic.rate + m.offsetMs / 1000,
    )
    if (mic.firstSample == null) m.duration = m.captureDuration
    m.status =
      reason === 'complete' && !incomplete.length ? 'complete' : 'partial'
    m.reason = incomplete.length
      ? reason + ' · 无样点 ' + incomplete.join(', ')
      : reason
    await atomic(path.join(dir, 'session.json'), m)
    await fs.rename(dir, dir === path.join(sessions, '.capture-' + m.id)
      ? draftDir(m.id) : folder(sessions, m.id))
    return m
  }
  // A pending directory stays intact if the OS still has a file locked or recovery fails.
  const warnings = []
  for (const name of await fs.readdir(sessions)) {
    if (name.startsWith('.publish-') && validId.test(name.slice(9))) {
      await fs.rm(path.join(sessions,name),{recursive:true,force:true})
      continue
    }
    if (name.startsWith('.draft-') && validId.test(name.slice(7))) {
      const committed=await read(path.join(folder(sessions,name.slice(7)),'session.json')).catch(()=>null)
      if (committed?.mix?.file === 'recording.wav') await fs.rm(path.join(sessions,name),{recursive:true,force:true})
      continue
    }
    if (!/^\.(pending|capture)-/.test(name) || !validId.test(name.slice(9))) continue
    const dir = path.join(sessions, name)
    try {
      const m = await read(path.join(dir, 'session.json'))
      if (m.id !== name.slice(9)) throw Error('清单不匹配')
      await seal(dir, m, '上次退出中断')
    } catch (e) {
      warnings.push(name + ' · ' + e.message)
    }
  }
  const getMusic = (key) => read(path.join(folder(library, key), 'music.json'))
  const getSession = (key) =>
    read(path.join(folder(sessions, key), 'session.json'))
  const mixEditPath=key=>path.join(folder(sessions,key),'playback-mix.json')
  async function readMixEdit(key) {
    try {return await read(mixEditPath(key))} catch(e) {if(e.code!=='ENOENT') throw e}
  }
  const melodyStore = require('./melody-store.cjs').melodyStore(root, {
    id,
    read,
    atomic,
    getSession,
    getMusic,
  })
  const separation = require('./separation/store.cjs').separationStore(root,{id,getMusic,getSession,development})
  const jobs = new Map()
  let reportQueue = Promise.resolve()
  function report(key, allowLegacyWav = false) {
    const dir = folder(sessions, key)
    const jobKey = key + ':' + allowLegacyWav
    if (!jobs.has(jobKey)) {
      const job = reportQueue
        .then(() => require('./vocal-cache.cjs').reportFor(dir, allowLegacyWav))
        .finally(() => jobs.delete(jobKey))
      reportQueue = job.then(
        () => {},
        () => {},
      )
      jobs.set(jobKey, job)
    }
    return jobs.get(jobKey)
  }
  return {
    ...melodyStore,
    separation,
    pitchSeries: (key) =>
      require('./vocal-cache.cjs').runWorker(folder(sessions, key), true),
    report,
    async list() {
      const notices = [...warnings]
      const saved = await entries(sessions, 'session.json', notices)
      const drafts = []
      for (const name of await fs.readdir(sessions)) {
        if (!name.startsWith('.draft-') || !validId.test(name.slice(7))) continue
        try { drafts.push(await read(path.join(sessions, name, 'session.json'))) }
        catch (e) { notices.push(name + ' · ' + e.message) }
      }
      const sessionInfo = {}
      for (const item of saved) {
        if(item.mode==='external') {
          const edit=await readMixEdit(item.id)
          if(edit)item.playbackMix=edit
        }
        const cached = path.join(folder(sessions, item.id), 'vocal-report.json')
        const hasReport = await fs.stat(cached).then(
          (s) => s.size > 0,
          (e) => {
            if (e.code === 'ENOENT') return false
            throw e
          },
        )
        sessionInfo[item.id] = {
          hasReport,
          hasMelody: Boolean(await melodyStore.melodyLink(item.id)),
        }
      }
      return {
        music: await entries(library, 'music.json', notices),
        sessions: saved,
        drafts: drafts.sort((a,b) => b.created - a.created),
        sessionInfo,
        warnings: notices,
      }
    },
    async importFile(file, song, kind) {
      const ext = path.extname(file).toLowerCase()
      if (!['.wav', '.mp3', '.flac'].includes(ext))
        throw Error('支持 WAV、MP3、FLAC')
      const key = randomUUID(),
        dir = path.join(library, '.import-' + key)
      const m = {
        id: key,
        created: Date.now(),
        filename: path.basename(file),
        ext,
        ...tags(song || path.basename(file, ext), kind),
      }
      await fs.mkdir(dir)
      try {
        await fs.copyFile(file, path.join(dir, 'audio' + ext))
        await atomic(path.join(dir, 'music.json'), m)
        await fs.rename(dir, folder(library, key))
      } catch (e) {
        await fs.rm(dir, { recursive: true, force: true })
        throw e
      }
      return m
    },
    async edit(key, song, kind) {
      const m = { ...(await getMusic(key)), ...tags(song, kind) }
      await atomic(path.join(folder(library, key), 'music.json'), m)
    },
    async remove(type, key) {
      if (type === 'session') await Promise.allSettled([jobs.get(key + ':true'), jobs.get(key + ':false')])
      const base =
        type === 'music' ? library : type === 'session' ? sessions : null
      if (!base) throw Error('未知项目类型')
      const originals = await separation.originals(type,key)
      separation.checkIdle(originals)
      const dir = folder(base, key),
        trash = path.join(base, '.removed-' + randomUUID())
      await fs.rename(dir, trash)
      await fs.rm(trash, { recursive: true })
      if (type === 'session') await melodyStore.removeMelodyLink(key)
      await separation.cleanUnused(originals)
    },
    async begin(options) {
      if (active) throw Error('已有进行中的录音')
      const { mode, refId, devices, offsetMs } = options
      if (
        !['solo', 'file', 'external'].includes(mode) ||
        !Number.isFinite(offsetMs) ||
        Math.abs(offsetMs) > 500
      )
        throw Error('录音配置无效')
      const music = mode === 'file' ? await getMusic(refId) : null
      const separated = options.backing === 'instrumental'
      if (separated && (music?.kind !== 'Original' || (await separation.status('music',refId)).state !== 'ready'))
        throw Error('请先提取此原版的人声和伴奏')
      const m = {
        version: 1,
        ...(mode === 'external' && {output:'recording.wav',mixEngineVersion:'2.3'}),
        id: randomUUID(),
        created: Date.now(),
        song: music?.song || (mode === 'solo' ? '清唱' : '其他软件伴奏'),
        reference: separated ? {...music, ext:'.wav', kind:'Instrumental', filename:'Instrumental.wav'} : music,
        ...(separated && {backing:'instrumental'}),
        mode,
        devices,
        parameters: options.parameters ?? null,
        offsetMs,
        tracks: {},
        status: 'recording',
      }
      for (const key of (mode === 'solo' ? ['microphone'] : ['microphone', 'system'])) {
        const rate = devices[key]?.contextRate
        if (m.output && ![1,2].includes(devices[key]?.captureChannels || 1)) throw Error('不支持的录音声道')
        if (!Number.isInteger(rate) || rate < 8000 || rate > 384000)
          throw Error('采样率无效')
        m.tracks[key] = {
          ...(m.output && {channels:key==='system' ? devices[key].captureChannels || 1 : 1}),
          rate,
          wav: key === 'microphone' || mode === 'external',
          firstSample: null,
          samples: 0,
        }
      }
      const dir = path.join(sessions, '.capture-' + m.id)
      await fs.mkdir(dir)
      try {
        await fs.mkdir(path.join(dir, 'analysis'))
        if (music) {
          const src = path.join(folder(library, music.id), 'audio' + music.ext)
          if (separated) {
            const original = path.join(dir,'vocal-source')
            await fs.mkdir(original)
            await snapshot(src,path.join(original,'audio'+music.ext))
            await atomic(path.join(original,'original.json'),music)
          }
          await snapshot(separated ? await separation.media('music',refId,'instrumental') : src,
            path.join(dir,'reference'+m.reference.ext))
        }
        for (const [key, t] of Object.entries(m.tracks))
          if (t.wav)
            await fs.writeFile(
              path.join(dir, key + '.wav'),
              wavHeader(t.rate, 0, t.channels),
            )
        await atomic(path.join(dir, 'session.json'), m)
        active = { dir, m }
        return m.id
      } catch (e) {
        await fs.rm(dir, { recursive: true, force: true })
        throw e
      }
    },
    async anchor(key, info) {
      if (active?.m.id !== id(key)) throw Error('录音会话已结束')
      if (
        ![info.wallOriginMs, info.startMs, info.referenceSec].every(
          Number.isFinite,
        )
      )
        throw Error('时间基准无效')
      Object.assign(active.m, {
        startMs: info.startMs,
        wallOriginMs: info.wallOriginMs,
        referenceSec: info.referenceSec,
      })
      await atomic(path.join(active.dir, 'session.json'), active.m)
    },
    async append(key, lane, b) {
      if (active?.m.id !== id(key) || !['system', 'microphone'].includes(lane))
        throw Error('录音轨道无效')
      const { dir, m } = active,
        t = m.tracks[lane]
      if (!t) throw Error('本次录音没有这一音轨')
      if (
        !Number.isSafeInteger(b.start) ||
        b.start < 0 ||
        !Number.isInteger(b.count) ||
        b.count < 1 ||
        b.count > 384000 ||
        !Number.isFinite(b.startSec) ||
        !Array.isArray(b.rows) ||
        b.rows.length > 2048
      )
        throw Error('采样块无效')
      if (
        t.wav &&
        (!(b.pcm instanceof Uint8Array) || b.pcm.length !== 2 * (t.channels || 1) * b.count)
      )
        throw Error('PCM 长度无效')
      if (t.firstSample == null) {
        t.firstSample = b.start
        t.startSec = b.startSec
        await atomic(path.join(dir, 'session.json'), m)
      }
      const pos = b.start - t.firstSample
      if (pos < t.samples || pos - t.samples > t.rate * 120)
        throw Error('采样时钟不连续，已停止录音')
      const samples = pos + b.count
      if (t.wav) {
        wavHeader(t.rate, samples, t.channels)
        const file = await fs.open(path.join(dir, lane + '.wav'), 'r+')
        try {
          await writeAt(file, b.pcm, 44 + pos * 2 * (t.channels || 1))
        } finally {
          await file.close()
        }
      }
      t.samples = samples
      // Fixed five-second pages allow bounded random access even for long recordings.
      const pages = new Map()
      for (const row of b.rows) {
        if (!Number.isFinite(row.t)) throw Error('分析时刻无效')
        if (m.output) clockObservation(t,row)
        const page = Math.max(0, Math.floor(row.t / 5)),
          lines = pages.get(page) || []
        lines.push(JSON.stringify(row))
        pages.set(page, lines)
      }
      for (const [page, lines] of pages)
        await fs.appendFile(
          path.join(dir, 'analysis', lane + '-' + page + '.jsonl'),
          lines.join('\n') + '\n',
        )
      await atomic(path.join(dir, 'session.json'), m)
    },
    async finish(key, reason, discardEmpty = false) {
      if (active?.m.id !== id(key)) throw Error('录音会话已结束')
      const { dir, m } = active
      try {
        if (
          discardEmpty &&
          Object.values(m.tracks).every((t) => t.firstSample == null)
        ) {
          await fs.rm(dir, { recursive: true })
          return null
        }
        return await seal(dir, m, String(reason).slice(0, 240))
      } finally {
        active = null
      }
    },
    async mixDraft(key, gains, comparison) {
      const dir = draftDir(key)
      const manifest = path.join(dir,'session.json')
      const m = await read(manifest)
      if (m.output !== 'recording.wav') throw Error('此录音无需混音')
      const recipe=gains??require('../live/audio/mix-engine.mjs').reviewSettings(m)
      const anchor=comparisonData(comparison,m.offsetMs)
      // After a failed rerender the old bytes must not be saved with new gain settings.
      delete m.mix
      await atomic(manifest,m)
      m.mix = await runMix(dir,m,recipe)
      if(anchor)m.mix.comparison=anchor
      await atomic(manifest,m)
      return m.mix
    },
    async autoMix(key,type='session'){
      const dir=type==='draft'?draftDir(key):folder(sessions,key)
      const m=await read(path.join(dir,'session.json'))
      if(m.mode!=='external'||!m.tracks.system?.samples||!m.tracks.microphone?.samples)throw Error('需要系统伴奏和人声双轨')
      const {Worker}=require('node:worker_threads')
      return new Promise((resolve,reject)=>{
        const worker=new Worker(require.resolve('./mixdown.cjs'),{workerData:{analyze:true,m,dir:m.internalStems?path.join(dir,'stems'):dir}})
        worker.once('message',resolve);worker.once('error',reject);worker.once('exit',()=>reject(Error('分析线程已退出')))
      })
    },
    async savePlaybackMix(key, edit) {
      const m=await getSession(key)
      if(m.mode!=='external') throw Error('此录音没有双轨')
      const s=exportSettings(edit.style,m.mix?.gains,m.offsetMs,edit)
      const {loopStart,loopEnd,loop}=edit
      if(!Number.isFinite(loopStart)||!Number.isFinite(loopEnd)||loopStart>=loopEnd||typeof loop!=='boolean') throw Error('循环范围无效')
      await atomic(mixEditPath(key),{comparison:comparisonData(edit.comparison,m.offsetMs),...(s.preset.endsWith('2')||isSpacePreset(s.preset)?s:{}),...(s.spatial && {spatial:s.spatial}),...(edit.recorded && {recorded:true}),style:s.preset,microphone:s.microphone,room:s.room,loopStart,loopEnd,loop})
    },
    async previewBlock(key, gains, position, count, type='draft') {
      if(type==='session') {
        const m=await getSession(key), dir=folder(sessions,key)
        if(m.mode!=='external') throw Error('此录音没有双轨')
        return require('./mixdown.cjs').previewBlock(m.internalStems?path.join(dir,'stems'):dir,m,gains,position,count)
      }
      const dir=draftDir(key), m=await read(path.join(dir,'session.json'))
      if(m.output!=='recording.wav') throw Error('此录音没有双路分轨')
      return require('./mixdown.cjs').previewBlock(dir,m,gains,position,count)
    },
    async remixCopy(key) {
      const src=folder(sessions,key), m=await getSession(key)
      if (!m.internalStems || m.mode!=='external') throw Error('此录音没有保留原始分轨')
      const original=key
      m.id=randomUUID()
      const staging=path.join(sessions,'.publish-'+m.id)
      await fs.mkdir(staging)
      try {
        m.remixedFrom=original
        m.created=Date.now()
        delete m.internalStems
        m.previousMixSettings=m.mix.gains
        delete m.mix
        for(const [lane,track] of Object.entries(m.tracks)) {
          track.wav=true
          if(track.samples) await snapshot(path.join(src,'stems',lane+'.wav'),path.join(staging,lane+'.wav'))
        }
        await fs.cp(path.join(src,'analysis'),path.join(staging,'analysis'),{recursive:true})
        await atomic(path.join(staging,'session.json'),m)
        await fs.rename(staging,draftDir(m.id))
        return m
      } catch(e) { await fs.rm(staging,{recursive:true,force:true}); throw e }
    },
    async renameSession(key,title) {
      const m=await getSession(key)
      m.song=recordingTitle(title)
      await atomic(path.join(folder(sessions,key),'session.json'),m)
    },
    async saveDraft(key, revision, title) {
      const dir = draftDir(key)
      const m = await read(path.join(dir, 'session.json'))
      if(title!==undefined)m.song=recordingTitle(title)
      if (m.output === 'recording.wav') {
        if (!m.mix || m.mix.revision !== revision) throw Error('请先完成混音试听')
        const audio = path.join(dir,'recording.wav')
        const f = await fs.open(audio,'r')
        try { await verify(f,m.mix.rate,m.mix.frames,2,m.mix.bits??16) } finally { await f.close() }
        const staging = path.join(sessions,'.publish-'+id(key))
        await fs.mkdir(staging)
        try {
          await snapshot(audio,path.join(staging,'recording.wav'))
          await fs.cp(path.join(dir,'analysis'),path.join(staging,'analysis'),{recursive:true})
          m.duration = m.mix.endSec
          m.offsetMs=m.mix.gains.offsetMs ?? m.offsetMs
          m.internalStems=true
          await fs.mkdir(path.join(staging,'stems'))
          for (const [lane,track] of Object.entries(m.tracks)) {
            if(track.samples) await snapshot(path.join(dir,lane+'.wav'),path.join(staging,'stems',lane+'.wav'))
            track.wav=false
          }
          await atomic(path.join(staging,'session.json'),m)
          await fs.rename(staging,folder(sessions,key))
        } catch (e) {
          await fs.rm(staging,{recursive:true,force:true})
          throw e
        }
        // A crash after publication is reconciled at startup by the committed ID.
        await fs.rm(dir,{recursive:true,force:true,maxRetries:3}).catch(e=>warnings.push('待重启清理草稿 · '+e.message))
      } else {
        if(title!==undefined)await atomic(path.join(dir,'session.json'),m)
        await fs.rename(dir, folder(sessions, key))
      }
      return m
    },
    async discardDraft(key) {
      const dir = draftDir(key)
      const m = await read(path.join(dir, 'session.json'))
      await fs.rm(dir, {recursive:true})
      if (m.reference) await separation.cleanUnused([m.reference.id])
    },
    async page(key, lane, n) {
      if (
        !['system', 'microphone'].includes(lane) ||
        !Number.isSafeInteger(n) ||
        n < 0
      )
        throw Error('分析页无效')
      let s
      try {
        s = await fs.readFile(
          path.join(
            folder(sessions, key),
            'analysis',
            lane + '-' + n + '.jsonl',
          ),
          'utf8',
        )
      } catch (e) {
        if (e.code === 'ENOENT') return []
        throw e
      }
      // An interrupted final line is never promoted to a valid analysis frame.
      return s
        .split('\n')
        .slice(0, -1)
        .map((line) => JSON.parse(line))
    },
    async media(type, key, track) {
      if (track === 'recording' && ['session','draft'].includes(type)) {
        const dir = type==='draft' ? draftDir(key) : folder(sessions,key)
        const m = await read(path.join(dir,'session.json'))
        if (!m.mix) throw Error('混音尚未完成')
        return path.join(dir,'recording.wav')
      }
      if (type === 'draft') {
        const dir = draftDir(key)
        const m = await read(path.join(dir, 'session.json'))
        if (track === 'reference' && m.reference) return path.join(dir, 'reference' + m.reference.ext)
        if (['microphone','system'].includes(track) && m.tracks[track]?.wav) return path.join(dir, track + '.wav')
        throw Error('没有此试听音轨')
      }
      if (['vocals','instrumental','original'].includes(track)) return separation.media(type,key,track)
      if (type === 'music') {
        const m = await getMusic(key)
        return path.join(folder(library, key), 'audio' + m.ext)
      }
      if (type !== 'session') throw Error('未知媒体类型')
      const m = await getSession(key)
      if (track === 'reference' && m.reference)
        return path.join(folder(sessions, key), 'reference' + m.reference.ext)
      if (['microphone', 'system'].includes(track) && m.tracks[track]?.wav)
        return path.join(folder(sessions, key), track + '.wav')
      throw Error('轨道不存在')
    },
    async exportMix(type, key, style, destination, reviewFaders) {
      if (!['session','draft'].includes(type)) throw Error('录音来源无效')
      const dir = type==='draft' ? draftDir(key) : folder(sessions,key)
      const m = await read(path.join(dir,'session.json'))
      if (m.mode!=='external' || !m.tracks.system?.samples || !m.tracks.microphone?.samples)
        throw Error('需要完整的伴奏和人声分轨')
      if (!m.internalStems && !(m.tracks.system.wav && m.tracks.microphone.wav))
        throw Error('这份历史录音没有保留双轨')
      const faders = type==='draft' ? reviewFaders ?? m.mix?.gains ?? m.previousMixSettings : m.mix?.gains
      const edit=type==='session' ? reviewFaders??await readMixEdit(key) : null
      const settings = type==='draft' && reviewFaders?.preset===style ? require('./mix-processing.cjs').options(reviewFaders,m.offsetMs) : exportSettings(style,faders,m.offsetMs,edit?.style===style ? edit : undefined)
      const parent = await fs.realpath(path.dirname(destination))
      const relative = path.relative(await fs.realpath(root),parent)
      if (!relative || !(relative.startsWith('..'+path.sep) || relative==='..' || path.isAbsolute(relative)))
        throw Error('请选择曲库与录音档案之外的导出位置')
      const staging = await fs.mkdtemp(path.join(parent,'.tuno-wav-'))
      try {
        const mix = await runMix(m.internalStems ? path.join(dir,'stems') : dir,m,settings,staging)
        await fs.copyFile(path.join(staging,'recording.wav'),destination,fs.constants.COPYFILE_EXCL)
        return mix
      } catch(e) {
        if(e.code==='EEXIST') throw Error('已有同名文件，请换一个文件名')
        throw e
      } finally { await fs.rm(staging,{recursive:true,force:true}) }
    },
    async exportSession(key, parent) {
      const src = folder(sessions, key),
        dest = path.join(parent, 'TUNO-' + id(key))
      const tmp = await fs.mkdtemp(path.join(parent, '.tuno-export-'))
      try {
        try {
          await fs.stat(dest)
          throw Error('目标已存在，请选择其他目录')
        } catch (e) {
          if (e.code !== 'ENOENT') throw e
        }
        await fs.cp(src, tmp, { recursive: true, filter:file=>file!==path.join(src,'stems') })
        const exported=await read(path.join(tmp,'session.json'))
        if(exported.internalStems) {
          delete exported.internalStems
          await atomic(path.join(tmp,'session.json'),exported)
        }
        const link = await melodyStore.melodyLink(key)
        if (link)
          await atomic(path.join(tmp, 'melody-comparison.json'), {
            ...link,
            score: await melodyStore.melody(link.melodyId),
          })
        await separation.exportTo(key,tmp)
        await fs.rename(tmp, dest)
        return dest
      } catch (e) {
        await fs.rm(tmp, { recursive: true, force: true })
        throw e
      }
    },
    async interrupt() {
      await separation.interrupt()
      if (active) return this.finish(active.m.id, '窗口关闭或渲染进程退出')
    },
  }
}
module.exports = { storeAt, wavHeader }
