// Open a real sealed external draft in an isolated profile using synthetic stems.
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {_electron} from 'playwright-core'
import electron from 'electron'
import storage from '../studio-store.cjs'
import {go} from './navigate.js'

const profile=await mkdtemp(join(tmpdir(),'tuno-space-draft-'))
let app
try{
  const store=await storage.storeAt(join(profile,'TUNO Studio'))
  const id=await store.begin({mode:'external',offsetMs:0,devices:{microphone:{contextRate:48000},system:{contextRate:48000,captureChannels:2}}})
  for(const lane of ['microphone','system']){
    const channels=lane==='system'?2:1
    for(let start=0;start<192000;start+=4800){
      const pcm=Buffer.alloc(4800*2*channels)
      for(let i=0;i<4800;i++)for(let c=0;c<channels;c++)pcm.writeInt16LE(Math.round(2800*Math.sin((start+i)*(lane==='system'?.035:.052))),2*(i*channels+c))
      await store.append(id,lane,{start,startSec:start/48000,count:4800,pcm,rows:[]})
    }
  }
  await store.finish(id,'complete')
  app=await _electron.launch({executablePath:electron,args:['--mute-audio','--user-data-dir='+profile,resolve('desktop/main.cjs')]})
  const p=await app.firstWindow()
  await p.waitForSelector('#home-page')
  await go(p,'tools')
  await p.locator('#recovery-list button').click()
  const panel=p.locator('#draft-tracks'),style=panel.locator('select[aria-label="混音风格"]')
  assert.equal(await style.inputValue(),'space-natural')
  assert.equal(await panel.locator('[data-spatial=amount]').inputValue(),'0.42')
  assert.equal(await panel.locator('[data-spatial=decay]').isVisible(),false)
  const draft=()=>p.evaluate(async()=>(await tunoDesktop.studio.list()).drafts[0])
  await p.waitForFunction(async()=>(await tunoDesktop.studio.list()).drafts[0].mix?.gains.preset==='space-natural')
  const revision=(await draft()).mix.revision
  await panel.locator('[data-play]').click()
  await p.waitForFunction(()=>Number(document.querySelector('[data-seek]').value)>.15)
  for(const preset of ['space-enhanced','space-dry','space-natural','space-enhanced'])await style.selectOption(preset)
  assert.equal(await panel.locator('[data-spatial=amount]').inputValue(),'0.68')
  assert.equal((await draft()).mix.revision,revision)
  await p.click('#draft-save')
  await p.waitForFunction(async()=>(await tunoDesktop.studio.list()).sessions[0]?.mix?.gains.preset==='space-enhanced')
  // The file is published before refresh() finishes unlocking navigation.
  await p.waitForSelector('#studio[data-phase=idle]',{state:'attached'})
  await go(p,'sessions')
  await p.locator('.recording-row').first().click()
  assert.equal(await p.locator('#recording-style select').inputValue(),'space-enhanced')
  console.log('New draft default, four playback changes without rerender, save and reopen passed.')
} finally {
  try{await app?.close()}finally{await rm(profile,{recursive:true,force:true,maxRetries:3})}
}
