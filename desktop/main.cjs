const { app, BrowserWindow, desktopCapturer, screen } = require('electron')
const path = require('node:path')

const {storeAt}=require('./studio-store.cjs')
const {createStudio}=require('./studio.cjs')
const {serveDesktop}=require('./local-server.cjs')
const paths=require('./profile.cjs').productPaths(app)
app.setName('TUNO')
app.setAppUserModelId('TUNO.PracticeStudio')

let server
async function openMonitor() {
  const studio=createStudio(await storeAt(paths.root, { development: app.isPackaged === false }),paths.profile)
  server = await serveDesktop(path.resolve(__dirname,'../live/dist'),studio.media)
  const origin = 'http://127.0.0.1:' + server.address().port
  const win = new BrowserWindow({
    width: 1160, height: 910, minWidth: 360, icon:path.join(__dirname,'tuno.ico'), backgroundColor: '#f6f8f7', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true,
      sandbox: true, nodeIntegration: false, partition: 'tuno-monitor' },
  })
  const contents = win.webContents
  const session = contents.session
  const trusted = () => !contents.isDestroyed() && contents.getURL() === origin + '/'
  // One short-lived reuse avoids a second screen enumeration on reconnect. Consuming
  // it before each cached grant ensures a failed cached request gets a fresh retry.
  let cachedSource = null
  let topologyRevision = 0
  studio.bind(win,trusted)
  const invalidate = () => {
    topologyRevision++
    cachedSource = null
  }
  const displayEvents = ['display-added', 'display-removed', 'display-metrics-changed']
  for (const name of displayEvents) screen.on(name, invalidate)
  win.on('closed', () => {
    for (const name of displayEvents) screen.off(name, invalidate)
    invalidate()
  })
  contents.on('will-navigate', (event, url) => { if (url !== origin + '/') event.preventDefault() })
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  session.setPermissionCheckHandler((wc, permission, requestingOrigin, details) =>
    wc === contents && trusted() && requestingOrigin.replace(/\/$/, '') === origin &&
    (permission === 'display-capture' || (permission === 'media' && details.mediaType !== 'video')))
  session.setPermissionRequestHandler((wc, permission, answer, details) => {
    answer(wc === contents && trusted() && details.isMainFrame &&
      (permission === 'display-capture' || (permission === 'media' && details.mediaTypes?.every(t => t === 'audio'))))
  })
  session.setDisplayMediaRequestHandler(async (request, answer) => {
    const allowed = () => process.platform === 'win32' && trusted() &&
      request.frame === contents.mainFrame && request.securityOrigin.replace(/\/$/, '') === origin &&
      request.userGesture && request.videoRequested && request.audioRequested
    if (!allowed()) return answer({})
    try {
      const cached = cachedSource
      cachedSource = null
      if (cached && performance.now() < cached.expires) {
        return answer({ video: cached.source, audio: 'loopback' })
      }
      const revision = topologyRevision
      const screens = await desktopCapturer.getSources({
        types: ['screen'], thumbnailSize: {width: 0, height: 0}, fetchWindowIcons: false,
      })
      if (!allowed() || !screens.length || revision !== topologyRevision) return answer({})
      cachedSource = { source: screens[0], expires: performance.now() + 60000 }
      answer({ video: screens[0], audio: 'loopback' })
    } catch { answer({}) }
  })
  await win.loadURL(origin + '/')
}
if (!app.requestSingleInstanceLock()) app.quit()
else app.whenReady().then(openMonitor).catch(error => { console.error(error); app.exit(1) })
app.on('window-all-closed', () => app.quit())
app.on('will-quit', () => server?.close())
