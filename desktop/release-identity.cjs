const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

function sourceState(root) {
  const git = (...args) => execFileSync('git', ['-C', root, ...args], {
    encoding: 'utf8', windowsHide: true, stdio: ['ignore','pipe','pipe'],
  }).trim()
  try {
    if (fs.realpathSync(git('rev-parse','--show-toplevel')) !== fs.realpathSync(root))
      return {commit:null, workingTreeClean:null}
    const commit = git('rev-parse','--verify','HEAD')
    return {commit, workingTreeClean:git('status','--porcelain','--untracked-files=normal') === ''}
  } catch {
    return {commit:null, workingTreeClean:null}
  }
}

function about(app) {
  const root = path.resolve(__dirname,'..')
  if (app.isPackaged) {
    const info = JSON.parse(fs.readFileSync(path.join(root,'release-identity.json'),'utf8'))
    if (info.version !== app.getVersion()) throw Error('发行身份与应用版本不一致')
    return info
  }
  const html = path.join(root,'live/dist/index.html')
  return {version:require('../package.json').version, channel:'Development',
    ...sourceState(root), builtAt:fs.existsSync(html) ? fs.statSync(html).mtime.toISOString() : null}
}
module.exports = {sourceState,about}
