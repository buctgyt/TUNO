import test, {afterEach} from 'node:test'
import assert from 'node:assert/strict'
import {microphone, systemAudio, defaultOutput} from '../audio/sources.js'

afterEach(() => { delete globalThis.tunoDesktop })
function track(kind, readyState = 'live') {
  return {kind, readyState, stop() { this.readyState = 'ended' }}
}
function stream(...tracks) {
  return { getTracks: () => [...tracks], getVideoTracks: () => tracks.filter(t => t.kind === 'video'),
    getAudioTracks: () => tracks.filter(t => t.kind === 'audio'),
    removeTrack(t) { tracks = tracks.filter(item => item !== t) } }
}
test('loopback stops and removes video before returning live audio; only requests display media', async () => {
  globalThis.tunoDesktop = {windowsLoopback: true}
  const video = track('video'), audio = track('audio')
  const result = await systemAudio.acquire('ignored', {getDisplayMedia(options) {
    assert.ok(options.video)
    assert.ok(options.audio)
    return stream(video, audio)
  }})
  assert.deepEqual(result.getTracks(), [audio])
  assert.equal(video.readyState, 'ended')
  assert.equal(audio.readyState, 'live')
})
test('no loopback audio releases screen track and rejects', async () => {
  globalThis.tunoDesktop = {windowsLoopback: true}
  const video = track('video')
  await assert.rejects(systemAudio.acquire('', {getDisplayMedia:async()=>stream(video)}), /音频轨道/)
  assert.equal(video.readyState,'ended')
})
test('web cannot initiate loopback; desktop cancellation propagates without microphone fallback', async () => {
  await assert.rejects(systemAudio.acquire('', {}), /Windows/)
  globalThis.tunoDesktop = {windowsLoopback:true}
  const error = new DOMException('cancelled','NotAllowedError')
  await assert.rejects(systemAudio.acquire('',{getDisplayMedia:async()=>{throw error}}), e=>e===error)
})
test('microphone retains exact device selection and default-output identity handles redaction', async () => {
  const options = await microphone.acquire('mic-id',{getUserMedia: async options => options})
  assert.deepEqual(options.audio.deviceId,{exact:'mic-id'})
  assert.equal(defaultOutput([{kind:'audioinput', deviceId:'default',groupId:'mic'}]),null)
  assert.equal(defaultOutput([{kind:'audiooutput',deviceId:'default',groupId:'speaker'}]),'speaker')
})
