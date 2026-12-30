import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import profile from '../../desktop/profile.cjs'

test('desktop data paths keep legacy archives in place and isolate explicitly selected profiles', async (t) => {
  const roaming = await mkdtemp(join(tmpdir(), 'tuno-profile-path-'))
  t.after(() => rm(roaming, { recursive: true, force: true }))
  const paths = new Map()
  let explicit = ''
  const app = {
    commandLine: { getSwitchValue: () => explicit },
    getPath: () => roaming,
    setPath: (k, v) => paths.set(k, v),
  }
  const fresh = profile.productPaths(app),
    legacy = join(roaming, 'Electron', 'TUNO Studio')
  assert.equal(fresh.root, join(roaming, 'TUNO', 'TUNO Studio'))
  await mkdir(legacy, { recursive: true })
  const old = join(legacy, 'legacy-test.txt')
  await writeFile(old, 'unchanged')
  assert.equal(profile.productPaths(app).root, legacy)
  explicit = join(roaming, 'isolated')
  assert.equal(profile.productPaths(app).root, join(explicit, 'TUNO Studio'))
  assert.equal(paths.get('sessionData'), explicit)
  assert.equal(await readFile(old, 'utf8'), 'unchanged')
  explicit = ''
  await mkdir(fresh.root, { recursive: true })
  assert.equal(profile.productPaths(app).root, fresh.root)
})
