import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { runtimeDigest, verifyRuntime } from './yt-dlp-layout.mjs'

test('only Mac targets ship the verified directory distribution', async () => {
  const { ytDlp } = JSON.parse(await readFile(new URL('./ci-media-tools.json', import.meta.url)))
  for (const [target, asset] of Object.entries(ytDlp.assets)) {
    assert.equal(asset.name.endsWith('.zip'), target.startsWith('darwin-'))
    assert.match(asset.sha256, /^[a-f0-9]{64}$/)
  }
})

test('verifies bundled libraries, including names, missing files and unexpected files', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mg-libraries-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const runtime = path.join(dir, '_internal')
  await verifyRuntime(dir, {})
  await assert.rejects(verifyRuntime(dir, { runtimeSha256: 'a'.repeat(64) }))
  await mkdir(runtime)
  await assert.rejects(runtimeDigest(runtime))
  await writeFile(path.join(runtime, 'Python'), 'one')
  await assert.rejects(verifyRuntime(dir, {}))
  const info = { runtimeSha256: await runtimeDigest(runtime) }
  await verifyRuntime(dir, info)
  await writeFile(path.join(runtime, 'Python'), 'two')
  await assert.rejects(verifyRuntime(dir, info))
  await writeFile(path.join(runtime, 'Python'), 'one')
  await writeFile(path.join(runtime, 'extra'), 'one')
  await assert.rejects(verifyRuntime(dir, info))
  await rm(path.join(runtime, 'Python'))
  await assert.rejects(verifyRuntime(dir, info))
})
