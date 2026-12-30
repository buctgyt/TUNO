import test from 'node:test'
import assert from 'node:assert/strict'
import { pitchHz, historyFrame, MIC_PITCH_VERSION as version } from '../audio/microphone-frame.js'
import { createPitchSeries, compareMelody } from '../melody/compare.js'
import { createVocalAnalysis } from '../vocal-analysis.js'

test('new sessions trust voiced and explicit silence even when legacy evidence disagrees', () => {
  const opts={rate:48000, firstSample:0, startSec:0, samples:48000, hop:256,
    clarity:.9,minHz:60,maxHz:1500,algorithmVersion:version}
  const a={sample:1024,hz:null,midi:null,clarity:.83,algorithmVersion:version,
    correctedF0:220,voicingState:'voiced',octaveCorrection:-1,octaveStep:false}
  const b={...a,sample:1280,hz:440,clarity:1,midi:69,correctedF0:null,voicingState:'unvoiced',octaveCorrection:0}
  const series=createPitchSeries(opts), report=createVocalAnalysis(opts)
  for(const row of [a,b]) { series.push(row); report.push(row) }
  const curve=series.finish(), notes=report.finish()
  assert.deepEqual([...curve.correctedF0],[220,NaN])
  assert.deepEqual([...curve.pitches],[57,NaN])
  assert.deepEqual([...curve.octaveCorrections],[-1,0])
  assert.equal(notes.validFrames,1)
  assert.deepEqual(notes.observedHz,[220,220])
  assert.equal(historyFrame(b,version).midi,null)
  assert.equal(historyFrame(a,version).midi,57)
})

test('unversioned sessions retain legacy hz even with a nested v1.10.1 decision; mixed versions fail', () => {
  const old={sample:1024,hz:440,midi:69,clarity:.99,vocal:{correctedHz:220,voiced:true}}
  const limits={clarity:.9,minHz:60,maxHz:1500}
  assert.equal(pitchHz(old,undefined,limits),440)
  assert.equal(historyFrame(old,undefined),old)
  assert.throws(()=>pitchHz(old,version,limits),/版本/)
  assert.throws(()=>pitchHz({...old,correctedF0:220},undefined,limits),/版本/)
  assert.throws(()=>pitchHz({...old,algorithmVersion:version,voicingState:'unvoiced',correctedF0:440},version),/不一致/)
})

test('old canonical recordings retain two states; only certified frames enter note scoring', () => {
  const oldVersion='mpm-v1.10.1/decision-1'
  const silent={voicingState:'unvoiced',correctedF0:null,algorithmVersion:oldVersion}
  assert.equal(pitchHz(silent,oldVersion),null)
  assert.equal(pitchHz({...silent,voicingState:'voiced',correctedF0:440},oldVersion),440)
  assert.throws(()=>pitchHz({...silent,voicingState:'uncertain'},oldVersion))
  function score(states, algorithmVersion=version) {
    const series=createPitchSeries({rate:1000,hop:10,samples:1000,firstSample:0,startSec:0,algorithmVersion})
    for(let i=0;i<100;i++) {
      const state=states(i)
      series.push({algorithmVersion,voicingState:state,correctedF0:state==='voiced'?440:null,
        sample:5+i*10,octaveCorrection:0,octaveStep:false})
    }
    return compareMelody({events:[{name:'A4',midi:69,start:0,duration:1}]},series.finish(),[],
      {confirmed:true,edgeMs:0})
  }
  assert.equal(score(()=>'uncertain').summary.evaluated,0)
  assert.equal(score(()=>'uncertain','mpm-v1.10.1/weak-gate-2').summary.evaluated,0)
  assert.equal(score(()=>'uncertain','mpm-v1.10.1/octave-peaks-3').summary.evaluated,0)
  assert.equal(score(()=>'unvoiced').notes[0].status,'漏唱')
  const partial=score(i=>i<5?'uncertain':'voiced')
  assert.equal(partial.notes[0].status,'命中')
  assert.ok(Math.abs(partial.summary.coverage-1)<1e-10)
})
