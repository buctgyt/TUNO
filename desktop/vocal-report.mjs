import { open, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parentPort, workerData } from 'node:worker_threads'
import { createAnalyzer, HOP, WINDOW } from '../live/audio/pitch.js'
import { defaults } from '../src/audio/pitch/mpm.js'
import { isMicrophonePitchVersion, LEGACY_PITCH_VERSION } from '../live/audio/microphone-frame.js'
import { createVocalAnalysis } from '../live/vocal-analysis.js'
import { createPitchSeries } from '../live/melody/compare.js'

// TUNO v1.6 produces a canonical 44-byte PCM16 mono WAV. Read it only when saved F0 is absent.
export async function buildReport(dir, createAnalysis = createVocalAnalysis, allowLegacyWav = false) {
  const m = JSON.parse(await readFile(join(dir, 'session.json'), 'utf8'))
  const mic = m.tracks.microphone,
    config = m.parameters?.pitch || {}
  const options = {
    algorithmVersion: config.algorithmVersion,
    rate: mic.rate / (1 + (m.mix?.clockPpm?.microphone || 0) / 1e6),
    hop: config.hop ?? HOP,
    samples: mic.samples,
    firstSample: mic.firstSample ?? 0,
    startSec: mic.startSec ?? 0,
    clarity:
      config.clarity ??
      m.devices?.microphone?.clarityThreshold ??
      defaults.clarityThreshold,
    minHz: config.minHz ?? defaults.minHz,
    maxHz: config.maxHz ?? defaults.maxHz,
  }
  if (config.algorithmVersion !== undefined && !isMicrophonePitchVersion(config.algorithmVersion))
    throw Error('不支持的麦克风音高判决版本')
  let analysis = createAnalysis(options)
  const warnings = []
  const files = await readdir(join(dir, 'analysis')).catch((e) => {
    if (e.code === 'ENOENT') return []
    throw e
  })
  const pages = files
    .map((f) => /^microphone-(\d+)\.jsonl$/.exec(f))
    .filter(Boolean)
    .map((m) => Number(m[1]))
    .sort((a, b) => a - b)
  for (const page of pages) {
    const lines = (
      await readFile(
        join(dir, 'analysis', 'microphone-' + page + '.jsonl'),
        'utf8',
      )
    ).split('\n')
    let malformed = 0
    for (let i = 0; i < lines.length - 1; i++) {
      let row
      try {
        row = JSON.parse(lines[i])
      } catch {
        /* Mark a discontinuity below. */
      }
      if (!row || typeof row !== 'object') {
        malformed++
        analysis.push({ gap: true })
        continue
      }
      analysis.push(row)
    }
    if (malformed)
      warnings.push('第 ' + page + ' 页跳过 ' + malformed + ' 条不完整指标')
    if (lines.at(-1)) warnings.push('第 ' + page + ' 页末行不完整')
  }
  let result = analysis.finish(),
    source = 'saved-mpm'
  if (isMicrophonePitchVersion(config.algorithmVersion) && !result.frames && mic.samples >= WINDOW)
    warnings.push('未保存可用的实时音高帧')
  if (!result.frames && mic.samples > 0 && !m.mix && config.algorithmVersion === undefined) {
    if (!allowLegacyWav && createAnalysis === createPitchSeries) {
      try {
        const cached = JSON.parse(await readFile(join(dir,'vocal-report.json'),'utf8'))
        allowLegacyWav = cached.sessionId === m.id && cached.source === 'wav-mpm' &&
          (cached.algorithmVersion ?? LEGACY_PITCH_VERSION) === LEGACY_PITCH_VERSION
      } catch (e) { if (e.code !== 'ENOENT' && !(e instanceof SyntaxError)) throw e }
    }
    if (!allowLegacyWav) throw Error('缺少旧版音高帧，请在练习报告点击「重新分析」以使用麦克风录音')
    source = 'wav-mpm'
    const file = await open(join(dir, 'microphone.wav'), 'r')
    try {
      const header = Buffer.alloc(44)
      await file.read(header, 0, 44, 0)
      if (
        header.toString('ascii', 0, 4) !== 'RIFF' ||
        header.toString('ascii', 36, 40) !== 'data' ||
        header.readUInt16LE(20) !== 1 ||
        header.readUInt16LE(22) !== 1 ||
        header.readUInt16LE(34) !== 16 ||
        header.readUInt32LE(24) !== mic.rate
      )
        throw Error('麦克风 WAV 格式与 Session 不一致')
      const samples = Math.min(
        mic.samples,
        header.readUInt32LE(40) / 2,
        Math.floor(((await file.stat()).size - 44) / 2),
      )
      analysis = createAnalysis({
        ...options,
        hop: HOP,
        samples,
        firstSample: 0,
      })
      const mpm = createAnalyzer(mic.rate, options.clarity)
      const bytes = Buffer.alloc(32768)
      for (let s = 0; s < samples; ) {
        const count = Math.min(bytes.length / 2, samples - s)
        const { bytesRead } = await file.read(bytes, 0, 2 * count, 44 + 2 * s)
        if (bytesRead !== 2 * count)
          throw Error('读取麦克风 WAV 时遇到不完整样点')
        const pcm = Float32Array.from(
          { length: count },
          (_, i) => bytes.readInt16LE(i * 2) / 32768,
        )
        for (const f of mpm.push(pcm, s).results) analysis.push(f)
        s += count
      }
      result = analysis.finish()
    } finally {
      await file.close()
    }
  }
  const covered = (result.frames * result.hop) / result.rate
  if (
    mic.samples > 0 &&
    mic.samples / mic.rate - covered >
      Math.max(0.15, (0.02 * mic.samples) / mic.rate)
  )
    warnings.push('部分时间缺少检测帧')
  if (m.status === 'partial') warnings.push('这次录音只保存了部分内容')
  return {
    ...result,
    algorithmVersion: config.algorithmVersion ?? LEGACY_PITCH_VERSION,
    sessionId: m.id,
    source,
    offsetMs: m.offsetMs ?? 0,
    warnings,
  }
}
if (parentPort && workerData?.vocalDir) {
  buildReport(
    workerData.vocalDir,
    workerData.series ? createPitchSeries : createVocalAnalysis,
    workerData.allowLegacyWav,
  )
    .then((v) => parentPort.postMessage(v))
    .catch((e) => {
      throw e
    })
}
