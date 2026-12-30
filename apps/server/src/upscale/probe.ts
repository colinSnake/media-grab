import type { UpscaleMedia } from '@mediagrab/shared'
import { limits, type Tools } from './tools.js'
import { Processes } from './process.js'
import { jpegExifOrientation } from './jpeg-exif.js'
import { videoLimits } from './video-limits.js'
import type { VideoOutputCodec } from './video-output.js'

// Force the MOV/MP4 demuxer, disable external data references and network protocols.
export const localInput = ['-protocol_whitelist', 'file,pipe', '-f', 'mov', '-enable_drefs', '0', '-use_absolute_path', '0', '-threads', '2']
// Half-millisecond input rounding plus ffprobe's decimal-print rounding.
const inputTimelineTolerance = 0.000501
export interface ProbeStream {
  codec_type?: string; codec_name?: string; codec_tag_string?: string; pix_fmt?: string; width?: number; height?: number
  r_frame_rate?: string; avg_frame_rate?: string; nb_read_frames?: string; nb_frames?: string; duration?: string
  color_transfer?: string; color_primaries?: string; color_space?: string; sample_aspect_ratio?: string
  field_order?: string; color_range?: string; start_time?: string; channels?: number; sample_rate?: string
  tags?: Record<string, string>; side_data_list?: Array<{ rotation?: number; side_data_type?: string }>
}
interface Probe { streams: ProbeStream[]; format: { duration?: string; format_name?: string }; chapters?: unknown[] }
export function rate(value: string): number {
  const [n, d = '1'] = value.split('/')
  return Number(n) / Number(d)
}
export function supportedImage(probe: Probe): UpscaleMedia {
  const videos = probe.streams.filter((s) => s.codec_type === 'video')
  if (videos.length !== 1 || probe.streams.length !== 1 || (probe.chapters?.length ?? 0) > 0) throw new Error('仅支持单张 PNG 或 JPEG 图片')
  const image = videos[0]!
  if (!['png', 'mjpeg'].includes(image.codec_name ?? '')) throw new Error('图片格式仅支持 PNG、JPG 或 JPEG')
  if (image.tags?.orientation && Number(image.tags.orientation) !== 1) throw new Error(`暂不支持带 EXIF 方向（${image.tags.orientation}）的图片，请先校正方向并另存为 PNG/JPEG`)
  const width = image.width ?? 0, height = image.height ?? 0
  if (width < 16 || height < 16 || width > limits.maxImageSide || height > limits.maxImageSide || width * height > limits.maxImagePixels) throw new Error('图片尺寸须为 16×16 至 4096×4096，且不超过 800 万像素')
  const frames = Number(image.nb_frames)
  if (Number.isFinite(frames) && frames > 1) throw new Error('暂不支持动图，请先导出为单帧 PNG 或 JPEG')
  if (image.side_data_list?.some((data) => data.side_data_type === 'Display Matrix' || (data.rotation ?? 0) !== 0)) throw new Error('请先校正图片方向并另存后再超分')
  return { width, height, fps: '1/1', frames: 1, duration: 1, audio: false }
}

export async function inspectImage(file: string, tools: Tools, processes: Processes): Promise<Probe> {
  const json = await processes.run(tools.ffprobe, ['-v', 'error', '-protocol_whitelist', 'file', '-f', 'image2', '-pattern_type', 'none', '-show_streams', '-show_format', '-of', 'json', file], 1024 * 1024)
  const probe = JSON.parse(json) as Probe
  if (/\.jpe?g$/i.test(file)) {
    const orientation = await jpegExifOrientation(file)
    if (orientation !== undefined && probe.streams[0]) probe.streams[0].tags = { ...probe.streams[0].tags, orientation: String(orientation) }
  }
  return probe
}

export function validateUpscaledImage(probe: Probe, width: number, height: number): void {
  const videos = probe.streams.filter((stream) => stream.codec_type === 'video')
  if (videos.length !== 1 || probe.streams.length !== 1 || (probe.chapters?.length ?? 0) > 0) throw new Error('成片必须是单张 PNG 图片')
  const image = videos[0]!
  if (image.codec_name !== 'png' || image.width !== width || image.height !== height || (Number.isFinite(Number(image.nb_frames)) && Number(image.nb_frames) !== 1)) {
    throw new Error('超分图片成片尺寸或格式不匹配')
  }
}

// Downloaded MP4s sometimes use a tiny SAR correction to reach an exact DAR
// (e.g. 852×480 at 640:639 displays as 16:9). The PNG inference path keeps
// raster dimensions and the encoder sets SAR=1, so bound the display change
// to 0.2% in either direction. Never apply this input tolerance to output.
function checkPixelAspectRatio(value: string | undefined, output: boolean): void {
  const sar = value?.trim()
  if ((!sar || sar === 'N/A') && !output) return
  if (sar && /^\d+:\d+$/.test(sar)) {
    const [n, d] = sar.split(':').map(Number)
    if (Number.isSafeInteger(n) && Number.isSafeInteger(d) && n! > 0 && d! > 0) {
      const deviation = Math.abs(n! - d!) / Math.min(n!, d!)
      if (deviation <= (output ? 0 : 0.002)) return
    }
  }
  if (output) throw new Error(`成片须为方形像素（1:1），当前像素宽高比：${sar || '未知'}`)
  throw new Error(`仅支持方形像素或偏差不超过 0.2% 的近方形像素，当前像素宽高比：${sar}；请先按显示比例转换为方形像素（1:1）后重试`)
}

export function supportedMedia(probe: Probe, output: boolean | VideoOutputCodec = false): UpscaleMedia {
  const videos = probe.streams.filter((s) => s.codec_type === 'video')
  const audios = probe.streams.filter((s) => s.codec_type === 'audio')
  if (videos.length !== 1 || audios.length > 1 || probe.streams.length !== videos.length + audios.length || (probe.chapters?.length ?? 0) > 0) throw new Error('仅支持单视频轨、无音轨或单 AAC 音轨；不支持字幕、章节、数据或多轨')
  const v = videos[0]!
  const expectedCodec = typeof output === 'string' ? output : undefined
  if (!(expectedCodec ? v.codec_name === expectedCodec : ['h264', 'hevc'].includes(v.codec_name ?? '')) || !['yuv420p', 'yuvj420p'].includes(v.pix_fmt ?? '')) throw new Error(output ? `成片必须是 8-bit ${expectedCodec === 'hevc' ? 'HEVC（H.265）' : expectedCodec === 'h264' ? 'H.264' : 'H.264 / HEVC（H.265）'} / 4:2:0 的 SDR MP4` : '仅支持 8-bit H.264 / H.265（HEVC）/ 4:2:0 的 SDR MP4')
  if (output && v.codec_name === 'hevc' && v.codec_tag_string !== 'hvc1') throw new Error('HEVC 成片必须使用 hvc1 标记，以兼容系统播放器')
  if ((v.color_transfer && !['bt709', 'unknown'].includes(v.color_transfer)) || (v.color_primaries && !['bt709', 'unknown'].includes(v.color_primaries)) || (v.color_space && !['bt709', 'bt470bg', 'smpte170m', 'unknown'].includes(v.color_space))) throw new Error('不支持 HDR 或未知色彩系统')
  if (v.side_data_list?.some((s) => s.side_data_type && !['ICC Profile'].includes(s.side_data_type))) throw new Error('不支持 HDR、显示矩阵或其它附加视频元数据')
  if (v.field_order && !['progressive', 'unknown'].includes(v.field_order)) throw new Error('不支持隔行视频')
  if ((v.tags?.rotate && Number(v.tags.rotate) !== 0) || v.side_data_list?.some((s) => s.side_data_type === 'Display Matrix' || (s.rotation ?? 0) !== 0)) throw new Error('暂不支持旋转/显示矩阵元数据')
  checkPixelAspectRatio(v.sample_aspect_ratio, Boolean(output))
  const width = v.width ?? 0, height = v.height ?? 0
  if (width < 64 || height < 64 || width > videoLimits.maxWidth || height > videoLimits.maxHeight || width % 2 || height % 2 || width * height > limits.maxPixels) throw new Error('尺寸须为偶数，64×64 至 3840×2160（4K）')
  const fps = v.r_frame_rate ?? '0/0', duration = Number(probe.format.duration)
  const nominalFps = rate(fps), streamDuration = Number(v.duration)
  const declaredFrames = Number(v.nb_read_frames ?? v.nb_frames)
  // Some MP4 files omit nb_frames. Derive only a candidate from the stream
  // duration; timeline() later verifies the exact decoded count and every PTS.
  const inferredFrames = Math.round(streamDuration * nominalFps)
  const frames = Number.isInteger(declaredFrames) && declaredFrames > 0
    ? declaredFrames
    : Number.isFinite(streamDuration) && Number.isFinite(nominalFps) && nominalFps > 0
      && Math.abs(streamDuration - inferredFrames / nominalFps) <= 0.03
      ? inferredFrames
      : Number.NaN
  if (!Number.isInteger(frames) || frames < 1 || frames > limits.maxFrames || !Number.isFinite(duration) || duration <= 0 || duration > limits.maxSeconds) throw new Error('无法确认帧数/时长或超过安全上限（10 分钟 / 36000 帧）')
  const averageFps = rate(v.avg_frame_rate ?? '0/0')
  if (!Number.isFinite(nominalFps) || nominalFps < 1 || nominalFps > 60 || !Number.isFinite(averageFps) || averageFps <= 0) throw new Error('仅支持 1–60 fps 恒定帧率视频')
  // MP4 tick rounding can make avg_frame_rate slightly different from the actual
  // frame grid (e.g. 738 frames / 24.5999375 s = 30.000076 fps). Bound the
  // disagreement over the ENTIRE clip, not with a fixed fps delta that permits
  // long-clip drift. r_frame_rate is only a candidate: timeline() still verifies
  // every decoded frame before granting or processing the task.
  if (Math.abs(frames / nominalFps - frames / averageFps) > inputTimelineTolerance) throw new Error('视频标称与平均帧率不一致，暂不支持可变帧率视频')
  if (!Number.isFinite(Number(v.start_time)) || !Number.isFinite(Number(v.duration)) || Math.abs(Number(v.start_time)) > 0.001 || Math.abs(Number(v.duration) - frames / rate(fps)) > 0.03) throw new Error('暂不支持非零起点或不完整视频时间线')
  if (audios[0] && (audios[0].codec_name !== 'aac' || ![1, 2].includes(Number(audios[0].channels)) || !Number.isFinite(Number(audios[0].start_time)) || Math.abs(Number(audios[0].start_time)) > 0.001 || !Number.isFinite(Number(audios[0].duration)) || Math.abs(Number(audios[0].duration) - frames / rate(fps)) > 0.1)) throw new Error('仅支持起点为零、时长匹配的单/双声道 AAC 音频，不静默删除或转码音频')
  return { width, height, fps, frames, duration: frames / rate(fps), audio: audios.length === 1 }
}
export async function inspect(file: string, tools: Tools, processes: Processes, output: boolean | VideoOutputCodec = false): Promise<Probe> {
  const args = ['-v', 'error', ...localInput, '-show_streams', '-show_format', '-show_chapters', '-of', 'json', file]
  const preliminary = JSON.parse(await processes.run(tools.ffprobe, args)) as Probe
  const bounded = structuredClone(preliminary)
  if (output) for (const stream of bounded.streams) if (stream.codec_type === 'video') {
    stream.width = (stream.width ?? 0) / 2; stream.height = (stream.height ?? 0) / 2
  }
  // Reject oversized/unknown/unsupported sources before full timestamp decoding.
  supportedMedia(bounded, output)
  // timeline() performs the necessary full decode while checking every frame's
  // timestamp, so a separate -count_frames pass would decode the clip twice.
  return preliminary
}
export async function timeline(file: string, media: UpscaleMedia, tools: Tools, processes: Processes, requireDts = false): Promise<void> {
  const data = JSON.parse(await processes.run(tools.ffprobe, ['-v', 'error', ...localInput, '-select_streams', 'v:0', '-show_frames', '-show_entries', 'frame=best_effort_timestamp_time,pkt_dts_time', '-of', 'json', file])) as { frames: Array<{ best_effort_timestamp_time?: string; pkt_dts_time?: string }> }
  if (data.frames.length !== media.frames) throw new Error('解码帧数不匹配')
  // Some otherwise-CFR downloads round PTS to milliseconds (e.g. 24 fps uses
  // alternating 41/42 ms intervals). Allow at most half a millisecond plus
  // ffprobe's decimal-print rounding on input, measured against the global
  // frame grid, not the previous frame: drift/dropped frames must still fail.
  // Generated output and the zero start retain the stricter 0.1 ms check.
  const strictTolerance = 0.0001
  const fps = rate(media.fps)
  let lastDts = -Infinity, lastPts = -Infinity
  for (const [i, frame] of data.frames.entries()) {
    const pts = Number(frame.best_effort_timestamp_time)
    const tolerance = requireDts || i === 0 ? strictTolerance : inputTimelineTolerance
    if (!Number.isFinite(pts) || pts <= lastPts || Math.abs(pts - i / fps) > tolerance) throw new Error(`检测到 VFR、非零起点或异常 PTS 时间线（第 ${i + 1} 帧）`)
    lastPts = pts
    if (requireDts && frame.pkt_dts_time !== undefined) {
      const dts = Number(frame.pkt_dts_time)
      if (!Number.isFinite(dts) || dts <= lastDts || Math.abs(dts - pts) > strictTolerance) throw new Error('DTS 时间线不匹配')
      lastDts = dts
    } else if (requireDts) throw new Error('输出缺少 DTS')
  }
  if (!requireDts) {
    // Decoders reorder B-frames for display; their frame-associated pkt_dts can
    // repeat or disappear. Validate source DTS in packet/decode order instead.
    // This scans compressed packets only; it does not decode the clip twice.
    const { packets } = JSON.parse(await processes.run(tools.ffprobe, ['-v', 'error', ...localInput, '-select_streams', 'v:0', '-show_packets', '-show_entries', 'packet=dts_time', '-of', 'json', file])) as { packets?: Array<{ dts_time?: string }> }
    if (packets?.length !== media.frames) throw new Error('输入视频包帧数与解码帧数不匹配')
    for (const packet of packets) {
      const dts = Number(packet.dts_time)
      if (!Number.isFinite(dts) || dts <= lastDts) throw new Error('输入视频包 DTS 时间线不匹配')
      lastDts = dts
    }
  }
}
export async function audioHash(file: string, tools: Tools, processes: Processes): Promise<string> {
  const hash = await processes.run(tools.ffmpeg, ['-v', 'error', ...localInput, '-i', file, '-map', '0:a:0', '-c:a', 'copy', '-f', 'hash', '-hash', 'sha256', 'pipe:1'], 1024)
  if (!/^SHA256=[a-f0-9]{64}\s*$/.test(hash)) throw new Error('音频数据校验失败')
  return hash.trim()
}
export interface AudioPacketTime { pts_time: string; dts_time: string; duration_time: string }
export async function audioTimeline(file: string, tools: Tools, processes: Processes): Promise<AudioPacketTime[]> {
  const json = await processes.run(tools.ffprobe, [
    '-v', 'error', ...localInput, '-select_streams', 'a:0', '-show_packets',
    '-show_entries', 'packet=pts_time,dts_time,duration_time', '-of', 'json', file,
  ], 8 * 1024 * 1024)
  const { packets } = JSON.parse(json) as { packets?: AudioPacketTime[] }
  if (!packets?.length || packets.some((packet) => ![packet.pts_time, packet.dts_time, packet.duration_time].every((value) => Number.isFinite(Number(value))))) throw new Error('AAC 音频包时间线不完整')
  return packets
}
export function sameAudioTimeline(expected: AudioPacketTime[], actual: AudioPacketTime[]): boolean {
  return expected.length === actual.length && expected.every((packet, i) => {
    const candidate = actual[i]!
    return Math.abs(Number(packet.pts_time) - Number(candidate.pts_time)) <= 0.00001
      && Math.abs(Number(packet.dts_time) - Number(candidate.dts_time)) <= 0.00001
      && Math.abs(Number(packet.duration_time) - Number(candidate.duration_time)) <= 0.00001
  })
}
