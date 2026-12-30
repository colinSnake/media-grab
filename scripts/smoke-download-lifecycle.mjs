// Real loopback API, WS, SQLite, file vault, extractor subprocess and FFmpeg.
// Only extractor output and the upstream media server are local fixtures.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, mkdir, rm, writeFile, realpath } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { buildApp } from '../apps/server/dist/app.js'
import { defaultAppConfig } from '../packages/shared/dist/index.js'
import { Database } from '../apps/server/dist/store/db.js'
import { CredentialVault } from '../apps/server/dist/accounts/credential-vault.js'

const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'mg-live-')))
const file = name => path.join(root, name)
const dbPath = file('smoke.db'), output = file('outputs'), extractor = file('fixture-extractor')
const vault = file('task-sources')
process.env.DATA_DIR = root
process.env.MEDIAGRAB_TASK_DATA_DIR = file('tasks')
const ui = process.argv.includes('--ui')
const terminal = ui ? createInterface({ input: process.stdin, output: process.stdout }) : null
const config = { ...defaultAppConfig(), savePath: output, ytDlpPath: extractor, ffmpegPath: process.env.UPSCALER_FIXTURE_FFMPEG || 'ffmpeg' }
const media = file('sample.mp4')
const requests = [], events = []
const upstream = createServer(async (req, res) => {
  requests.push(req.url)
  const bytes = await readFile(media)
  res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': bytes.length })
  res.end(bytes)
})
let app, host, ws
const noPrivate = text => assert.doesNotMatch(text, /sample-secret|xsec_token|cdn-private/)
async function start() {
  app = await buildApp({ config, dbPath, logger: false })
  host = await app.listen({ host: '127.0.0.1', port: 0 })
  ws = new WebSocket(host.replace('http:', 'ws:') + '/api/ws')
  ws.onmessage = event => events.push(event.data)
  await once(ws, 'open')
  console.log('core', host)
}
async function stop() {
  if (ws?.readyState === 1) { ws.close(); await once(ws, 'close') }
  await app?.close()
}
async function api(url, method = 'GET', body) {
  const res = await fetch(host + '/api/' + url, { method, ...(body && { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }) })
  const text = await res.text()
  noPrivate(text)
  assert.ok(res.ok, url + ' ' + res.status + ' ' + text)
  return text ? JSON.parse(text) : null
}
async function enqueue(item, token, stable = false) {
  const input = 'https://www.douyin.com/share/view?item=' + item + '&xsec_token=sample-secret-' + token + (stable ? '&stable=yes' : '')
  const parsed = await api('media/parse', 'POST', { input })
  return api('tasks', 'POST', { input, platform: parsed.platform, streamId: parsed.streams[0].id, mode: 'video+audio', title: parsed.title, start: false })
}
async function finished(id) {
  for (let i = 0; i < 200; i++) {
    const task = await api('tasks/' + id)
    if (['success', 'fail'].includes(task.status)) return task
    await delay(100)
  }
  throw new Error('timeout')
}
try {
  await mkdir(output)
  execFileSync(config.ffmpegPath, ['-v','error','-f','lavfi','-i','testsrc2=size=320x180:rate=24','-f','lavfi','-i','sine=frequency=440','-t','1','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',media])
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  const url = 'http://127.0.0.1:' + upstream.address().port + '/video?sig=cdn-private'
  await writeFile(extractor, [
    '#!/usr/bin/env node',
    'if (process.argv.includes("--version")) { console.log("2026.12.30"); process.exit() }',
    'const input = new URL(process.argv.at(-1)), params = input.searchParams',
    'const item = params.get("item"), token = params.get("xsec_token")',
    'if (!item || !token) process.exit(1)',
    'console.log(JSON.stringify({id: params.has("stable") ? item : undefined, title: "Sample " + item, formats:[{format_id:"main", width:320, height:180, vcodec:"avc1", acodec:"aac", url:' + JSON.stringify(url) + '}]}))',
  ].join('\n'), { mode: 0o700 })
  await start()
  if (ui) {
    await terminal.question('Queue two samples, then press Enter to restart.\n')
  } else {
    const a = await enqueue('1', 'a'), b = await enqueue('2', 'b')
    assert.notEqual(a.task.id, b.task.id)
    assert.equal((await enqueue('1', 'a')).deduplicated, true)
  }
  const initial = await api('tasks')
  assert.equal(initial.length, 2)
  assert.equal(initial[0].input, initial[1].input)
  console.log('queued two distinct ids with same display URL', initial.map(x => x.id))
  const keep = initial.find(x => x.title === 'Sample 2'), drop = initial.find(x => x.title === 'Sample 1')
  await stop()
  const db = Database.open(dbPath)
  noPrivate(JSON.stringify(db.prepare('SELECT snapshot FROM tasks').all()))
  db.close()
  noPrivate(await readFile(path.join(vault, 'credentials.vault'), 'utf8'))
  await start()
  assert.equal((await api('tasks')).length, 2)
  if (ui) await terminal.question('Remove Sample 1 and start Sample 2, then press Enter.\n')
  else {
    await api('tasks/' + drop.id, 'DELETE')
    await api('tasks/' + keep.id + '/start', 'POST')
  }
  assert.deepEqual((await api('tasks')).map(t => t.id), [keep.id])
  const done = await finished(keep.id)
  assert.equal(done.status, 'success', done.error)
  assert.equal(done.files.length, 2)
  const outputs = []
  for (const item of done.files) {
    const target = path.join(output, item.fileName)
    const tracks = JSON.parse(execFileSync('ffprobe', ['-v','error','-show_entries','stream=codec_name','-of','json',target])).streams.map(track => track.codec_name)
    assert.deepEqual(tracks, item.kind === 'video' ? ['h264','aac'] : ['aac'])
    execFileSync(config.ffmpegPath, ['-v','error','-xerror','-i',target,'-f','null','-'])
    const bytes = await readFile(target)
    outputs.push({ name: item.fileName, tracks, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })
  }
  console.log('outputs', JSON.stringify(outputs))
  if (ui) await terminal.question('Capture history, then press Enter.\n')
  await api('tasks/' + keep.id, 'DELETE')
  for (const item of outputs) assert.equal((await readFile(path.join(output, item.name))).length, item.bytes)
  const old = await enqueue('3', 'old', true)
  const sourceVault = new CredentialVault(vault)
  sourceVault.delete(old.task.id)
  await api('tasks/' + old.task.id + '/start', 'POST')
  assert.match((await finished(old.task.id)).error, /重新解析/)
  const refreshed = await enqueue('3', 'new', true)
  assert.equal(refreshed.task.id, old.task.id)
  assert.match(sourceVault.get(old.task.id), /sample-secret-new/)
  await api('tasks/' + old.task.id + '/retry', 'POST')
  assert.equal((await finished(old.task.id)).status, 'success')
  await api('tasks/' + old.task.id, 'DELETE')
  assert.equal(sourceVault.get(old.task.id), null)
  // A real filesystem error after the SQLite intent must be recoverable on the next boot.
  const pending = (await enqueue('4', 'delete', true)).task
  const { rename } = await import('node:fs/promises')
  const blob = path.join(vault, 'credentials.vault')
  await rename(blob, blob + '.backup')
  await mkdir(blob)
  const failed = await fetch(host + '/api/tasks/' + pending.id, { method: 'DELETE' })
  assert.equal(failed.status, 500)
  noPrivate(await failed.text())
  assert.equal((await api('tasks')).length, 1)
  await stop()
  await rm(blob, { recursive: true })
  await rename(blob + '.backup', blob)
  await start()
  console.log('Recovered pending removal after filesystem error and restart')
  assert.deepEqual(await api('tasks'), [])
  assert.deepEqual(JSON.parse(await readFile(path.join(vault, 'credentials.vault'), 'utf8')), {})
  noPrivate(events.join(''))
  assert.ok(events.some(msg => msg.includes('task-removed')))
  assert.ok(events.some(msg => msg.includes('task-update')))
  console.log('PASS', { requests: requests.length, wsMessages: events.length, snapshotsClean: true, reauthorized: true, vaultEmpty: true, historyDeletionKeptFiles: true })
} finally {
  terminal?.close()
  await stop()
  upstream.close()
  await rm(root, { recursive: true, force: true })
}
