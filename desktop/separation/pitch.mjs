import { open, writeFile } from 'node:fs/promises'
import { createVocalAnalysis } from '../../live/vocal-analysis.js'
import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { parentPort, workerData } from 'node:worker_threads'
import { createAnalyzer, HOP, WINDOW } from '../../live/audio/pitch.js'
import { defaults } from '../../src/audio/pitch/mpm.js'

// The separator writes canonical stereo PCM16 WAV. Stream both samples and frame records.
export async function vocalPitch(dir) {
  const wav = await open(path.join(dir, 'Vocals.wav'), 'r')
  let writer
  try {
    const header = Buffer.alloc(44)
    await wav.read(header, 0, 44, 0)
    const rate = header.readUInt32LE(24)
    if (
      header.toString('ascii', 36, 40) !== 'data' ||
      header.readUInt16LE(22) !== 2 ||
      header.readUInt16LE(34) !== 16
    )
      throw Error('不支持的分离轨道格式')
    writer = await open(path.join(dir, 'pitch.jsonl'), 'wx')
    const size = header.readUInt32LE(40),
      analyzer = createAnalyzer(rate)
    const analysis = createVocalAnalysis({ rate, samples: size / 4, hop: HOP, clarity: defaults.clarityThreshold,
      minHz: defaults.minHz, maxHz: defaults.maxHz })
    const bytes = Buffer.alloc(65536)
    let valid = 0,
      frames = 0
    for (let pos = 0; pos < size; ) {
      const length = Math.min(size - pos, bytes.length)
      let got = 0
      while (got < length) {
        const r = await wav.read(bytes, got, length - got, 44 + pos + got)
        if (!r.bytesRead) throw Error('人声 WAV 不完整')
        got += r.bytesRead
      }
      const pcm = new Float32Array(length / 4)
      for (let i = 0; i < pcm.length; i++)
        pcm[i] =
          (bytes.readInt16LE(4 * i) + bytes.readInt16LE(4 * i + 2)) / 65536
      const rows = analyzer.push(pcm, pos / 4).results.map((f) => {
        const uncertain = f.hz === null || f.octaveStep
        analysis.push(uncertain ? { ...f, hz: null } : f)
        frames++
        if (!uncertain) valid++
        return JSON.stringify({
          sample: f.sample,
          timeSec: f.sample / rate,
          note: f.note,
          midi: f.midi,
          cents: f.cents,
          voiced: f.hz !== null,
          rawHz: f.rawHz,
          hz: f.hz,
          clarity: f.clarity,
          uncertain,
          octaveStep: f.octaveStep,
        })
      })
      if (rows.length) await writer.writeFile(rows.join('\n') + '\n')
      pos += length
    }
    const meta = {
      rate,
      hop: HOP,
      window: WINDOW,
      algorithm: 'Pitchy / MPM',
      clarityThreshold: defaults.clarityThreshold,
      minHz: defaults.minHz,
      maxHz: defaults.maxHz,
      frames,
      valid,
      timeOrigin: 'window-center',
    }
    const { notes } = analysis.finish()
    await writeFile(path.join(dir, 'vocal-notes.json'), JSON.stringify(notes))
    meta.segments = notes.length
    await writeFile(path.join(dir, 'pitch-info.json'), JSON.stringify(meta))
    return meta
  } finally {
    await Promise.all([wav.close(), writer?.close()])
  }
}
// Older v1.9 results already contain the observations needed for segmentation.
export async function loadCurve(dir, meta) {
  let notes, analysis
  try {
    notes = JSON.parse(await readFile(path.join(dir, 'vocal-notes.json'), 'utf8'))
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
    analysis = createVocalAnalysis({ ...meta.pitch, samples: meta.inference.samples, clarity: meta.pitch.clarityThreshold })
  }
  const pitches = new Float32Array(meta.pitch.frames)
  let i = 0
  const stream = createReadStream(path.join(dir, 'pitch.jsonl'))
  try {
    for await (const line of createInterface({input: stream, crlfDelay: Infinity})) {
      const f = JSON.parse(line)
      const hz = f.uncertain ? null : f.hz
      analysis?.push({...f, hz})
      pitches[i++] = hz > 0 ? 69 + 12 * Math.log2(hz / 440) : NaN
    }
  } finally {
    stream.destroy()
  }
  if (i !== pitches.length) throw Error('人声音高轨迹不完整')
  return {pitches, notes: notes ?? analysis.finish().notes, rate: meta.pitch.rate, window: meta.pitch.window, hop: meta.pitch.hop}
}
if (parentPort) {
  const task = workerData.curve ? loadCurve(workerData.dir, workerData.meta) : vocalPitch(workerData)
  task.then(result => parentPort.postMessage(result, result.pitches ? [result.pitches.buffer] : []))
}
