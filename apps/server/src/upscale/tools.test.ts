import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmod, mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
const control = vi.hoisted(() => ({ arch: 'arm64', image: true, repair: true, hevc: true, probeH264: true, probeHevc: true, hevcEncoder: true }))
vi.mock('./process.js', () => ({ Processes: class {
  async run(file: string, args: string[]): Promise<string> {
    if (args.includes('-decoders') && path.basename(file) === 'ffprobe') return `${control.probeH264 ? 'h264' : ''} ${control.probeHevc ? 'hevc' : ''} aac png mjpeg rawvideo`
    if (args.includes('-decoders')) return `${control.image ? 'h264 aac png mjpeg rawvideo' : 'h264 aac png'}${control.hevc ? ' hevc' : ''}`
    if (args.includes('-demuxers')) return control.image ? 'D mov D image2 D image2pipe D rawvideo' : 'D mov D image2pipe'
    if (args.includes('-muxers')) return control.image ? 'E mp4 E image2 E image2pipe E rawvideo' : 'E mp4 E image2pipe'
    if (args.includes('-encoders')) return `libx264 png rawvideo${control.hevcEncoder ? ' hevc_videotoolbox' : ''}`
    if (args.includes('-filters')) return 'scale pad crop'
    return file === '/usr/bin/lipo' ? control.arch : 'fixture-version'
  }
} }))
vi.mock('./repair-capability.js', () => ({ repairCapability: async () => ({ repairAvailable: control.repair, repairReason: control.repair ? undefined : '未安装图片修补模型' }) }))
import { capability, model, sha256 } from './tools.js'
let root: string
beforeEach(async () => { root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'upscale-tools-'))); vi.stubEnv('MEDIAGRAB_UPSCALE_DIR', root); control.arch = 'arm64'; control.image = true; control.repair = true; control.hevc = true; control.probeH264 = true; control.probeHevc = true; control.hevcEncoder = true })
afterEach(async () => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); await rm(root, { recursive: true, force: true }) })
async function fixture() {
  await mkdir(path.join(root, 'models'))
  const files: Record<string, string> = {}, versions: Record<string, string> = {}
  for (const name of ['ffmpeg', 'ffprobe', 'realesrgan-ncnn-vulkan', `models/${model}.bin`, `models/${model}.param`]) {
    await writeFile(path.join(root, name), 'fixture', { mode: 0o755 }); files[name] = await sha256(path.join(root, name)); versions[name] = 'fixture-version'
  }
  await writeFile(path.join(root, 'manifest.json'), JSON.stringify({ target: 'darwin-arm64', model, files, versions }))
}
describe.runIf(process.platform === 'darwin' && process.arch === 'arm64')('dependency capability checks', () => {
  it('reports a missing packaged upscale directory as an unavailable engine, not a filesystem exception', async () => {
    vi.stubEnv('MEDIAGRAB_UPSCALE_DIR', path.join(root, 'not-staged'))
    const result = (await capability()).capability
    expect(result.available).toBe(false)
    expect(result.reason).toContain('未找到超分依赖目录')
    expect(result.reason).not.toContain('ENOENT')
  })
  it('reports missing dependencies instead of fabricating availability', async () => { expect((await capability()).capability.available).toBe(false) })
  it('rejects stale tool bundles without HEVC before authorizing videos', async () => {
    await fixture(); control.hevc = false
    expect((await capability()).capability).toMatchObject({ available: false, reason: expect.stringMatching(/H.265|HEVC/) })
  })
  it.each(['h264', 'hevc'])('rejects a mixed bundle whose FFprobe lacks %s even when FFmpeg supports it', async (codec) => {
    await fixture()
    if (codec === 'hevc') control.probeHevc = false
    else control.probeH264 = false
    const result = (await capability()).capability
    expect(result.available).toBe(false)
    expect(result.reason).toMatch(/FFprobe.*H.264.*H.265|FFprobe.*H.265.*H.264/)
  })
  it('rejects bundles missing HEVC hardware encoding before reporting the engine ready', async () => {
    await fixture(); control.hevcEncoder = false
    expect((await capability()).capability).toMatchObject({ available: false, reason: expect.stringMatching(/HEVC|H.265/) })
  })
  it('allows trusted H.264-only validation even when the new processing dependencies are unavailable', async () => {
    await fixture(); control.hevcEncoder = false; control.hevc = false; control.probeHevc = false
    expect((await capability()).capability.available).toBe(false)
    await rm(path.join(root, 'ffmpeg'))
    await rm(path.join(root, 'realesrgan-ncnn-vulkan'))
    await rm(path.join(root, `models/${model}.bin`))
    const result = await capability(new AbortController().signal, 'validation')
    expect(result.capability.available).toBe(true)
    expect(result.tools?.ffprobe).toBe(path.join(root, 'ffprobe'))
  })
  it('does not bypass FFprobe integrity checks in validation-only mode', async () => {
    await fixture(); await writeFile(path.join(root, 'ffprobe'), 'tampered')
    const result = await capability(new AbortController().signal, 'validation')
    expect(result.capability.available).toBe(false)
    expect(result.capability.reason).toMatch(/SHA-256.*ffprobe/)
    expect(result.tools).toBeUndefined()
  })
  it('rejects validation tools that cannot decode either supported video codec', async () => {
    await fixture(); control.probeH264 = false; control.probeHevc = false
    expect((await capability(new AbortController().signal, 'validation')).tools).toBeUndefined()
  })
  it('disables only repair when the model/native runtime is missing', async () => { await fixture(); control.repair = false; expect((await capability()).capability).toMatchObject({ available: true, imageAvailable: true, repairAvailable: false, repairReason: '未安装图片修补模型' }) })
  it('keeps video capability when an older runtime lacks image formats', async () => { await fixture(); control.image = false; expect((await capability()).capability).toMatchObject({ available: true, imageAvailable: false }) })
  it('rejects mismatched target/model, missing weights, invalid hashes and architecture', async () => {
    await fixture(); expect((await capability()).capability.available).toBe(true)
    control.arch = 'x86_64'; expect((await capability()).capability.reason).toContain('arm64'); control.arch = 'arm64'
    const manifestPath = path.join(root, 'manifest.json'), original = await readFile(manifestPath, 'utf8'), m = JSON.parse(original)
    await writeFile(manifestPath, JSON.stringify({ ...m, target: 'win32-x64' })); expect((await capability()).capability.reason).toContain('不匹配')
    await writeFile(manifestPath, JSON.stringify({ ...m, model: 'wrong-x4' })); expect((await capability()).capability.available).toBe(false)
    await writeFile(manifestPath, original); await writeFile(path.join(root, `models/${model}.param`), 'tampered'); expect((await capability()).capability.reason).toContain('SHA-256')
    await rm(path.join(root, `models/${model}.bin`)); expect((await capability()).capability.available).toBe(false)
    await chmod(path.join(root, 'ffmpeg'), 0o600); expect((await capability()).capability.available).toBe(false)
  })
})
it('explicitly limits unverified platforms', async () => {
  vi.stubGlobal('process', { ...process, platform: 'linux', arch: 'x64' })
  expect((await capability()).capability.reason).toContain('Apple Silicon')
})
