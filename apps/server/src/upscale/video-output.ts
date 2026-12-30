import type { UpscaleMedia } from '@mediagrab/shared'
import { localInput } from './probe.js'
import type { Processes } from './process.js'
import type { Tools } from './tools.js'

export type VideoOutputCodec = 'h264' | 'hevc'
// 8K H.264 can be valid yet fail the system hardware decoder. Keep ordinary
// outputs compatible with existing H.264 workflows; use Apple HEVC above 4K.
export function videoOutputCodec(media: Pick<UpscaleMedia, 'width' | 'height'>): VideoOutputCodec {
  return media.width * 2 > 3840 || media.height * 2 > 2160 ? 'hevc' : 'h264'
}
export function videoEncodingArgs(codec: VideoOutputCodec): string[] {
  return codec === 'hevc'
    ? ['-c:v', 'hevc_videotoolbox', '-allow_sw', '0', '-profile:v', 'main', '-tag:v', 'hvc1', '-b:v', '40M', '-maxrate', '80M', '-bufsize', '160M', '-bf', '0']
    : ['-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-maxrate', '80M', '-bufsize', '160M', '-x264-params', 'rc-lookahead=8:sync-lookahead=0', '-threads', '4', '-bf', '0']
}

/** Fail before expensive inference if this machine cannot encode the required size. */
export async function checkVideoEncoder(input: string, media: UpscaleMedia, tools: Tools, processes: Processes): Promise<void> {
  if (videoOutputCodec(media) !== 'hevc') return
  try {
    await processes.run(tools.ffmpeg, ['-v', 'error', '-xerror', ...localInput, '-i', input, '-map', '0:v:0', '-an', '-frames:v', '1',
      '-vf', `scale=${media.width * 2}:${media.height * 2}:out_range=tv:out_color_matrix=bt709,setsar=1`,
      '-flags:v', '+global_header', ...videoEncodingArgs('hevc'), '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-f', 'null', '-'], 4096, { timeoutMs: 30_000 })
  } catch (error) {
    processes.signal.throwIfAborted()
    throw new Error(`当前设备无法硬件编码 ${media.width * 2}×${media.height * 2} HEVC（H.265）成片；请关闭占用视频编码器的程序后重试，或选择较低分辨率素材。不会降帧、缩小尺寸或回退到不兼容的 H.264。`, { cause: error })
  }
}
