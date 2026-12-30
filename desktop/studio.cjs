const { ipcMain, dialog } = require('electron')
const { randomUUID } = require('node:crypto')
const { stat, readFile, writeFile, rename } = require('node:fs/promises')
const { createReadStream } = require('node:fs')
const path = require('node:path')

// Only opaque media IDs reach this loopback server. Disk writes go through the trusted window.
function createStudio(store, profile) {
  const prefix = '/media/' + randomUUID() + '/'
  const prefsFile = path.join(profile, 'appearance.json')
  const options = require('../live/appearance-options.json')
  const appearance = value => Object.fromEntries(Object.entries(options).map(([key, choices]) =>
    [key, Object.hasOwn(choices, value?.[key]) ? value[key] : Object.keys(choices)[0]]))
  let queue = Promise.resolve()
  const queued = (task) => {
    const next = queue.then(task)
    queue = next.catch(() => {})
    return next
  }
  return {
    async media(req, res, next) {
      if (!req.url?.startsWith(prefix)) return next()
      try {
        if (
          !['GET', 'HEAD'].includes(req.method) ||
          req.headers.host !== '127.0.0.1:' + req.socket.localPort
        ) {
          res.writeHead(403).end()
          return
        }
        const [type, key, track] = req.url.slice(prefix.length).split('/')
        const file = await store.media(type, key, track),
          { size } = await stat(file)
        const mime = {
          '.flac': 'audio/flac',
          '.mp3': 'audio/mpeg',
          '.wav': 'audio/wav',
        }[path.extname(file)]
        const headers = {
          'Content-Type': mime,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-store',
          'Cross-Origin-Resource-Policy': 'same-origin',
          'X-Content-Type-Options': 'nosniff',
        }
        let start = 0,
          end = size - 1
        const range = req.headers.range
        if (range) {
          const parts = /^bytes=(\d*)-(\d*)$/.exec(range)
          if (parts && parts[1]) {
            start = Number(parts[1])
            if (parts[2]) end = Math.min(end, Number(parts[2]))
          } else if (parts && parts[2])
            start = Math.max(0, size - Number(parts[2]))
          if (
            !parts ||
            !(parts[1] || parts[2]) ||
            start > end ||
            start >= size
          ) {
            res.writeHead(416, { 'Content-Range': 'bytes */' + size }).end()
            return
          }
          headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size
        }
        res.writeHead(range ? 206 : 200, {
          ...headers,
          'Content-Length': Math.max(0, end - start + 1),
        })
        if (req.method === 'HEAD' || !size) {
          res.end()
          return
        }
        const stream = createReadStream(file, { start, end })
        res.once('close', () => stream.destroy())
        stream.on('error', () => res.destroy()).pipe(res)
      } catch {
        if (!res.headersSent) res.writeHead(404)
        res.end()
      }
    },
    bind(win, trusted) {
      const actions = {
        about: () => require('./release-identity.cjs').about(require('electron').app),
        list: async () => ({ ...(await store.list()), prefix }),
        appearance: async () => {
          try { return appearance(JSON.parse(await readFile(prefsFile, 'utf8'))) }
          catch (e) { if (e.code === 'ENOENT' || e instanceof SyntaxError) return appearance(); throw e }
        },
        saveAppearance: async value => {
          await writeFile(prefsFile + '.tmp', JSON.stringify(appearance(value)))
          await rename(prefsFile + '.tmp', prefsFile)
        },
        import: async (song, kind) => {
          const r = await dialog.showOpenDialog(win, {
            title: '导入本地音乐',
            properties: ['openFile', 'multiSelections'],
            filters: [{ name: '音频', extensions: ['mp3', 'wav', 'flac'] }],
          })
          const added = []
          for (const file of r.filePaths)
            added.push(await store.importFile(file, song, kind))
          return added
        },
        edit: (...args) => store.edit(...args),
        remove: (...args) => store.remove(...args),
        begin: (o) => store.begin(o),
        anchor: (...args) => store.anchor(...args),
        append: (...args) => store.append(...args),
        finish: (...args) => store.finish(...args),
        discardDraft: key => store.discardDraft(key),
        mixDraft: (...args) => store.mixDraft(...args),
        renameSession: (key,title) => store.renameSession(key,title),
        previewBlock: (...args) => store.previewBlock(...args),
        autoMix:(key,type)=>store.autoMix(key,type),
        savePlaybackMix: (...args) => store.savePlaybackMix(...args),
        remixCopy: key => store.remixCopy(key),
        saveDraft: async (key, revision, title) => {
          const saved = await store.saveDraft(key, revision, title)
          if (saved) void store.report(saved.id).catch(() => {}) // Playback can retry and display the error.
          return saved
        },
        report: (key, allowLegacyWav) => store.report(key, allowLegacyWav === true),
        stemStatus: (...args) => store.separation.status(...args),
        stemCancel: (...args) => store.separation.cancel(...args),
        saveVocalAlignment: (...args) => store.separation.saveAlignment(...args),
        stemStart: (...args) => store.separation.start(...args),
        stemRemove: (...args) => store.separation.remove(...args),
        stemBind: (...args) => store.separation.bind(...args),
        stemUnlink: key => store.separation.unlink(key),
        stemCurve: (...args) => store.separation.curve(...args),
        melodies: () => store.melodies(),
        melody: (key) => store.melody(key),
        addMelody: (data) => store.addMelody(data),
        melodyLink: (key) => store.melodyLink(key),
        saveMelodyLink: (...args) => store.saveMelodyLink(...args),
        pitchSeries: (key) => store.pitchSeries(key),
        page: (...args) => store.page(...args),
        exportMix: async (type,key,style,faders) => {
          const r=await dialog.showSaveDialog(win,{title:'导出伴奏＋人声',defaultPath:'TUNO-'+style+'.wav',
            filters:[{name:'WAV 音频',extensions:['wav']}]})
          if(r.canceled || !r.filePath) return
          await store.exportMix(type,key,style,r.filePath,faders)
          return r.filePath
        },
        export: async (key) => {
          const r = await dialog.showOpenDialog(win, {
            title: '选择 Session 导出目录',
            properties: ['openDirectory', 'createDirectory'],
          })
          if (!r.canceled) {
            await store.report(key).catch(() => {}) // Preserve the audio export if analysis failed.
            return store.exportSession(key, r.filePaths[0])
          }
        },
      }
      for (const [name, action] of Object.entries(actions)) {
        ipcMain.handle('studio:' + name, (event, ...args) => {
          if (
            event.sender !== win.webContents ||
            event.senderFrame !== win.webContents.mainFrame ||
            !trusted()
          )
            throw Error('不可从此窗口操作曲库')
          return ['report','pitchSeries','stemCurve','stemStatus','previewBlock'].includes(name)
            ? action(...args)
            : queued(() => action(...args))
        })
      }
      win.webContents.on('did-start-navigation', details => {
        if (details.isMainFrame && !details.isSameDocument)
          void queued(() => store.interrupt()).catch(e => console.error('录音中断处理失败', e))
      })
      win.webContents.on('render-process-gone', () =>
        queued(() => store.interrupt()),
      )
      win.on('closed', () => {
        for (const name of Object.keys(actions))
          ipcMain.removeHandler('studio:' + name)
        void queued(() => store.interrupt())
      })
    },
  }
}
module.exports = { createStudio }
