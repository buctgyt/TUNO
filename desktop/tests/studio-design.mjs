import assert from 'node:assert/strict'
import {mkdtemp,rm,mkdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {_electron} from 'playwright-core'
import electron from 'electron'
import {installProbe} from './practice-probe.js'
import {go} from './navigate.js'

// Only the generated oscillators reach the recording and monitor.
const profile=await mkdtemp(join(tmpdir(),'tuno-design-'))
const out=resolve('artifacts/safety-1121/ui')
await mkdir(out,{recursive:true})
let app
try {
  const launch=async entry=>{
    app=await _electron.launch({executablePath:electron,args:['--mute-audio','--force-device-scale-factor=1','--user-data-dir='+profile,resolve(entry)]})
    const p=await app.firstWindow()
    p.setDefaultTimeout(8500)
    await p.waitForSelector('#home-page')
    await app.evaluate(({BrowserWindow})=>{
      const win=BrowserWindow.getAllWindows()[0]
      win.webContents.setBackgroundThrottling(false)
      win.setMaximizable(false)
    })
    return p
  }
  if(process.argv[2]){
    const old=await launch(process.argv[2])
    await old.screenshot({path:join(out,'original.png')})
    await app.close()
  }
  const p=await launch('desktop/main.cjs'),errors=[]
  p.on('pageerror',e=>{errors.push(e.message);console.error(e.message)})
  const resize=async(w,h)=>{
    await app.evaluate(({BrowserWindow},size)=>{
      const win=BrowserWindow.getAllWindows()[0]
      if(win.isMaximized())win.unmaximize()
      win.setContentSize(...size)
    },[w,h])
    await p.waitForFunction(w=>Math.abs(innerWidth-w)<=2,w)
    console.log('viewport',await p.evaluate(()=>[innerWidth,innerHeight]))
  }
  const photo=async name=>{
    await p.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))))
    await p.screenshot({path:join(out,name+'.png'),fullPage:true})
    const overflow=await p.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)
    if(overflow>1)errors.push(name+' overflow '+overflow)
    console.log(name,overflow)
  }
  await resize(1140,830)
  await p.waitForSelector('#first-take')
  await photo('home')
  for (const w of [360,640,800]){await resize(w,660);await photo('home-'+w)}
  await resize(1140,830)
  await p.click('#studio-settings')
  await p.selectOption('#appearance-theme','light')
  await p.click('#close-help')
  await photo('light')
  await p.click('#studio-settings')
  await p.selectOption('#appearance-theme','dark')
  await p.click('#close-help')
  await p.evaluate(installProbe)
  await p.evaluate(()=>{
    const probe=practiceProbe, dest=probe.audio.createMediaStreamDestination()
    probe.channels[0].gain.disconnect()
    probe.channels[0].gain.connect(dest)
    probe.set(0,330)
    navigator.mediaDevices.getDisplayMedia=async()=>dest.stream.clone()
  })
  for(const name of ['tools','library','file','live','external']){
    await go(p,name)
    await photo(name)
  }
  await p.click('#take-start')
  await p.waitForSelector('#studio[data-phase=recording]')
  await p.evaluate(()=>{
    const f=practiceProbe.channels[1].osc.frequency, g=practiceProbe.channels[1].gain.gain,t=practiceProbe.audio.currentTime
    for(let i=0;i<140;i++){
      f.linearRampToValueAtTime(220*2**(([0,3,5,7,5,3,0][Math.floor(i/20)]+.16*Math.sin(i*1.5))/12),t+i*.034)
      g.linearRampToValueAtTime(.02+.05*Math.abs(Math.sin(i*.15)),t+i*.034)
    }
  })
  await p.waitForTimeout(4450)
  await photo('recording')
  for(const [w,h] of [[880,570],[400,640]]){
    await resize(w,h)
    await photo('recording-'+w)
    if(!await p.evaluate(()=>document.querySelector('#take-end').getBoundingClientRect().bottom<=innerHeight))errors.push('end button '+w)
  }
  await resize(1140,830)
  await p.click('#take-end')
  await p.waitForSelector('#draft-review')
  await photo('default-mix')
  await p.click('#draft-tracks [data-auto]')
  await p.waitForFunction(()=>document.querySelector('#draft-tracks [role=status]').textContent.includes('已应用'))
  await photo('mix')
  await p.click('#draft-tracks [data-trims] > summary')
  await p.click('#draft-tracks [data-mix-advanced] > summary')
  await photo('mix-controls')
  await p.click('#draft-tracks [data-mix-advanced] > summary')
  await p.click('#draft-tracks [data-trims] > summary')
  await resize(375,720)
  await photo('mix-narrow')
  await resize(1140,830)
  await p.click('#draft-save')
  await p.waitForSelector('#studio[data-phase=idle]')
  await go(p,'home')
  await p.waitForSelector('#recent-takes button')
  await photo('recent')
  await p.click('#recent-takes button')
  await p.waitForSelector('#archive-player')
  await p.click('#recording-mix > summary')
  await photo('replay')
  await p.click('#nav-back')
  await photo('sessions')
  assert.deepEqual(errors,[])
} finally {
  try{await app?.close()}finally{await rm(profile,{recursive:true,force:true,maxRetries:3})}
}
