import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { bundleUpscaleLayout } from './upscale-release-support.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const [, , option, app] = process.argv
assert.ok(!option || (option === '--app' && app), 'Usage: node scripts/accept-upscale.mjs [--app /absolute/path.app]')
const layout = app && bundleUpscaleLayout(app)
const tools = layout ? layout.directory : process.env.MEDIAGRAB_UPSCALE_DIR
const model = layout ? path.join(layout.mediaTools, '../inpainting/lama.onnx') : process.env.MEDIAGRAB_INPAINT_MODEL
const runtime = layout ? path.dirname(layout.node) : undefined
const fixture = process.env.UPSCALER_FIXTURE_FFMPEG
for (const value of [tools, model, fixture]) assert.ok(path.isAbsolute(value ?? ''), 'Specify absolute local tools, model and fixture FFmpeg')
const parent = path.join(root, 'artifacts/upscale-validation')
mkdirSync(parent, { recursive: true })
const dir = mkdtempSync(path.join(parent, 'accept-'))
console.log('Evidence:', dir)
const env = {
  ...process.env, MEDIAGRAB_UPSCALE_DIR: tools, MEDIAGRAB_INPAINT_MODEL: model,
  MEDIAGRAB_UPSCALE_RUNTIME: runtime, MEDIAGRAB_IMAGE_RUNTIME: runtime,
  MEDIA_TOOLS_DIR: layout?.mediaTools, MEDIAGRAB_TASK_DATA_DIR: undefined,
  UPSCALER_REFERENCE_VIDEO: undefined, UPSCALER_REFERENCE_FULL: undefined,
  UPSCALER_TEST_CASES: 'synthetic,pixel-aspect,unsupported,cancel', UPSCALER_LONG_VIDEO: '1',
  UPSCALER_IMAGE_REPEAT: '5', UPSCALER_IMAGE_STRESS: '1',
}
const report = { scope: app ? 'installed test app' : 'source', results: [] }
for (const script of ['test-upscale', 'test-upscale-hevc', 'test-upscale-image']) {
  const start = Date.now()
  const log = path.join(dir, script + '.log')
  try {
    const stdout = execFileSync(layout?.node ?? process.execPath, ['scripts/' + script + '.mjs'], {
      cwd: root, encoding: 'utf8', env, maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'],
    })
    writeFileSync(log, stdout)
    const result = { script, seconds: (Date.now() - start) / 1000, evidence: stdout.trim().split('\n').at(-1) }
    console.log(result)
    report.results.push(result)
  } catch (error) {
    writeFileSync(log, error.stdout ?? '')
    console.error('Failed:', script, log)
    report.results.push({ script, failed: true })
    process.exitCode = 1
  }
  writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 2) + '\n')
}
