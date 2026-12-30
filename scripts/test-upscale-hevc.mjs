/** Opt-in real HEVC/4K regression; isolated data, no app launch or source writes. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { sampleScratch } from './upscale-scratch.mjs'
import { pathToFileURL } from 'node:url'
const runtime = process.env.MEDIAGRAB_UPSCALE_RUNTIME || fileURLToPath(new URL('../apps/server/', import.meta.url))
assert.ok(path.isAbsolute(runtime))
const load = file => import(pathToFileURL(path.join(runtime, 'dist', file)).href)
const { Database } = await load('store/db.js')
const { UpscaleService } = await load('upscale/service.js')
const { videoHash } = await load('upscale/pipeline.js')
const { videoBatchSize } = await load('upscale/video-limits.js')

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const fixtureFfmpeg = process.env.UPSCALER_FIXTURE_FFMPEG
if (!path.isAbsolute(fixtureFfmpeg ?? '') || !path.isAbsolute(process.env.MEDIAGRAB_UPSCALE_DIR ?? '')) throw new Error('Set absolute UPSCALER_FIXTURE_FFMPEG and MEDIAGRAB_UPSCALE_DIR')
const reference = process.env.UPSCALER_REFERENCE_VIDEO
if (reference && !path.isAbsolute(reference)) throw new Error('UPSCALER_REFERENCE_VIDEO must be absolute')
const parent = path.join(root, 'artifacts/upscale-validation'); await mkdir(parent, { recursive: true })
const directory = await mkdtemp(path.join(parent, 'hevc-'))
const db = Database.open(path.join(directory, 'test.db'))
const workspaceDir = path.join(directory, 'tasks')
let service = new UpscaleService(db, { workspaceDir })
const report = { date: new Date().toISOString(), directory, cases: [] }
const fixture = (args) => execFileSync(fixtureFfmpeg, ['-v', 'error', '-nostdin', '-n', ...args], { timeout: 120_000, stdio: 'pipe' })
const probeOutput = (file) => JSON.parse(execFileSync(path.join(process.env.MEDIAGRAB_UPSCALE_DIR, 'ffprobe'), ['-v', 'error', '-show_streams', '-of', 'json', file], { encoding: 'utf8' })).streams.find(stream => stream.codec_type === 'video')
const hevc = ['-c:v', 'libx265', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-x265-params', 'pools=1:frame-threads=1:bframes=0:log-level=error', '-tag:v', 'hvc1']
async function execute(input, name, cancel = false) {
  const before = await videoHash(input), grant = await service.authorize(input, directory)
  const start = Date.now(), batches = []
  const task = await service.create({ grant: grant.grant, fileName: name })
  const scratch = {}
  const unsubscribe = service.subscribe(({ task: update }) => {
    if (update.id !== task.id) return
    if (update.stage === 'upscaling' && batches.at(-1) !== update.completedFrames) batches.push(update.completedFrames)
    if (cancel && update.completedFrames >= 3 && update.status === 'running') service.cancel(task.id)
  })
  let result, outputVideo
  try {
    for (;;) {
      sampleScratch(workspaceDir, directory, scratch, task.id)
      result = service.get(task.id)
      if (!['queued', 'running'].includes(result.status)) break
      if (Date.now() - start > 15 * 60_000) throw new Error('Real HEVC regression timed out')
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    await service.close()
    assert.equal(result.status, cancel ? 'cancelled' : 'succeeded', JSON.stringify(result.error))
    assert.equal(await videoHash(input), before, 'source must remain byte-identical')
    if (cancel) {
      await assert.rejects(stat(result.output), { code: 'ENOENT' })
      assert.ok(result.completedFrames >= 3, 'cancel after real 4K inference and encoding progress')
    } else {
      assert.equal(await videoHash(result.output), result.result.sha256)
      outputVideo = probeOutput(result.output)
      const isLarge = result.media.width * 2 > 3840 || result.media.height * 2 > 2160
      assert.equal(outputVideo.codec_name, isLarge ? 'hevc' : 'h264')
      if (isLarge) assert.equal(outputVideo.codec_tag_string, 'hvc1')
      assert.deepEqual([outputVideo.width, outputVideo.height, outputVideo.r_frame_rate, Number(outputVideo.nb_frames)], [result.media.width * 2, result.media.height * 2, result.media.fps, result.media.frames])
      if (result.media.width === 3840) assert.deepEqual(batches, [0, 3], 'four 4K frames must flush as three and one')
    }
    const batchSize = videoBatchSize(result.media)
    assert.ok(scratch.cacheLogicalBytes > 0 && scratch.pngFiles <= 2 * batchSize)
    const leftovers = sampleScratch(workspaceDir, directory, {})
    assert.deepEqual(leftovers, [])
    service = new UpscaleService(db, { workspaceDir })
    assert.equal((await service.thumbnail(task.id)).subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
    assert.equal(service.get(task.id).status, result.status, '4K history must survive restart')
    const item = { task: result, outputVideo, batches, scratch, batchSize, leftovers, elapsedSeconds: (Date.now() - start) / 1000, sourceSha256: before }
    report.cases.push(item); console.log(JSON.stringify(item, null, 2))
    return result
  } finally { unsubscribe() }
}
try {
  report.capability = (await service.capabilities()).capability
  assert.equal(report.capability.available, true, report.capability.reason)
  const aac = path.join(directory, 'hevc-aac.mp4')
  fixture(['-f', 'lavfi', '-i', 'testsrc2=size=128x72:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-frames:v', '26', '-t', String(26 / 24), '-c:a', 'aac', ...hevc, aac])
  assert.match((await execute(aac, 'hevc-aac-2x.mp4')).result.audioSha256, /^SHA256=[a-f0-9]{64}$/)
  const sample = path.join(directory, 'hevc-4k-sample.mp4')
  fixture([...(reference ? ['-i', reference] : ['-f', 'lavfi', '-i', 'testsrc2=size=3840x2160:rate=60']), '-map', '0:v:0', '-an', '-frames:v', '4', ...hevc, '-color_trc', 'bt709', '-color_primaries', 'bt709', '-colorspace', 'bt709', sample])
  const result = await execute(sample, 'hevc-8k-2x.mp4')
  assert.deepEqual([result.media.width, result.media.height, result.media.frames], [3840, 2160, 4])
  if (reference) {
    const grant = await service.authorize(reference, directory)
    report.referenceAdmission = { input: reference, media: grant.media }
    await execute(reference, 'reference-cancelled-2x.mp4', true)
  }
  report.passed = true
} finally {
  await service.close(); db.close()
  await writeFile(path.join(directory, 'report.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(`HEVC regression report: ${path.join(directory, 'report.json')}`)
}
