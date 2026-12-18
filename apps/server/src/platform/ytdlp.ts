import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { platformLabel, type ExtractorPlatform, type MediaParseResult, type MediaStream } from '@mediagrab/shared'
import { ApiError } from '../lib/errors.js'
import type { Logger } from '../lib/logger.js'
import { silentLogger } from '../lib/logger.js'
import { findRepoRoot } from '../paths.js'
import { resolveBundledTool, resolveYtDlpExecutable } from '../media-tools.js'
import { ExtractorGate } from './extractor-gate.js'
import { DOUYIN_PUBLIC_PREFIX, parsePublicDouyinVideo } from './douyin-public.js'

const execFileAsync = promisify(execFile)
const moduleDir = path.dirname(fileURLToPath(import.meta.url))

// The bundled macOS executable unpacks and loads native libraries on each launch.
// A cold --version alone took 43–47 seconds on the 0.1.1 Apple Silicon build.
export function ytDlpTimeouts(executable: string, platform = process.platform, bundled = resolveBundledTool('yt-dlp')) {
  return platform === 'darwin' && executable === bundled
    ? { probe: 90_000, parse: 120_000 }
    : { probe: 30_000, parse: 45_000 }
}

function timedOut(error: unknown): boolean {
  return error instanceof Error && 'killed' in error && error.killed === true &&
    'signal' in error && error.signal === 'SIGTERM'
}

type ExecLike = (
  file: string,
  args: readonly string[],
  options: { timeout: number; maxBuffer: number; signal?: AbortSignal },
) => Promise<{ stdout: string; stderr: string }>

interface YtDlpFormat {
  format_id?: string | number
  url?: string
  manifest_url?: string
  vcodec?: string
  acodec?: string
  width?: number
  height?: number
  fps?: number
  tbr?: number
  filesize?: number
  filesize_approx?: number
  ext?: string
  protocol?: string
  mime?: string
  http_headers?: Record<string, string>
}

interface YtDlpInfo {
  id?: string | number
  title?: string
  uploader?: string
  channel?: string
  thumbnail?: string
  thumbnails?: Array<{ url?: string; width?: number; height?: number }>
  duration?: number
  webpage_url?: string
  extractor_key?: string
  formats?: YtDlpFormat[]
}

function isPresent(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function normalizeCoverUrl(url: string): string {
  if (!isPresent(url)) return ''
  try {
    const normalized = new URL(url)
    normalized.protocol = 'https:'
    return normalized.toString()
  } catch {
    return ''
  }
}

function coverFromInfo(info: YtDlpInfo): string {
  const candidates = [
    ...(isPresent(info.thumbnail) ? [{ url: info.thumbnail }] : []),
    ...(info.thumbnails ?? []).filter((item) => isPresent(item.url)),
  ]
  const best = candidates.sort((left, right) => {
    const leftArea = (left.width ?? 0) * (left.height ?? 0)
    const rightArea = (right.width ?? 0) * (right.height ?? 0)
    return rightArea - leftArea
  })[0]
  return normalizeCoverUrl(best?.url ?? '')
}

function safeFormatHeaders(headers: Record<string, string> | undefined): Record<string, string> | undefined {
  if (headers === undefined) return undefined
  const allowed = new Set(['accept', 'accept-language', 'origin', 'referer', 'user-agent'])
  const safeEntries = Object.entries(headers).filter(([name, value]) => allowed.has(name.toLowerCase()) && isPresent(value))
  return safeEntries.length === 0 ? undefined : Object.fromEntries(safeEntries)
}

function projectYtDlpPath(root: string): string {
  return process.platform === 'win32'
    ? path.join(root, '.venv', 'Scripts', 'yt-dlp.exe')
    : path.join(root, '.venv', 'bin', 'yt-dlp')
}

/** 项目虚拟环境优先于系统 PATH，避免开发环境依赖全局 Python。 */
export function resolveProjectYtDlp(): string | undefined {
  const root = findRepoRoot(moduleDir) ?? findRepoRoot(process.cwd())
  if (root === undefined) return undefined
  const executable = projectYtDlpPath(root)
  return existsSync(executable) ? executable : undefined
}

function defaultYtDlpExecutable(): string {
  const bundled = resolveYtDlpExecutable()
  return bundled === 'yt-dlp' ? resolveProjectYtDlp() ?? bundled : bundled
}

function streamFromFormat(format: YtDlpFormat, index: number): MediaStream | undefined {
  if (!isPresent(format.url)) return undefined
  const video = isPresent(format.vcodec) && format.vcodec !== 'none'
  const audio = isPresent(format.acodec) && format.acodec !== 'none'
  if (!video && !audio) return undefined
  const kind = video ? 'video' : 'audio'
  const dimensions = [format.width, format.height].filter((value): value is number => value !== undefined && value > 0)
  const resolution = dimensions.length === 0 ? undefined : Math.min(...dimensions)
  const videoLabel = resolution !== undefined && resolution > 0 ? `${resolution}P` : '视频'
  const audioLabel = format.tbr !== undefined && format.tbr > 0 ? `${Math.round(format.tbr)}K` : '音频'
  return {
    id: String(format.format_id ?? `${kind}-${index}`),
    kind,
    combined: video && audio,
    label: video ? `${videoLabel}${format.fps !== undefined ? ` ${format.fps}fps` : ''}` : audioLabel,
    url: format.url,
    backupUrls: [],
    width: format.width,
    height: format.height,
    codecs: [format.vcodec, format.acodec].filter(isPresent).join(', '),
    mimeType: format.mime,
    httpHeaders: safeFormatHeaders(format.http_headers),
    bitrate: format.tbr === undefined ? undefined : Math.round(format.tbr * 1000),
    sizeBytes: [format.filesize, format.filesize_approx].find((size) => size !== undefined && size >= 0),
    available: true,
    reason: '',
  }
}

export interface YtDlpAdapterOptions {
  platform: ExtractorPlatform
  executable?: string
  cookieProvider?: () => string | undefined
  logger?: Logger
  exec?: ExecLike
  gate?: ExtractorGate
  fetchImpl?: typeof fetch
}

export class YtDlpAdapter {
  readonly platform: ExtractorPlatform
  #executable: string
  #allowPythonFallback: boolean
  #cookieProvider: () => string | undefined
  #logger: Logger
  #exec: ExecLike
  #gate: ExtractorGate
  #fetch: typeof fetch

  constructor(options: YtDlpAdapterOptions) {
    this.platform = options.platform
    this.#executable = options.executable?.trim() || defaultYtDlpExecutable()
    this.#allowPythonFallback = !options.executable?.trim()
    this.#cookieProvider = options.cookieProvider ?? (() => undefined)
    this.#logger = options.logger ?? silentLogger
    this.#exec = options.exec ?? (execFileAsync as unknown as ExecLike)
    this.#gate = options.gate ?? new ExtractorGate(this.platform === 'youtube' ? 500 : 1_500)
    this.#fetch = options.fetchImpl ?? fetch
  }

  setExecutable(candidate = ''): void {
    this.#executable = candidate.trim() || defaultYtDlpExecutable()
    this.#allowPythonFallback = candidate.trim() === ''
  }

  setCookieProvider(provider: () => string | undefined): void {
    this.#cookieProvider = provider
  }

  private async run(args: readonly string[], signal?: AbortSignal): Promise<{ stdout: string; stderr: string }> {
    return this.#gate.run(() => this.runOnce(args, signal), signal)
  }

  private async runOnce(args: readonly string[], signal?: AbortSignal): Promise<{ stdout: string; stderr: string }> {
    let cookieDir: string | undefined
    let commandArgs = [...args]
    try {
      const cookieContents = this.#cookieProvider()
      if (cookieContents !== undefined && cookieContents !== '') {
        cookieDir = await mkdtemp(path.join(os.tmpdir(), 'mediagrab-ytdlp-'))
        await chmod(cookieDir, 0o700)
        const cookiePath = path.join(cookieDir, 'cookies.txt')
        await writeFile(cookiePath, cookieContents, { mode: 0o600 })
        await chmod(cookiePath, 0o600)
        commandArgs = ['--cookies', cookiePath, ...args]
      }
      return await this.#exec(this.#executable, commandArgs, { timeout: ytDlpTimeouts(this.#executable).parse, maxBuffer: 16 * 1024 * 1024, signal })
    } catch (error) {
      if (!this.#allowPythonFallback || !/not found|enoent|cannot find/i.test(error instanceof Error ? error.message : String(error))) {
        throw error
      }
      return this.#exec('python3', ['-m', 'yt_dlp', ...commandArgs], { timeout: 45_000, maxBuffer: 16 * 1024 * 1024, signal })
    } finally {
      if (cookieDir !== undefined) await rm(cookieDir, { recursive: true, force: true })
    }
  }

  private async parseDouyinPublic(input: string, signal?: AbortSignal): Promise<MediaParseResult> {
    try {
      const video = await this.#gate.run(() => parsePublicDouyinVideo(input, this.#fetch, signal), signal)
      if (video) return video
      throw new ApiError('DOUYIN_DETAILS_UNAVAILABLE', '抖音公开页未返回该作品的可用详情，请确认它在浏览器中可播放并重新解析', 'permission', 403)
    } catch (error) {
      if (signal?.aborted) throw new ApiError('TASK_CANCELLED', '任务已取消', 'invalid', 400)
      if (error instanceof ApiError) throw error
      throw new ApiError('DOUYIN_PUBLIC_FETCH_FAILED', '抖音公开页请求失败，请检查网络后重试', 'network', 502)
    }
  }

  async parse(input: string, options?: { signal?: AbortSignal; streamId?: string }): Promise<MediaParseResult> {
    // Only the public page issues these ids. Refresh its URLs on each start or retry.
    if (this.platform === 'douyin' && options?.streamId?.startsWith(DOUYIN_PUBLIC_PREFIX)) {
      return this.parseDouyinPublic(input, options.signal)
    }
    let stdout: string
    try {
      const args = ['--dump-single-json', '--no-warnings', '--no-playlist', '--skip-download', '--ignore-no-formats-error']
      args.push(input)
      const result = await this.run(args, options?.signal)
      stdout = result.stdout
    } catch (error) {
      if (error instanceof ApiError) throw error
      if (options?.signal?.aborted) throw new ApiError('TASK_CANCELLED', '任务已取消', 'invalid', 400)
      // execFile's error message includes the full command, signed input URL and cookies path.
      this.#logger.warn({ platform: this.platform, timedOut: timedOut(error) }, 'yt-dlp 解析失败')
      if (timedOut(error)) {
        throw new ApiError('EXTRACTOR_TIMEOUT', `${platformLabel[this.platform]}解析超时，请检查网络和 yt-dlp 后重试。`, 'network', 504)
      }
      const message = error instanceof Error ? error.message : String(error)
      if (this.platform === 'douyin' && /fresh cookies|failed to download web detail JSON/i.test(message)) {
        return this.parseDouyinPublic(input, options?.signal)
      }
      if (/not found|enoent|cannot find/i.test(message)) {
        throw new ApiError('EXTRACTOR_UNAVAILABLE', '未找到 yt-dlp。请安装 yt-dlp 并将其加入 PATH，或在设置中配置可执行文件路径。', 'fatal', 503)
      }
      if (/unsupported url|no suitable extractor/i.test(message)) {
        throw new ApiError('UNSUPPORTED_MEDIA_URL', '该链接不是当前平台支持的媒体地址，或短链已经失效。', 'invalid', 422)
      }
      if (/HTTP Error (?:412|429)\b|too many requests|rate.?limit(?:ed|ing)?/i.test(message)) {
        throw new ApiError('PLATFORM_RATE_LIMITED', `${platformLabel[this.platform]}请求受限，请稍后重试。`, 'risk', 429)
      }
      if (/fresh cookies|cookies.*needed|cookies.*required|sign in to confirm|sign in to prove|login required/i.test(message)) {
        const label = platformLabel[this.platform]
        // yt-dlp also reports "Fresh cookies" when Douyin returns no detail JSON.
        // With a cookie already provided, do not claim it is definitely missing or expired.
        let configured = false
        try { configured = Boolean(this.#cookieProvider()) } catch { /* preserve the extractor error */ }
        if (configured) {
          throw new ApiError('MEDIA_COOKIE_REQUIRED', `${label} Cookie 已配置，但平台仍未返回视频详情。请确认该视频在同一浏览器中可播放；也可能是 Cookie 失效、内容受限或平台风控。`, 'permission', 403)
        }
        throw new ApiError('MEDIA_COOKIE_REQUIRED', `${label}需要新鲜的 Cookie。请在平台设置中粘贴有效 Cookie后重试。`, 'permission', 403)
      }
      if (/private video|video unavailable|not available in your country/i.test(message)) {
        throw new ApiError('MEDIA_PERMISSION_DENIED', '该内容需要登录、受限或当前身份无权访问。', 'permission', 403)
      }
      throw new ApiError('EXTRACTOR_FAILED', `${platformLabel[this.platform]}解析失败，请确认链接可访问并检查 yt-dlp 版本。`, 'network', 502)
    }

    let info: YtDlpInfo
    try {
      const start = stdout.indexOf('{')
      const end = stdout.lastIndexOf('}')
      if (start < 0 || end <= start) throw new Error('JSON object not found')
      info = JSON.parse(stdout.slice(start, end + 1)) as YtDlpInfo
    } catch {
      throw new ApiError('EXTRACTOR_INVALID_OUTPUT', 'yt-dlp 返回了无法识别的媒体信息', 'fatal', 502)
    }

    const streams = (info.formats ?? [])
      .map(streamFromFormat)
      .filter((item): item is MediaStream => item !== undefined)
      .sort((left, right) => {
        if (left.kind !== right.kind) return left.kind === 'video' ? -1 : 1
        if (left.combined !== right.combined) return left.combined ? -1 : 1
        return (right.height ?? 0) - (left.height ?? 0) || (right.bitrate ?? 0) - (left.bitrate ?? 0)
      })
    // yt-dlp exposes photo-only Xiaohongshu notes as thumbnails and no formats.
    // Never turn a video cover into a downloadable image resource.
    if (this.platform === 'xiaohongshu' && streams.length === 0) {
      const unique = new Set<string>()
      for (const thumbnail of info.thumbnails ?? []) {
        if (!isPresent(thumbnail.url)) continue
        let url: URL
        try { url = new URL(thumbnail.url) } catch { continue }
        if (!['http:', 'https:'].includes(url.protocol) || !/(^|\.)xhscdn\.com$/.test(url.hostname)) continue
        url.protocol = 'https:'
        if (unique.has(url.href)) continue
        unique.add(url.href)
        streams.push({
          id: `image:${streams.length + 1}`, kind: 'image', combined: false,
          label: `图片 ${streams.length + 1}`, url: url.href, backupUrls: [],
          width: thumbnail.width, height: thumbnail.height,
          httpHeaders: { Referer: 'https://www.xiaohongshu.com/' },
          available: true, reason: '',
        })
      }
    }
    // --ignore-no-formats-error keeps photo notes usable, but also returns a
    // placeholder title for inaccessible notes. Do not offer an empty selection.
    if (this.platform === 'xiaohongshu' && streams.length === 0) {
      throw new ApiError('XHS_NO_MEDIA', '小红书未返回可下载的视频或图片。请确认笔记可浏览，再从小红书复制完整分享链接。', 'invalid', 422)
    }
    const video = streams.some((stream) => stream.kind === 'video')
    const audio = streams.some((stream) => stream.kind === 'audio' || stream.combined)
    const image = streams.some((stream) => stream.kind === 'image')
    return {
      platform: this.platform,
      input,
      id: String(info.id ?? info.webpage_url ?? input),
      title: info.title ?? '',
      authorName: info.uploader ?? info.channel ?? '',
      cover: coverFromInfo(info),
      durationSec: Math.max(0, Math.round(info.duration ?? 0)),
      streams,
      itemCount: image ? streams.length : 1,
      capabilities: { video, audio, image, download: streams.length > 0 },
    }
  }
}

export async function checkYtDlp(candidate = ''): Promise<{ available: boolean; path: string; version: string; error: string }> {
  const executable = candidate.trim() || defaultYtDlpExecutable()
  try {
    const result = await execFileAsync(executable, ['--version'], { timeout: ytDlpTimeouts(executable).probe })
    return { available: true, path: executable, version: result.stdout.trim(), error: '' }
  } catch (error) {
    if (timedOut(error)) return { available: false, path: executable, version: '', error: 'yt-dlp 启动超时，请重新检查组件。' }
    if (candidate.trim() === '' && /not found|enoent|cannot find/i.test(error instanceof Error ? error.message : String(error))) {
      try {
        const result = await execFileAsync('python3', ['-m', 'yt_dlp', '--version'], { timeout: 5_000 })
        return { available: true, path: 'python3 -m yt_dlp', version: result.stdout.trim(), error: '' }
      } catch {
        // Return the direct command's error below so the user sees the PATH issue.
      }
    }
    return { available: false, path: executable, version: '', error: error instanceof Error ? error.message : String(error) }
  }
}
