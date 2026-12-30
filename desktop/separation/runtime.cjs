const fs = require('node:fs/promises')
const { constants, createReadStream } = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const model = require('./model.json')

const guidance = '请准备 64 位 Python（推荐 3.13）和 FFmpeg，在 TUNO 安装目录运行 resources/app/desktop/separation/setup.ps1。默认组件位置为 %LOCALAPPDATA%/TUNO/vocal-runtime。重新打开 TUNO 后点击「提取人声」复查。'
const messages = {
  RUNTIME_NOT_CONFIGURED: '尚未配置可用的人声分离目录。',
  RUNTIME_UNREADABLE: '无法读取分离组件，请检查目录和文件权限。',
  PYTHON_NOT_FOUND: '组件目录缺少 env/Scripts/python.exe。',
  PYTHON_UNSUPPORTED: '需要可运行的 64 位 Python 3.11 或更高版本。',
  DEPENDENCY_MISSING: 'NumPy 或 ONNX Runtime 未正确安装，请重新运行配置脚本。',
  FFMPEG_NOT_FOUND: '无法运行 FFmpeg，请将 ffmpeg.exe 加入 PATH。',
  MODEL_NOT_FOUND: '缺少人声分离模型 ' + model.filename + '。',
  MODEL_HASH_MISMATCH: '模型校验失败，请重新配置模型。',
  SCRIPT_NOT_FOUND: '缺少人声分离脚本，请修复或重新安装 TUNO。',
}
class SetupError extends Error {
  constructor(code) { super(messages[code] + ' ' + guidance); this.code = code }
}
function knownCache(file) { return path.normalize(file).split(path.sep).some(part => part.toLowerCase() === '.benchmark-cache') }
async function inspect(file, directory, missing) {
  try {
    const info = await fs.stat(file)
    if (!(directory ? info.isDirectory() : info.isFile())) throw new SetupError(missing)
    await fs.access(file, constants.R_OK)
  } catch (error) {
    if (error instanceof SetupError) throw error
    throw new SetupError(['ENOENT','ENOTDIR'].includes(error.code) ? missing : 'RUNTIME_UNREADABLE')
  }
}
async function prepareRuntime({ development = false, env = process.env,
  devCache = path.resolve(__dirname,'../../.benchmark-cache/vocal-separation'),
  script = path.join(__dirname,'infer.py'), run = promisify(execFile), signal } = {}) {
  const explicit = env.TUNO_SEPARATION_HOME
  let base = explicit || (env.LOCALAPPDATA && path.join(env.LOCALAPPDATA,'TUNO','vocal-runtime'))
  if (development && !explicit && (!base || !(await fs.stat(path.join(base,model.filename)).catch(e => {
    if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw new SetupError('RUNTIME_UNREADABLE')
    return null
  })))) base = devCache
  if (!base || !path.isAbsolute(base) || (!development && knownCache(base))) throw new SetupError('RUNTIME_NOT_CONFIGURED')
  await inspect(base,true,'RUNTIME_NOT_CONFIGURED')
  const python = path.join(base,'env','Scripts','python.exe'), weights = path.join(base,model.filename)
  for (const [file,missing] of [[python,'PYTHON_NOT_FOUND'],[weights,'MODEL_NOT_FOUND'],[script,'SCRIPT_NOT_FOUND']]) {
    await inspect(file,false,missing)
    if (!development && knownCache(await fs.realpath(file))) throw new SetupError('RUNTIME_NOT_CONFIGURED')
  }
  const options = { windowsHide:true,timeout:20000,signal }
  // Test native extensions in the same isolated interpreter used by infer.py.
  const probe = 'import sys, struct\nif sys.version_info < (3,11) or struct.calcsize("P") != 8: sys.exit(42)\ntry:\n import numpy, onnxruntime\n assert numpy.__version__ == "2.4.4" and onnxruntime.__version__ == "1.23.2"\nexcept Exception: sys.exit(43)'
  try { await run(python,['-I','-c',probe],options) }
  catch (e) { throw new SetupError(e.code === 43 ? 'DEPENDENCY_MISSING' : 'PYTHON_UNSUPPORTED') }
  try { await run('ffmpeg',['-version'],options) }
  catch { throw new SetupError('FFMPEG_NOT_FOUND') }
  const hash = createHash('sha256')
  try { for await (const chunk of createReadStream(weights,{signal})) hash.update(chunk) }
  catch { throw new SetupError('RUNTIME_UNREADABLE') }
  if (hash.digest('hex') !== model.sha256) throw new SetupError('MODEL_HASH_MISMATCH')
  return { python, weights, script }
}
module.exports = { prepareRuntime, SetupError }
