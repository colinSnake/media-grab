import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { inspect, inspectImage, supportedImage, supportedMedia, validateUpscaledImage } from './probe.js'
import type { Processes } from './process.js'
import type { Tools } from './tools.js'

// Metadata from the reported 852×480 download; preserve its rounded 30 fps
// duration and AAC track so SAR compatibility cannot hide a timeline regression.
function downloadedVideo(sar: string | undefined = '640:639') {
  return {
    streams: [
      {
        codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p',
        width: 852, height: 480, sample_aspect_ratio: sar,
        r_frame_rate: '30/1', avg_frame_rate: '22768000/758933',
        nb_frames: '1423', start_time: '0.000000', duration: '47.433312',
        color_transfer: 'bt709', color_primaries: 'bt709', color_space: 'bt709', field_order: 'progressive',
      },
      { codec_type: 'audio', codec_name: 'aac', channels: 2, start_time: '0.000000', duration: '47.466667' },
    ],
    format: { duration: '47.466667' },
  }
}

const tools = { ffprobe: 'fixture', ffmpeg: 'fixture', engine: 'fixture', models: 'fixture' } satisfies Tools
const temporary: string[] = []
afterEach(async () => { await Promise.all(temporary.splice(0).map((folder) => rm(folder, { recursive: true, force: true }))) })
function inspection(probe: Parameters<typeof supportedMedia>[0]) {
  return { run: async () => JSON.stringify(probe) } as unknown as Processes
}

describe('video pixel aspect ratio admission', () => {
  it('accepts the reported download without changing its dimensions, timing or metadata', () => {
    const probe = downloadedVideo(), before = structuredClone(probe)
    expect(supportedMedia(probe)).toEqual({ width: 852, height: 480, fps: '30/1', frames: 1423, duration: 1423 / 30, audio: true })
    expect(probe).toEqual(before)
  })
  it.each(['1:1', '2:2', '1000:1000', '640:639', '639:640', '1001:1000', '1000:1001', '501:500', '500:501', ' 640:639 '])('accepts equivalent or near-square SAR %s within a symmetric 0.2%% limit', (sar) => {
    expect(supportedMedia(downloadedVideo(sar)).width).toBe(852)
  })
  it.each(['2:1', '1:2', '16:15', '15:16', '1003:1000', '1000:1003', '500:499', '499:500'])('rejects truly non-square SAR %s with actionable context', (sar) => {
    expect(() => supportedMedia(downloadedVideo(sar))).toThrow(/方形像素/)
    expect(() => supportedMedia(downloadedVideo(sar))).toThrow(sar)
    expect(() => supportedMedia(downloadedVideo(sar))).toThrow(/转换/)
  })
  it.each(['0:1', '1:0', '0:0', '-1:-1', 'NaN:1', 'Infinity:Infinity', '1.5:1.5', '1:1:1', '1/1', '9007199254740993:9007199254740992'])('rejects invalid or unsafe SAR %s', (sar) => {
    expect(() => supportedMedia(downloadedVideo(sar))).toThrow(/像素/)
  })
  it.each([undefined, '', 'N/A'])('continues to accept unspecified input SAR %s', (sar) => {
    const probe = downloadedVideo(); probe.streams[0]!.sample_aspect_ratio = sar
    expect(supportedMedia(probe).width).toBe(852)
  })
  it.each(['1:1', '2:2'])('accepts only provably square output SAR %s', (sar) => {
    expect(supportedMedia(downloadedVideo(sar), true).width).toBe(852)
  })
  it.each(['640:639', '639:640', '501:500', '500:501', undefined, '', 'N/A'])('does not apply input tolerance to output SAR %s', (sar) => {
    const probe = downloadedVideo(); probe.streams[0]!.sample_aspect_ratio = sar
    expect(() => supportedMedia(probe, true)).toThrow(/像素/)
  })
  it('uses the same tolerance during source inspection', async () => {
    const probe = downloadedVideo()
    await expect(inspect('input.mp4', tools, inspection(probe))).resolves.toEqual(probe)
  })
  it('keeps output inspection strict even after normalizing doubled dimensions', async () => {
    const probe = downloadedVideo()
    Object.assign(probe.streams[0]!, { width: 1704, height: 960 })
    await expect(inspect('candidate.mp4', tools, inspection(probe), true)).rejects.toThrow(/像素/)
    probe.streams[0]!.sample_aspect_ratio = '1:1'
    await expect(inspect('candidate.mp4', tools, inspection(probe), true)).resolves.toEqual(probe)
  })
  it.each([
    { color_transfer: 'smpte2084' }, { avg_frame_rate: '29/1' },
    { width: 3842 }, { field_order: 'tt' }, { tags: { rotate: '90' } },
  ])('does not let near-square SAR bypass other video boundaries: %j', (change) => {
    const probe = downloadedVideo(); Object.assign(probe.streams[0]!, change)
    expect(() => supportedMedia(probe)).toThrow()
  })
})

describe('4K HEVC video admission', () => {
  function fishVideo() {
    return { streams: [{ codec_type: 'video', codec_name: 'hevc', pix_fmt: 'yuv420p', width: 3840, height: 2160,
      sample_aspect_ratio: '1:1', r_frame_rate: '60/1', avg_frame_rate: '60/1', nb_frames: '1202',
      start_time: '0.000000', duration: '20.033333', color_transfer: 'bt709', color_primaries: 'bt709', color_space: 'bt709',
    }], format: { duration: '20.033333' } }
  }
  it('accepts the reported 4K 60 fps HEVC download without resampling or changing metadata', async () => {
    const probe = fishVideo(), before = structuredClone(probe)
    expect(supportedMedia(probe)).toEqual({ width: 3840, height: 2160, fps: '60/1', frames: 1202, duration: 1202 / 60, audio: false })
    await expect(inspect('fish.mp4', tools, inspection(probe))).resolves.toEqual(before)
    expect(probe).toEqual(before)
  })
  it('validates an 8K H.264 output using normalized input limits', async () => {
    const probe = fishVideo()
    Object.assign(probe.streams[0]!, { codec_name: 'h264', width: 7680, height: 4320 })
    await expect(inspect('fish-2x.mp4', tools, inspection(probe), true)).resolves.toEqual(probe)
    await expect(inspect('fish-2x.mp4', tools, inspection(probe))).rejects.toThrow(/尺寸/)
  })
  it.each([{ pix_fmt: 'yuv420p10le' }, { color_transfer: 'smpte2084' }, { color_transfer: 'arib-std-b67' },
    { width: 3842 }, { height: 2162 }, { width: 3839 }, { codec_name: 'av1' }, { avg_frame_rate: '59/1' },
  ])('does not let HEVC bypass bit-depth, HDR, size, codec or frame-rate checks: %j', (change) => {
    const probe = fishVideo(); Object.assign(probe.streams[0]!, change)
    expect(() => supportedMedia(probe)).toThrow()
  })
  it('validates 8K HEVC/hvc1 output with the expected codec and original timing', async () => {
    const probe = fishVideo()
    Object.assign(probe.streams[0]!, { codec_name: 'hevc', codec_tag_string: 'hvc1', width: 7680, height: 4320 })
    await expect(inspect('fish-hevc-2x.mp4', tools, inspection(probe), 'hevc')).resolves.toEqual(probe)
  })
  it.each(['hev1', 'avc1', undefined])('rejects HEVC output with an incompatible or missing Apple playback tag: %s', async (tag) => {
    const probe = fishVideo()
    Object.assign(probe.streams[0]!, { codec_name: 'hevc', codec_tag_string: tag, width: 7680, height: 4320 })
    await expect(inspect('fish-hevc-2x.mp4', tools, inspection(probe), 'hevc')).rejects.toThrow(/hvc1/)
  })
  it('does not accept H.264 when HEVC is required for a newly encoded output', async () => {
    const probe = fishVideo()
    Object.assign(probe.streams[0]!, { codec_name: 'h264', width: 7680, height: 4320 })
    await expect(inspect('fish-2x.mp4', tools, inspection(probe), 'hevc')).rejects.toThrow(/HEVC|H.265/)
  })
  it('does not accept HEVC when H.264 was selected for a smaller output', () => {
    const probe = fishVideo()
    Object.assign(probe.streams[0]!, { codec_tag_string: 'hvc1' })
    expect(() => supportedMedia(probe, 'h264')).toThrow(/H.264/)
  })
  it.each(['h264', 'hevc'])('preserves recovery validation for already published %s output', async (codec) => {
    const probe = fishVideo()
    Object.assign(probe.streams[0]!, { codec_name: codec, codec_tag_string: codec === 'hevc' ? 'hvc1' : 'avc1', width: 7680, height: 4320 })
    await expect(inspect('recovered.mp4', tools, inspection(probe), true)).resolves.toEqual(probe)
  })
})

describe('image admission and output validation', () => {
  it('rejects EXIF-rotated JPEGs during material inspection', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'upscale-exif-')); temporary.push(folder)
    const file = path.join(folder, 'rotated.jpg')
    const tiff = Buffer.from('49492a0008000000010012010300010000000600000000000000', 'hex')
    const exif = Buffer.concat([Buffer.from('Exif\0\0'), tiff]), segment = Buffer.alloc(4)
    segment.writeUInt16BE(0xffe1); segment.writeUInt16BE(exif.length + 2, 2)
    await writeFile(file, Buffer.concat([Buffer.from([0xff, 0xd8]), segment, exif, Buffer.from([0xff, 0xda])]))
    const processFixture = { run: async () => JSON.stringify({ streams: [{ codec_type: 'video', codec_name: 'mjpeg', width: 96, height: 64 }], format: {} }) } as unknown as Processes
    const probe = await inspectImage(file, tools, processFixture)
    expect(() => supportedImage(probe)).toThrow(/EXIF.*方向|方向.*EXIF/)
  })
  it('validates exact large 2× PNG outputs without applying input admission limits', () => {
    const output = { streams: [{ codec_type: 'video', codec_name: 'png', width: 4100, height: 32 }], format: {} }
    expect(() => validateUpscaledImage(output, 4100, 32)).not.toThrow()
    expect(() => validateUpscaledImage(output, 4096, 32)).toThrow(/尺寸/)
    expect(() => validateUpscaledImage({ ...output, streams: [...output.streams, { codec_type: 'audio' }] }, 4100, 32)).toThrow()
  })
})
