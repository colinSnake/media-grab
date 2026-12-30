import type { AudioContainer, CreateTaskRequest, DownloadMode, ParseResult, PublicMediaParseResult } from '@mediagrab/shared'

/** Keep the user's input separate from the resolved (possibly redirected) URL. */
export type DownloadPreview = { source: string; result: ParseResult | PublicMediaParseResult }
type Selection = {
  input: string
  preview: DownloadPreview | null
  quality: number | null
  streamId: string | null
  mode: DownloadMode
  audioContainer: AudioContainer
  ffmpeg: boolean | null
  extractor: boolean | null
}

type Decision = { request: CreateTaskRequest; reason?: never } | { request?: never; reason: string }

function dependencyIssue(name: string, available: boolean | null): Decision {
  if (available === null) return { reason: `正在检查 ${name}…` }
  return { reason: name === 'yt-dlp' ? 'yt-dlp 不可用，请检查设置中的路径。' : 'FFmpeg 不可用，请恢复组件后重新检查。' }
}

/** Mode buttons and submission use the same snapshot and output requirements. */
export function prepareDownload({ input, preview, quality, streamId, mode, audioContainer, ffmpeg, extractor }: Selection): Decision {
  if (!preview || preview.source !== input.trim()) return { reason: '请先解析当前链接。' }
  const result = preview.result
  const common = { start: false, input: result.input, title: result.title, mode, audioContainer }
  if ('bvid' in result) {
    const chosen = result.qualities.find(item => item.qn === quality && item.available)
    if (mode === 'image' || (mode !== 'audio' && !chosen)) {
      return { reason: result.qualities.some(item => item.available) ? '请选择可用的画质。' : '当前分段没有可用画质，请检查账号权限。' }
    }
    if (mode !== 'video') {
      if (!result.audioQualities?.some(item => item.available)) return { reason: '该分段没有可用音轨。' }
      if (!ffmpeg) return dependencyIssue('FFmpeg', ffmpeg)
    }
    return { request: {
      ...common, platform: 'bilibili', bvid: result.bvid, cid: result.cid,
      ...(mode !== 'audio' && { qn: chosen?.qn, qualityLabel: chosen?.label }),
    } }
  }

  const stream = result.streams.find(item => item.id === streamId && item.available)
  if (!stream || result.platform === 'unknown') return { reason: '请选择可用的资源。' }
  if (!extractor) return dependencyIssue('yt-dlp', extractor)
  if (stream.kind !== 'image') {
    if (mode === 'image' || (stream.kind === 'audio' && mode !== 'audio')) return { reason: '请先选择视频资源。' }
    const combined = stream.combined || result.platform === 'xiaohongshu'
    if (mode !== 'video' && !combined && !result.streams.some(item => item.kind === 'audio' && item.available)) {
      return { reason: '该资源没有可用音轨。' }
    }
    if ((mode !== 'video' || combined) && !ffmpeg) return dependencyIssue('FFmpeg', ffmpeg)
  }
  const qualityLabel = stream.label || (stream.width !== undefined && stream.height !== undefined
    ? `${stream.width}×${stream.height}`
    : stream.codecs || stream.mimeType || (stream.kind === 'audio' ? '音频资源' : stream.kind === 'image' ? '图片资源' : '视频资源'))
  return { request: {
    ...common, input: preview.source, platform: result.platform, streamId: stream.id, qualityLabel,
    mode: stream.kind === 'image' ? 'image' : mode,
  } }
}
