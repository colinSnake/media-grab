// Run from a temporary copy of the assembled core, using its Node, SQLite and filesystem.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { defaultAppConfig } from '@mediagrab/shared'
import { createServices } from './dist/services.js'

const savePath = await mkdtemp(path.join(process.env.DATA_DIR, 'downloads-'))
const url = 'https://fixture.invalid/720'
let requests = 0
const services = createServices({
  config: { ...defaultAppConfig(), savePath },
  dbPath: ':memory:',
  fetchImpl: async (input) => {
    requests++
    assert.equal(String(input), url)
    return new Response('fixture')
  },
})
const { downloads } = services
services.media.streamsForDownload = async () => [
  { id: 'video:64', kind: 'video', label: '720P', available: true, combined: false, url, backupUrls: [] },
]

async function finished(id) {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    const task = downloads.get(id)
    if (task.status === 'success' || task.status === 'fail') return task
    await delay(20)
  }
  assert.fail('Download regression timed out')
}

try {
  const request = { platform: 'bilibili', bvid: 'BV1GJ411x7h7', cid: 1, mode: 'video', title: 'clip' }
  await writeFile(path.join(savePath, 'clip.mp4'), 'original', { flag: 'wx' })
  const { task } = await downloads.create({ ...request, qn: 64 })
  const saved = await finished(task.id)
  assert.equal(saved.status, 'success', saved.error)
  assert.equal(saved.fileName, 'clip (2).mp4')
  assert.equal(await readFile(path.join(savePath, 'clip.mp4'), 'utf8'), 'original')
  assert.equal(await readFile(path.join(savePath, saved.fileName), 'utf8'), 'fixture')

  const { task: expired } = await downloads.create({ ...request, qn: 80, title: 'expired', start: false })
  downloads.start(expired.id)
  const failed = await finished(expired.id)
  assert.equal(failed.status, 'fail')
  assert.match(failed.error, /重新解析/)
  downloads.retry(expired.id)
  assert.equal((await finished(expired.id)).status, 'fail')
  // Wait for background cleanup and verify that removing history keeps the files.
  await downloads.remove(task.id)
  await downloads.remove(expired.id)
  assert.equal(requests, 1)
  assert.deepEqual((await readdir(savePath)).sort(), ['clip (2).mp4', 'clip.mp4'])
} finally {
  await services.upscale.close()
  services.close()
}
