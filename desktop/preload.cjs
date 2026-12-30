const { contextBridge, ipcRenderer } = require('electron')
const studio = {}
for (const name of [
  'about',
  'list', 'stemStatus', 'stemStart', 'stemCancel', 'saveVocalAlignment', 'stemRemove', 'stemCurve', 'stemBind', 'stemUnlink',
  'appearance', 'saveAppearance',
  'import',
  'edit',
  'remove',
  'begin',
  'anchor',
  'append',
  'finish',
  'mixDraft', 'renameSession', 'saveDraft', 'remixCopy', 'previewBlock',
  'discardDraft',
  'page',
  'report',
  'melodies',
  'melody',
  'addMelody',
  'melodyLink',
  'saveMelodyLink',
  'pitchSeries',
    'export', 'exportMix', 'savePlaybackMix','autoMix',
]) {
  studio[name] = (...args) => ipcRenderer.invoke('studio:' + name, ...args)
}
contextBridge.exposeInMainWorld('tunoDesktop', {
  windowsLoopback: process.platform === 'win32',
  studio,
})
