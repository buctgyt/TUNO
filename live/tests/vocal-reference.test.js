import test from 'node:test'
import assert from 'node:assert/strict'
import {compareMelody} from '../melody/compare.js'

test('原唱按音段的实际中位音高比较，保留滑音待确认和手动对齐门控',()=>{
  const series = {
    start:0,end:4,hop:10,rate:1000,frames:400,
    times:Float64Array.from({length:400},(_,i)=>i/100),
    pitches:Float32Array.from({length:400},(_,i)=>69.25+.15*Math.sin(2*Math.PI*5*i/100))
  }
  const score={events:[
    {name:'A4',midi:69.25,start:.5,duration:1},
    {name:'A4',midi:69,start:1.5,duration:1,referenceReason:'原唱滑音'},
    {name:'A4',midi:69,start:2.5,duration:1,referenceReason:'原唱待确认'}
  ]}
  const options={offset:.25,speed:2}
  assert.equal(compareMelody(score,series,[],options).summary.evaluated,0)
  const {notes,summary}=compareMelody(score,series,[],{...options,confirmed:true})
  assert.equal(notes[0].start,.5)
  assert.equal(notes[0].end,1)
  assert.equal(notes[0].status,'命中')
  assert.ok(Math.abs(notes[0].cents)<6)
  assert.deepEqual(notes.slice(1).map(n=>n.status),['待确认','待确认'])
  assert.equal(summary.evaluated,1)
  assert.equal(summary.pending,2)
})
