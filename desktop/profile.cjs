const path = require('node:path')
const fs = require('node:fs')
function productPaths(app) {
  const explicit = app.commandLine.getSwitchValue('user-data-dir')
  const roaming = app.getPath('appData')
  const profile = explicit ? path.resolve(explicit) : path.join(roaming, 'TUNO')
  fs.mkdirSync(profile, { recursive: true })
  app.setPath('userData', profile)
  app.setPath('sessionData', profile)
  const studio = path.join(profile, 'TUNO Studio')
  // v1.6–1.8 launched a single JS file in stock Electron. Keep its existing archive in place.
  const previous = path.join(roaming, 'Electron', 'TUNO Studio')
  const root =
    !explicit && !fs.existsSync(studio) && fs.existsSync(previous)
      ? previous
      : studio
  return { profile, root }
}
module.exports = { productPaths }
