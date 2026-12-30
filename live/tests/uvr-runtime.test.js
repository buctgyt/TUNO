import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import runtime from '../../desktop/separation/runtime.cjs'
import model from '../../desktop/separation/model.json' with {type:'json'}

test('UVR runtime selection and preflight in an isolated profile', async t=>{
  const base=await mkdtemp(path.join(tmpdir(),'tuno-runtime-test-'))
  const env={LOCALAPPDATA:base,NODE_ENV:'development'}
  const devCache=path.join(base,'.benchmark-cache','vocal-separation')
  const local=path.join(base,'TUNO','vocal-runtime')
  const script=path.join(base,'infer.py')
  const options={env,devCache,script,run:async()=>({stdout:''})}
  const expect=(o,code)=>assert.rejects(runtime.prepareRuntime({...options,...o}), e=>{
    assert.equal(e.code,code)
    assert.ok(!e.message.includes(base) && !e.message.includes('.benchmark-cache'))
    return true
  })
  t.after(()=>import('node:fs/promises').then(fs=>fs.rm(base,{recursive:true,force:true})))
  await mkdir(devCache,{recursive:true})
  await expect({},'RUNTIME_NOT_CONFIGURED')
  await expect({development:true},'PYTHON_NOT_FOUND')
  await expect({env:{...env,TUNO_SEPARATION_HOME:devCache}},'RUNTIME_NOT_CONFIGURED')
  await mkdir(path.join(local,'env','Scripts'),{recursive:true})
  await expect({},'PYTHON_NOT_FOUND')
  await writeFile(path.join(local,'env','Scripts','python.exe'),'fixture')
  await expect({},'MODEL_NOT_FOUND')
  await writeFile(path.join(local,model.filename),'invalid digest')
  await expect({},'SCRIPT_NOT_FOUND')
  await writeFile(script,'fixture')
  await expect({},'MODEL_HASH_MISMATCH')
  const failure=code=>Object.assign(Error('private diagnostics'),{code})
  await expect({run:async()=>{throw failure(42)}},'PYTHON_UNSUPPORTED')
  await expect({run:async()=>{throw failure(43)}},'DEPENDENCY_MISSING')
  await expect({run:async file=>{if(file==='ffmpeg')throw failure('ENOENT')}},'FFMPEG_NOT_FOUND')
  await expect({env:{...env,TUNO_SEPARATION_HOME:path.join(base,'absent')}},'RUNTIME_NOT_CONFIGURED')
})
