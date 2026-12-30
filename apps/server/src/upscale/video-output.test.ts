import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pipeline } from './pipeline.js'
import type { Processes } from './process.js'
import type { Tools } from './tools.js'

const directories: string[] = []
afterEach(async () => { await Promise.all(directories.splice(0).map(folder => rm(folder, { recursive: true, force: true }))) })
const tools = { ffmpeg: '/fixture/ffmpeg', ffprobe: '/fixture/ffprobe', engine: '/fixture/engine', models: '/fixture/models' } satisfies Tools

// Stop at the process boundary before inference: these tests inspect the real
// pipeline's encoding command, not a separately reconstructed command builder.
async function encodingCommand(width: number, height: number, failPreflight = false) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'upscale-codec-')); directories.push(directory)
  const input = path.join(directory, 'input.mp4'), work = path.join(directory, 'work')
  await writeFile(input, 'fixture source'); await mkdir(work)
  const starts: string[][] = [], preflights: string[][] = []
  const probe = { streams: [{ codec_type: 'video', codec_name: 'hevc', pix_fmt: 'yuv420p', width, height,
    sample_aspect_ratio: '1:1', r_frame_rate: '60/1', avg_frame_rate: '60/1', nb_frames: '2', start_time: '0', duration: '0.033333',
    color_transfer: 'bt709', color_primaries: 'bt709', color_space: 'bt709' }], format: { duration: '0.033333' } }
  const processes = {
    signal: new AbortController().signal,
    run: async (_file: string, args: string[]) => {
      if (args.includes('-show_frames')) return JSON.stringify({ frames: [{ best_effort_timestamp_time: '0' }, { best_effort_timestamp_time: '0.016667' }] })
      if (args.includes('-show_packets')) return JSON.stringify({ packets: [{ dts_time: '0' }, { dts_time: '0.016667' }] })
      if (args.includes('-show_streams')) return JSON.stringify(probe)
      preflights.push(args)
      if (failPreflight) throw new Error('hardware encoder unavailable')
      return ''
    },
    start: (_file: string, args: string[]) => {
      starts.push(args)
      if (starts.length === 2) throw new Error('encoder command captured')
      return { child: { stdin: { end() {} } } }
    },
  } as unknown as Processes
  const error = await pipeline(input, work, tools, processes, () => {}).then(() => undefined, error => error as Error)
  return { starts, preflights, error }
}

describe('playback-compatible upscale video encoding', () => {
  it.each([[128, 72], [1920, 1080]])('keeps H.264 for %ix%i input with at most 4K output', async (width, height) => {
    const { starts, preflights, error } = await encodingCommand(width, height)
    expect(error?.message).toBe('encoder command captured')
    expect(starts[1]).toEqual(expect.arrayContaining(['-c:v', 'libx264', '-framerate', '60/1', '-bf', '0']))
    expect(starts[1]).not.toContain('hevc_videotoolbox')
    expect(preflights).toEqual([])
  })
  it.each([[3840, 2160], [1922, 1080], [1920, 1082]])('uses hardware HEVC/hvc1 without dropping frames or resizing %ix%i input', async (width, height) => {
    const { starts, preflights, error } = await encodingCommand(width, height)
    expect(error?.message).toBe('encoder command captured')
    expect(starts[1]).toEqual(expect.arrayContaining(['-c:v', 'hevc_videotoolbox', '-tag:v', 'hvc1', '-allow_sw', '0', '-framerate', '60/1', '-bf', '0']))
    expect(starts[1]).not.toContain('libx264')
    expect(starts[1]).not.toContain('-r')
    expect(preflights).toHaveLength(1)
    expect(preflights[0]).toEqual(expect.arrayContaining(['-frames:v', '1', '-flags:v', '+global_header', '-c:v', 'hevc_videotoolbox', '-allow_sw', '0', '-f', 'null']))
  })
  it('rejects unavailable 8K hardware encoding before starting inference rather than falling back to H.264', async () => {
    const { starts, error } = await encodingCommand(3840, 2160, true)
    expect(error?.message).toMatch(/HEVC|H.265/)
    expect(starts).toEqual([])
  })
})
