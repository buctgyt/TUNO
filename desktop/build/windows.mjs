import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
  rename,
  readdir,
  rm,
  stat,
} from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import identity from '../release-identity.cjs'

if (process.platform !== 'win32' || process.arch !== 'x64')
  throw Error('请在 Windows x64 上构建')
const root = fileURLToPath(new URL('../../', import.meta.url))
const pkg = JSON.parse(await readFile(path.join(root, 'package.json')))
const fixture = process.argv.includes('--upgrade-fixture')
const version = fixture ? '1.8.0' : pkg.version
const build = {version, channel:fixture ? 'Development' : 'Release',
  builtAt:new Date().toISOString(), ...identity.sourceState(root)}
const cache = path.join(root, '.benchmark-cache', 'win-build'),
  wix = path.join(cache, 'wix')
const output = path.join(
  root,
  'artifacts',
  'windows-v' + pkg.version + (pkg.version === '1.11.2' ? '-refined' : ''),
  fixture ? 'test' : 'release',
)
await mkdir(cache, { recursive: true })
if (await stat(output).catch(e => {if (e.code !== 'ENOENT') throw e; return null}))
  throw Error('版本输出目录已存在，请使用新的发行版本：' + output)
if (!fixture && !build.commit)
  throw Error('正式发行需要可验证的 Git 提交，请从已提交的 TUNO 源码快照构建')
await mkdir(path.dirname(output), {recursive:true})
async function tool(name, url, sha) {
  const file = path.join(cache, name)
  if (!(await stat(file).catch(() => null))) {
    execFileSync(
      'curl.exe',
      ['-fL', '--retry', '2', '-o', file + '.part', url],
      { stdio: 'inherit' },
    )
    await rename(file + '.part', file)
  }
  if (
    createHash('sha256')
      .update(await readFile(file))
      .digest('hex') !== sha
  )
    throw Error(name + ' 缓存校验失败')
  return file
}
const checkedArchive = await tool(
  'wix314.zip',
  'https://github.com/wixtoolset/wix3/releases/download/wix3141rtm/wix314-binaries.zip',
  '6ac824e1642d6f7277d0ed7ea09411a508f6116ba6fae0aa5f2c7daa2ff43d31',
)
const rcedit = await tool(
  'rcedit.exe',
  'https://github.com/electron/rcedit/releases/download/v2.0.0/rcedit-x64.exe',
  '3e7801db1a5edbec91b49a24a094aad776cb4515488ea5a4ca2289c400eade2a',
)
await mkdir(wix, { recursive: true })
execFileSync('tar.exe', ['-xf', checkedArchive, '-C', wix])
const work = await mkdtemp(path.join(cache, 'payload-')),
  dist = path.join(work, 'files'),
  app = path.join(dist, 'resources', 'app')
const stage = path.join(work,'release')
const log = [JSON.stringify(build)]
function run(exe,args,cwd=root) {
  const result = spawnSync(exe,args,{cwd,encoding:'utf8',windowsHide:true})
  const message = [exe+' '+args.join(' '), result.stdout, result.stderr].filter(Boolean).join('\n')
  log.push(message)
  console.log(message)
  if (result.error || result.status !== 0) throw result.error ?? Error('构建命令失败：'+result.status)
}
const esc = (s) =>
  s.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')
const digest = (v) =>
  createHash('sha256')
    .update('TUNO Windows/' + v.toLowerCase())
    .digest('hex')
const guid = (p) =>
  digest(p)
    .slice(0, 32)
    .replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5')
const ident = (prefix, p) => prefix + digest(p).slice(0, 24)
try {
  await mkdir(stage)
  run(process.execPath,[path.join(root,'node_modules/vite/bin/vite.js'),'build','live'])
  // Electron 45 extracts its binary on demand after a fresh npm ci.
  run(process.execPath,[path.join(root,'node_modules/electron/install.js')])
  const electronDist = path.join(root, 'node_modules', 'electron', 'dist')
  await cp(electronDist, dist, {
    recursive: true,
    filter: (p) => path.basename(p) !== 'default_app.asar',
  })
  await rename(path.join(dist, 'electron.exe'), path.join(dist, 'TUNO.exe'))
  await rename(
    path.join(dist, 'electron_wer.dll'),
    path.join(dist, 'TUNO_wer.dll'),
  )
  execFileSync(rcedit, [
    path.join(dist, 'TUNO.exe'),
    '--set-icon',
    path.join(root, 'desktop/tuno.ico'),
    '--set-product-version',
    version,
    '--set-file-version',
    version,
    '--set-version-string',
    'ProductName',
    'TUNO',
    '--set-version-string',
    'FileDescription',
    'TUNO Practice Studio',
    '--set-version-string',
    'CompanyName',
    'TUNO',
    '--set-version-string',
    'InternalName',
    'TUNO',
    '--set-version-string',
    'OriginalFilename',
    'TUNO.exe',
  ])
  await mkdir(app, { recursive: true })
  await writeFile(path.join(app,'release-identity.json'),JSON.stringify(build,null,2))
  await writeFile(
    path.join(app, 'package.json'),
    JSON.stringify({
      name: 'tuno',
      productName: 'TUNO',
      version,
      type: 'module',
      main: 'desktop/main.cjs',
    }),
  )
  for (const file of [
    'desktop/main.cjs',
    'desktop/separation',
    'desktop/local-server.cjs',
    'desktop/profile.cjs',
    'desktop/studio.cjs',
    'desktop/studio-store.cjs',
    'desktop/mixdown.cjs',
    'desktop/mix-processing.cjs',
    'desktop/mix-meter.cjs',
    'desktop/auto-mix.cjs',
    'live/audio/hybrid-settings.mjs',
    'live/audio/spatial-return.mjs',
    'live/audio/mix-engine.mjs',
    'desktop/preload.cjs',
    'desktop/release-identity.cjs',
    'desktop/melody-store.cjs',
    'desktop/vocal-cache.cjs',
    'desktop/vocal-report.mjs',
    'desktop/tuno.ico',
    'live/dist',
    'live/appearance-options.json',
    'live/audio/pitch.js',
    'live/audio/microphone-frame.js',
    'live/audio/levels.js',
    'live/vocal-analysis.js',
    'live/melody/compare.js',
    'src/audio/pitch/mpm.js',
    'src/audio/music/note-conversion.js',
    // Runtime entry points, package resolution metadata and both MIT notices.
    'node_modules/pitchy/package.json',
    'node_modules/pitchy/index.js',
    'node_modules/pitchy/LICENSE',
    'node_modules/fft.js/package.json',
    'node_modules/fft.js/lib/fft.js',
    'node_modules/fft.js/README.md',
  ]) {
    await cp(path.join(root, file), path.join(app, file), { recursive: true })
  }
  const componentRefs = []
  const files = []
  async function contents(dir, relative = '') {
    const xml = []
    for (const e of (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const key = relative + '/' + e.name,
        source = path.join(dir, e.name)
      if (e.isDirectory()) {
        xml.push(
          '<Directory Id="' +
            ident('D', key) +
            '" Name="' +
            esc(e.name) +
            '">' +
            (await contents(source, key)) +
            '</Directory>',
        )
      } else {
        const id = ident('C', key)
        const bytes = await readFile(source)
        files.push({path:key.slice(1),size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')})
        componentRefs.push('<ComponentRef Id="' + id + '"/>')
        xml.push(
          '<Component Id="' +
            id +
            '" Guid="' +
            guid(key) +
            '"><File Id="' +
            ident('F', key) +
            '" Source="' +
            esc(source) +
            '" Name="' +
            esc(e.name) +
            '" KeyPath="yes"/></Component>',
        )
      }
    }
    return xml.join('\n')
  }
  const tree = await contents(dist),
    icon = esc(path.join(root, 'desktop', 'tuno.ico'))
  const template = await readFile(
    path.join(root, 'desktop/build/product.wxs'),
    'utf8',
  )
  const wxs = template
    .replaceAll('@VERSION@', version)
    .replace('@FILES@', tree)
    .replace('@COMPONENTS@', componentRefs.join('\n'))
    .replace('@ICON@', icon)
  const file = path.join(work, 'product.wxs'),
    obj = path.join(work, 'product.wixobj'),
    msi = path.join(stage, 'TUNO-' + version + '-win-x64.msi')
  await writeFile(file, wxs)
  run(
    path.join(wix, 'candle.exe'),
    ['-nologo', '-arch', 'x64', '-out', obj, file],
  )
  run(
    path.join(wix, 'light.exe'),
    [
      '-nologo',
      '-sval',
      '-spdb',
      '-ext',
      path.join(wix, 'WixUIExtension.dll'),
      '-out',
      msi,
      obj,
    ],
    work,
  )
  const sha256 = createHash('sha256').update(await readFile(msi)).digest('hex')
  await writeFile(
    msi + '.sha256',
    sha256 +
      '  ' +
      path.basename(msi) +
      '\n',
  )
  const environment={node:process.version,windows:os.release(),arch:process.arch,
    electron:pkg.devDependencies.electron,vite:pkg.devDependencies.vite,wix:'3.14.1'}
  await writeFile(path.join(stage,'build-info.json'),JSON.stringify({...build,environment,
    installer:path.basename(msi),sha256,fileCount:files.length,manifest:'files.json'},null,2))
  await writeFile(path.join(stage,'files.json'),JSON.stringify(files,null,2))
  await writeFile(path.join(stage,'build.log'),log.join('\n')+'\nSHA-256 '+sha256+'\n')
  await rename(stage,output)
  console.log(path.join(output,path.basename(msi)))
} finally {
  if (
    path.dirname(work) === cache &&
    path.basename(work).startsWith('payload-')
  )
    await rm(work, { recursive: true, force: true, maxRetries: 3 })
}
