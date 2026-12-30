import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtemp,
  readFile,
  writeFile,
  readdir,
  rename,
  appendFile,
  rm,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import studio from '../../desktop/studio-store.cjs'
import { createTake } from '../recording.js'

async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'tuno-store-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}
const options = {
  mode: 'external',
  offsetMs: 100,
  devices: { microphone: { contextRate: 8000 }, system: { contextRate: 8000 } },
}
const batch = (start, startSec = 0.01) => ({
  start,
  startSec,
  count: 2,
  rows: [{ t: startSec, hz: 440 }],
  pcm: new Uint8Array([1, 0, 2, 0]),
})
test('reopened solo draft stays private until saved; discard removes audio and analysis', async t => {
  const dir = await temp(t)
  const first = await studio.storeAt(dir)
  const solo = {...options,mode:'solo',devices:{microphone:{contextRate:8000}},offsetMs:0}
  const key = await first.begin(solo)
  await first.append(key,'microphone',batch(20))
  await assert.rejects(first.append(key,'system',batch(20)))
  // Simulate process loss after a durable batch, without finish or interrupt.
  const reopened = await studio.storeAt(dir)
  let catalog = await reopened.list()
  assert.equal(catalog.sessions.length,0)
  assert.equal(catalog.drafts[0].id,key)
  assert.equal(catalog.drafts[0].status,'partial')
  assert.deepEqual(Object.keys(catalog.drafts[0].tracks),['microphone'])
  const preview = await readFile(await reopened.media('draft',key,'microphone'))
  assert.equal(preview.readUInt32LE(40),4)
  await reopened.saveDraft(key)
  assert.deepEqual(await readFile(await reopened.media('session',key,'microphone')),preview)
  const other = await reopened.begin(solo)
  await reopened.append(other,'microphone',batch(0))
  await reopened.finish(other,'complete')
  await reopened.discardDraft(other)
  catalog = await reopened.list()
  assert.deepEqual(catalog.sessions.map(s=>s.id),[key])
  assert.deepEqual(catalog.drafts,[])
  assert.deepEqual(await readdir(join(dir,'sessions')),[key])
})
test('pause compacts PCM and pitch timestamps on both capture clocks without filling the pause', async () => {
  const writes = []
  const api = {append:async (_,lane,b) => writes.push({lane,...b}), finish:async()=>({})}
  const writer = createTake({api,id:'fixture',mode:'external',startMs:0,onError:assert.fail})
  function send(key,rate,start,ms,hz) {
    writer.packet(key,{start,end:start+rate/10,results:[{sample:start,end:start+1,hz,
      ...(key==='microphone' && {pitch:{correctedF0:hz, voicingState:'voiced'}})}],
      recordingPcm:new Float32Array(rate/10).fill(.25)},rate,{originMs:0,observedMs:ms})
  }
  for(const [key,rate] of [['microphone',8000],['system',16000]]) send(key,rate,0,100,440)
  writer.pause(100)
  send('microphone',8000,800,200,220)
  writer.resume(1100)
  for(const [key,rate] of [['microphone',8000],['system',16000]]) send(key,rate,rate*1.1,1200,330)
  await writer.finish('complete')
  for(const lane of ['microphone','system']) {
    const [a,b] = writes.filter(w=>w.lane===lane)
    assert.equal(b.start,a.start+a.count)
    assert.ok(Math.abs(b.startSec-.1)<1e-6)
    assert.equal(b.rows.filter(r=>r.hz)[0].hz,330)
    assert.ok(b.rows.some(r=>r.gap))
  }
})
test('committed WAV preserves missing samples, alignment, calibration and paged analysis', async (t) => {
  const dir = await temp(t),
    s = await studio.storeAt(dir),
    key = await s.begin(options)
  await s.anchor(key, { startMs: 10, referenceSec: 0, wallOriginMs: 12345 })
  await s.append(key, 'microphone', batch(100))
  await s.append(key, 'microphone', batch(105))
  await assert.rejects(() => s.append(key, 'microphone', batch(102)))
  await s.append(key, 'system', batch(400, 0.03))
  const m = await s.finish(key, 'complete')
  assert.equal(m.status, 'complete')
  assert.equal(m.tracks.microphone.samples, 7)
  assert.equal(m.duration, 0.01 + 7 / 8000 + 0.1)
  const bytes = await readFile(await s.media('draft', key, 'microphone'))
  assert.equal(bytes.readUInt32LE(40), 14)
  assert.deepEqual(
    [...new Int16Array(bytes.buffer, bytes.byteOffset + 44, 7)],
    [1, 2, 0, 0, 0, 1, 2],
  )
  const mix = await s.mixDraft(key,{system:1,microphone:1})
  const saved = await s.saveDraft(key,mix.revision)
  assert.equal((await s.page(key, 'microphone', 0)).length, 2)
  await assert.rejects(() => s.page('../library', 'system', 0))
  assert.deepEqual((await (await studio.storeAt(dir)).list()).sessions[0], saved)
})

test('reopening a pending recording repairs WAV length and skips an incomplete analysis line', async (t) => {
  const dir = await temp(t),
    s = await studio.storeAt(dir),
    key = await s.begin(options)
  await s.append(key, 'microphone', batch(0))
  const draft = join(dir, 'sessions', '.pending-' + key)
  // An interrupted pre-1.11 recording used this directory name.
  await rename(join(dir, 'sessions', '.capture-' + key), draft)
  const legacy = JSON.parse(await readFile(join(draft,'session.json')))
  delete legacy.output
  await writeFile(join(draft,'session.json'),JSON.stringify(legacy))
  await appendFile(join(draft, 'microphone.wav'), Buffer.from([9]))
  await appendFile(join(draft, 'analysis', 'microphone-0.jsonl'), '{"t":')
  const recovered = await studio.storeAt(dir),
    { sessions } = await recovered.list()
  assert.equal(sessions.length, 1)
  assert.equal(sessions[0].status, 'partial')
  const wave = await readFile(
    await recovered.media('session', key, 'microphone'),
  )
  assert.equal(wave.length, 48)
  assert.equal(wave.readUInt32LE(40), 4)
  assert.equal((await recovered.page(key, 'microphone', 0)).length, 1)
  assert.deepEqual(await readdir(join(dir, 'sessions')), [key])
})
test('removing an import preserves session audio; exporting twice never replaces an existing export', async (t) => {
  const dir = await temp(t),
    target = await temp(t),
    s = await studio.storeAt(dir)
  const original = join(dir, 'reference.wav')
  await writeFile(original, studio.wavHeader(44100, 0))
  const track = await s.importFile(original, 'Song', 'Original')
  await s.edit(track.id, 'Song', 'Instrumental')
  const key = await s.begin({ ...options, mode: 'file', refId: track.id })
  await s.append(key, 'microphone', batch(0))
  await s.append(key, 'system', { ...batch(0), pcm: undefined })
  await s.finish(key, 'complete')
  await s.saveDraft(key)
  await s.remove('music', track.id)
  const dest = await s.exportSession(key, target)
  assert.deepEqual(
    await readFile(join(dest, 'reference.wav')),
    await readFile(original),
  )
  await assert.rejects(() => s.exportSession(key, target))
  await assert.rejects(() => s.remove('music', '../'))
})
test('recording trims pre-roll samples and pitch centers and writes a short final batch', async () => {
  const writes = []
  const take = createTake({
    api: {
      append: async (...args) => writes.push(args),
      finish: async () => ({}),
    },
    id: 'test',
    mode: 'file',
    startMs: 50,
    onError: assert.fail,
  })
  const data = {
    start: 0,
    end: 100,
    recordingPcm: new Float32Array(100).fill(0.5),
    results: [
      { sample: 20, hz: 440 },
      { sample: 70, hz: 440, pitch: {voicingState:'voiced', correctedF0:440} },
    ],
  }
  take.packet('microphone', data, 1000, { originMs: 0, observedMs: 100 })
  take.packet('system', { ...data, recordingPcm: undefined }, 1000, {
    originMs: 0,
    observedMs: 100,
  })
  await take.finish('complete')
  assert.equal(writes.length, 2)
  const b = writes[0][2]
  assert.equal(b.start, 50)
  assert.equal(b.startSec, 0)
  assert.equal(b.pcm.length, 100)
  assert.equal(b.rows.filter((r) => r.hz).length, 1)
  assert.equal(writes[1][2].pcm, undefined)
  take.packet('microphone', data, 1000, { originMs: 0 })
  assert.equal(writes.length, 2)
})
test('slow disk stops recording with bounded outstanding batches', async () => {
  let issue,
    reason,
    written = 0
  const api = {
    append: async () => {
      written++
    },
    finish: async (_, r) => {
      reason = r
    },
  }
  const take = createTake({
    api,
    id: 'test',
    mode: 'external',
    startMs: 0,
    onError: (e) => {
      issue = e
    },
  })
  for (let i = 0; i < 20; i++)
    take.packet(
      'microphone',
      {
        start: i * 512,
        end: (i + 1) * 512,
        results: [],
        recordingPcm: new Float32Array(512),
      },
      1000,
      { originMs: 0, observedMs: i * 512 + 512 },
    )
  await assert.rejects(() => take.finish('complete'))
  assert.ok(issue)
  assert.equal(reason, issue.message)
  assert.equal(written, 12)
})

test('cancelling before PCM discards only the empty draft; a corrupt catalog entry stays isolated', async (t) => {
  const dir = await temp(t),
    s = await studio.storeAt(dir)
  const empty = await s.begin(options)
  assert.equal(await s.finish(empty, 'cancelled', true), null)
  assert.equal((await s.list()).sessions.length, 0)
  const key = await s.begin(options)
  await s.append(key, 'microphone', batch(5))
  assert.equal((await s.finish(key, 'interrupted', true)).status, 'partial')
  await s.saveDraft(key,(await s.mixDraft(key,{microphone:1,system:1})).revision)
  await writeFile(join(dir, 'sessions', key, 'session.json'), 'corrupt')
  const other = await s.begin(options)
  await s.append(other, 'microphone', batch(0))
  await s.finish(other, 'interrupted')
  await s.saveDraft(other,(await s.mixDraft(other,{microphone:1,system:1})).revision)
  const catalog = await s.list()
  assert.deepEqual(
    catalog.sessions.map((m) => m.id),
    [other],
  )
  assert.ok(catalog.warnings.some((w) => w.includes(key)))
})
