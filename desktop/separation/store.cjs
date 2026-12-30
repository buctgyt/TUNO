const fs = require('node:fs/promises')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { Worker } = require('node:worker_threads')
const { createInterface } = require('node:readline')
const { randomUUID } = require('node:crypto')
const model = require('./model.json')
const read = async (file) => JSON.parse(await fs.readFile(file, 'utf8'))
async function optional(file) {
  try {
    return await read(file)
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
    return null
  }
}
const { prepareRuntime, SetupError } = require('./runtime.cjs')

function separationStore(root, { id, getMusic, getSession, development = false }) {
  const base = path.join(root, 'vocal-separations')
  let active = null,
    lastError = null
  const folder = (key) => path.join(base, id(key))
  const sessionDir = (key) => path.join(root, 'sessions', id(key))
  async function resolve(type, key) {
    if (type === 'music') {
      const m = await getMusic(id(key))
      if (m.kind !== 'Original') return null
      return {
        original: m,
        file: path.join(root, 'library', key, 'audio' + m.ext),
      }
    }
    if (type !== 'session') throw Error('未知来源')
    const session = await getSession(id(key))
    const source = path.join(sessionDir(key), 'vocal-source')
    const linked = await optional(path.join(source, 'original.json'))
    if (linked)
      return {
        manual: session.backing !== 'instrumental',
        original: linked,
        file: path.join(source, 'audio' + linked.ext),
      }
    const m = session.reference
    return m?.kind === 'Original'
      ? { original: m, file: path.join(sessionDir(key), 'reference' + m.ext) }
      : null
  }
  async function originals(type, key) {
    if (type === 'music') return [id(key)]
    const session = await getSession(id(key))
    const linked = await optional(
      path.join(sessionDir(key), 'vocal-source', 'original.json'),
    )
    return [...new Set([session.reference?.id, linked?.id].filter(Boolean))]
  }
  function checkIdle(keys) {
    if (active && keys.includes(active.key))
      throw Error('请等此原版分离结束后再移除')
  }
  async function cleanUnused(keys) {
    for (const key of keys) {
      if (!(await optional(path.join(folder(key), 'result.json')))) continue
      if (await optional(path.join(root, 'library', key, 'music.json')))
        continue
      let retained = false
      for (const name of await fs.readdir(path.join(root, 'sessions'))) {
        if (name.startsWith('.removed-')) continue
        const dir = path.join(root, 'sessions', name)
        if (
          (await optional(path.join(dir, 'session.json')))?.reference?.id ===
            key ||
          (await optional(path.join(dir, 'vocal-source', 'original.json')))
            ?.id === key
        ) {
          retained = true
          break
        }
      }
      if (!retained) await fs.rm(folder(key), { recursive: true, force: true })
    }
  }
  async function bind(key, musicId) {
    const dir = sessionDir(key)
    await getSession(key)
    const src = await resolve('music', musicId)
    if (!src) throw Error('请选择 Original 原版')
    const dest = path.join(dir, 'vocal-source')
    if (await optional(path.join(dest, 'original.json')))
      throw Error('请先解除现有关联')
    const tmp = await fs.mkdtemp(path.join(dir, '.vocal-source-'))
    try {
      const dst = path.join(tmp, 'audio' + src.original.ext)
      try {
        await fs.link(src.file, dst)
      } catch {
        await fs.copyFile(src.file, dst)
      }
      await fs.writeFile(
        path.join(tmp, 'original.json'),
        JSON.stringify(src.original),
      )
      await fs.rename(tmp, dest)
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  }
  async function status(type, key) {
    const src = await resolve(type, key)
    if (!src) return { state: 'unlinked' }
    const k = id(src.original.id)
    const info = { original: src.original, manual: Boolean(src.manual) }
    if (active?.key === k)
      return { ...info, state: 'running', progress: active.progress }
    const meta = await optional(path.join(folder(k), 'result.json'))
    if (meta) return { ...info, state: 'ready', meta }
    if (lastError?.key === k)
      return { ...info, state: 'error', code: lastError.code, message: lastError.message }
    return { ...info, state: 'idle' }
  }
  async function execute(job, src) {
    const controller = new AbortController()
    job.stop = () => controller.abort()
    const rt = await prepareRuntime({ development, signal: controller.signal })
    if (job.aborted) throw Error('已取消分离')
    await fs.mkdir(base, { recursive: true })
    // After a hard exit only private staging folders can remain. Never publish partial stems.
    for (const name of await fs.readdir(base)) {
      const match = /^\.job-(\d+)-[A-Za-z0-9]+$/.exec(name)
      if (!match) continue
      try {
        process.kill(Number(match[1]), 0)
      } catch (e) {
        if (e.code === 'ESRCH')
          await fs
            .rm(path.join(base, name), { recursive: true, force: true })
            .catch(() => {})
      }
    }
    const tmp = await fs.mkdtemp(path.join(base, '.job-' + process.pid + '-'))
    try {
      await new Promise((resolve, reject) => {
        const p = spawn(
          rt.python,
          ['-I', rt.script, src.file, tmp, rt.weights],
          {
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
            env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
          },
        )
        job.stop = () => {
          if (!p.pid || p.exitCode !== null) return
          // FFmpeg may still hold the temporary decode file during cancellation.
          if (process.platform === 'win32') {
            const killer = spawn('taskkill.exe',['/PID',String(p.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'})
            killer.once('error',() => p.kill())
            killer.once('exit',code => { if (code !== 0 && p.exitCode === null) p.kill() })
          } else p.kill()
        }
        createInterface({ input: p.stdout }).on('line', (s) => {
          try {
            const f = JSON.parse(s).fraction
            if (Number.isFinite(f)) job.progress = Math.min(0.94, f * 0.94)
          } catch {}
        })
        p.stderr.resume()
        p.once('error', reject)
        p.once('close', code => code === 0 ? resolve() : reject(Error('分离进程未完成')))
        if (job.aborted) job.stop()
      })
      const pitch = await new Promise((resolve, reject) => {
        const worker = new Worker(path.join(__dirname, 'pitch.mjs'), {
          workerData: tmp,
          execArgv: [],
        })
        job.stop = () => worker.terminate()
        worker.once('message', resolve)
        worker.once('error', reject)
        worker.once('exit', () => reject(Error('音高分析进程已结束')))
        if (job.aborted) void worker.terminate()
      })
      if (job.aborted) throw Error('任务已中断')
      const meta = {
        version: 2,
        input: { ...src.original, bytes: (await fs.stat(src.file)).size },
        timeline: { originSec: 0, unit: 'decoded 44100 Hz samples', paddingRetained: false }, 
        originalId: src.original.id,
        created: new Date().toISOString(),
        inference: await read(path.join(tmp, 'inference.json')),
        pitch,
      }
      await fs.writeFile(
        path.join(tmp, 'result.json'),
        JSON.stringify(meta, null, 2),
      )
      await fs.writeFile(path.join(tmp, 'separation.json'), JSON.stringify(meta, null, 2))
      if (job.aborted) throw Error('已取消分离')
      await fs.rename(tmp, folder(src.original.id))
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  }
  async function start(type, key) {
    const src = await resolve(type, key)
    if (!src) throw Error('请先关联 Original 原版')
    const k = id(src.original.id)
    if ((await status(type, key)).state === 'ready') return
    if (active) {
      if (active.key === k) return
      throw Error('另一首歌曲正在分离')
    }
    const job = (active = { key: k, progress: 0 })
    lastError = null
    job.done = execute(job, src)
      .catch((e) => {
        const setup = e instanceof SetupError
        lastError = { key: k, code: job.aborted ? 'CANCELLED' : setup ? e.code : 'INFERENCE_FAILED',
          message: job.aborted ? '已取消分离，可重新提取' : setup ? e.message : '人声分离未完成，请检查原版音频能否播放及本机剩余空间，然后重试。' }
      })
      .finally(() => {
        active = null
      })
  }
  async function media(type, key, track) {
    const src = await resolve(type, key)
    if (!src) throw Error('没有原版录音')
    if (track === 'original') return src.file
    if (!['vocals', 'instrumental'].includes(track)) throw Error('未知分轨')
    return path.join(
      folder(src.original.id),
      track === 'vocals' ? 'Vocals.wav' : 'Instrumental.wav',
    )
  }
  async function curve(type, key) {
    const src = await resolve(type, key)
    if (!src) return null
    const dir = folder(src.original.id)
    const meta = await optional(path.join(dir, 'result.json'))
    if (!meta) return null
    const data = await new Promise((resolve, reject) => {
      const worker = new Worker(path.join(__dirname,'pitch.mjs'), {workerData:{curve:true,dir,meta},execArgv:[]})
      worker.once('message',resolve)
      worker.once('error',reject)
      worker.once('exit', () => reject(Error('读取人声帧中断')))
    })
    data.libraryId = src.original.id
    if (type === 'session') {
      const saved = await optional(path.join(sessionDir(key),'vocal-alignment.json'))
      if (saved?.originalId === data.libraryId && saved.created === meta.created) data.options = saved.options
    }
    return data
  }
  async function remove(type, key) {
    const src = await resolve(type, key)
    if (!src) return
    if (active?.key === src.original.id) throw Error('请等待分离完成')
    await fs.rm(folder(src.original.id), { recursive: true, force: true })
    if (lastError?.key === src.original.id) lastError = null
  }
  async function exportTo(key, tmp) {
    const src = await resolve('session', key)
    if (
      src &&
      (await optional(path.join(folder(src.original.id), 'result.json')))
    )
      await fs.cp(folder(src.original.id), path.join(tmp, 'vocal-separation'), {
        recursive: true,
      })
  }
  return {
    resolve,
    bind,
    status,
    start,
    media,
    curve,
    remove,
    exportTo,
    originals,
    checkIdle,
    cleanUnused,
    async cancel(type, key) {
      const src = await resolve(type, key)
      if (active && active.key === src?.original.id) await this.interrupt()
    },
    async saveAlignment(key, originalId, config) {
      const s = await status('session', key)
      if (s.state !== 'ready' || s.original.id !== originalId) throw Error('原唱参考已更改')
      const {settings} = await import('../../live/melody/compare.js')
      const dest = path.join(sessionDir(key),'vocal-alignment.json')
      const temp = dest + '.' + randomUUID()
      try {
        await fs.writeFile(temp, JSON.stringify({originalId, created:s.meta.created, options:settings(config)}))
        await fs.rename(temp,dest)
      } finally {
        await fs.rm(temp,{force:true})
      }
    },
    async unlink(key) {
      if ((await getSession(key)).backing === 'instrumental') throw Error('此录音使用该原版的分离伴奏')
      const keys = await originals('session', key)
      checkIdle(keys)
      await fs.rm(path.join(sessionDir(key), 'vocal-source'), {
        recursive: true,
        force: true,
      })
      await cleanUnused(keys)
    },
    async interrupt() {
      if (active) {
        active.aborted = true
        active.stop?.()
        await active.done
      }
    },
  }
}
module.exports = { separationStore }
