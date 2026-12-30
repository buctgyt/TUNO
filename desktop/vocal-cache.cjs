const { Worker } = require('node:worker_threads')
const { readFile, writeFile, rename } = require('node:fs/promises')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

async function reportFor(dir, allowLegacyWav = false) {
  const file = path.join(dir, 'vocal-report.json')
  try {
    const cached = JSON.parse(await readFile(file, 'utf8'))
    if (
      cached.version === 1 &&
      cached.sessionId === path.basename(dir) &&
      Array.isArray(cached.notes)
    ) {
      const { LEGACY_PITCH_VERSION } = await import('../live/audio/microphone-frame.js')
      const manifest = JSON.parse(await readFile(path.join(dir, 'session.json'), 'utf8'))
      if ((cached.algorithmVersion ?? LEGACY_PITCH_VERSION) !==
          (manifest.parameters?.pitch?.algorithmVersion ?? LEGACY_PITCH_VERSION))
        throw Error('已缓存报告与录音音高版本不一致')
      return cached
    }
  } catch (e) {
    if (e.code !== 'ENOENT' && !(e instanceof SyntaxError)) throw e
  }
  const report = await runWorker(dir, false, allowLegacyWav)
  await writeFile(file + '.tmp', JSON.stringify(report))
  await rename(file + '.tmp', file)
  return report
}
function runWorker(dir, series = false, allowLegacyWav = false) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      pathToFileURL(path.join(__dirname, 'vocal-report.mjs')),
      { workerData: { vocalDir: dir, series, allowLegacyWav } },
    )
    worker.once('message', resolve)
    worker.once('error', reject)
    worker.once('exit', () => reject(Error('分析线程结束，未返回报告')))
  })
}
module.exports = { reportFor, runWorker }
