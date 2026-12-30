import { randomUUID } from 'node:crypto'
import { createWriteStream, existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import type {
  AppConfig,
  CreateTaskRequest,
  CreateTaskResponse,
  DownloadMode,
  TaskSnapshot,
  MediaStream,
  PublicMediaParseResult,
  WsMessage,
} from '@mediagrab/shared'
import { isCancellable, isTerminal, parseMediaInput, taskDedupeKey } from '@mediagrab/shared'
import { CredentialVault } from '../accounts/credential-vault.js'
import { normalizedTask, publicTask, publicSource, publicMessage } from './task-source.js'
import { ApiError } from '../lib/errors.js'
import type { Logger } from '../lib/logger.js'
import { silentLogger } from '../lib/logger.js'
import type { PlatformRegistry } from '../platform/registry.js'
import type { ConfigStore } from '../lib/config-store.js'
import type { StoredTask, TaskRepository } from '../store/repositories.js'
import { resolveDataDir, resolveDownloadDir } from '../paths.js'
import { resolveFfmpegExecutable } from '../media-tools.js'
import { DEFAULT_USER_AGENT } from '../bili/http.js'
import { publishDownloads, type PendingOutput } from './publish.js'
import { checkFfmpeg, type FfmpegStatus } from './ffmpeg.js'

interface TaskServiceOptions {
  repo: TaskRepository
  platforms: PlatformRegistry
  media: import('../platform/registry.js').MediaRegistry
  config: ConfigStore
  logger?: Logger
  fetchImpl: typeof fetch
  dataDir?: string
  sourceVault?: () => CredentialVault
}

interface ActiveTask {
  controller: AbortController
  done?: Promise<void>
}

function safeName(value: string): string {
  const cleaned = value
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/g, '')
  return cleaned.slice(0, 160) || 'mediaGrab-download'
}

function extFor(mode: DownloadMode, audioContainer: 'm4a' | 'mp3' | undefined): string {
  if (mode === 'audio') return audioContainer === 'mp3' ? 'mp3' : 'm4a'
  return 'mp4'
}

function imageExtension(stream: MediaStream): string {
  const extension = (() => { try { return path.extname(new URL(stream.url).pathname).slice(1).toLowerCase() } catch { return '' } })()
  if (['jpg', 'jpeg', 'png', 'webp', 'avif'].includes(extension)) return extension
  return ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif' } as Record<string, string>)[stream.mimeType ?? ''] ?? 'jpg'
}

type SelectableStream = PublicMediaParseResult['streams'][number]

function mediaStreamLabel(stream: SelectableStream): string {
  if (stream.label !== '') return stream.label
  if (stream.width !== undefined && stream.height !== undefined) return `${stream.width}×${stream.height}`
  return stream.codecs || stream.mimeType || (stream.kind === 'audio' ? '音频资源' : stream.kind === 'image' ? '图片资源' : '视频资源')
}

function unavailableSelection(task: TaskSnapshot): ApiError {
  const resource = task.platform === 'douyin' && task.mode.startsWith('video') ? '抖音清晰度' : '资源'
  return new ApiError('SELECTED_STREAM_UNAVAILABLE', `所选${resource}已变化，请重新解析并创建任务`, 'invalid', 409)
}

// A range response is only a complete file if it starts at zero and ends at EOF.
function completeRangeSize(response: Response): number | undefined {
  const range = /^bytes 0-(\d+)\/(\d+)$/i.exec(response.headers.get('content-range') ?? '')
  if (!range) return undefined
  const size = Number(range[2])
  const length = response.headers.get('content-length')
  if (!Number.isSafeInteger(size) || size <= 0 || Number(range[1]) !== size - 1) return undefined
  if (length !== null && Number(length) !== size) return undefined
  return size
}

/** Re-resolve expiring URLs, but never silently replace the selected format. */
function selectPrimaryStream<T extends SelectableStream>(task: TaskSnapshot, streams: T[], creating = false): T | undefined {
  const available = streams.filter((stream) => stream.available)
  const videos = available.filter((stream) => stream.kind === 'video')
  const carriesAudio = (stream: SelectableStream) => stream.combined || task.platform === 'xiaohongshu'
  const videoMode = task.mode === 'video' || task.mode === 'video+audio'
  if (videoMode && task.platform === 'bilibili' && task.qn !== undefined) {
    const match = videos.find((stream) => stream.id === `video:${task.qn}` || stream.id === String(task.qn))
    if (!match || (task.streamId !== undefined && task.streamId !== match.id)) throw unavailableSelection(task)
    return match
  }
  if (task.streamId !== undefined) {
    const match = available.find((stream) => stream.id === task.streamId)
    // Extractors may reuse a positional ID after a format disappears.
    if (!match || (task.qualityLabel && task.platform !== 'bilibili' && mediaStreamLabel(match) !== task.qualityLabel)) {
      throw unavailableSelection(task)
    }
    if (videoMode && match.kind === 'video') return match
    if (task.mode === 'image' && match.kind === 'image') return match
    if (task.mode === 'audio' && (match.kind === 'audio' || (match.kind === 'video' && carriesAudio(match)))) return match
    // The UI can switch output mode after selecting a separate DASH track.
    // Normalize this once, never on start/retry or for a missing selection.
    if (!creating || match.kind === 'image' || task.mode === 'image') throw unavailableSelection(task)
  }
  if (task.mode === 'image') return available.find((stream) => stream.kind === 'image')
  if (task.mode === 'audio') return available.find((stream) => stream.kind === 'audio') ?? videos.find(carriesAudio)
  return task.mode === 'video+audio' ? videos.find((stream) => stream.combined) ?? videos[0] : videos[0]
}

function initialSnapshot(request: CreateTaskRequest): TaskSnapshot {
  const now = Date.now()
  return {
    id: randomUUID(),
    platform: request.platform ?? 'bilibili',
    input: request.input ?? '',
    sourceId: '',
    bvid: request.bvid ?? '',
    cid: request.cid ?? 0,
    title: request.title,
    status: request.start === false ? 'queued' : 'waiting',
    phase: 'pending',
    mode: request.mode,
    audioContainer: request.audioContainer,
    qn: request.qn,
    streamId: request.streamId,
    qualityLabel: request.qualityLabel,
    totalBytes: 0,
    downloadedBytes: 0,
    speedBps: 0,
    transferDurationMs: 0,
    fileName: '',
    files: [],
    error: '',
    createdAt: now,
    updatedAt: now,
  }
}

export class TaskService {
  readonly #sourceVault: () => CredentialVault
  readonly #repo: TaskRepository
  readonly #platforms: PlatformRegistry
  readonly #media: import('../platform/registry.js').MediaRegistry
  readonly #config: ConfigStore
  readonly #logger: Logger
  readonly #fetch: typeof fetch
  readonly #dataDir: string
  readonly #active = new Map<string, ActiveTask>()
  readonly #queued = new Set<string>()
  readonly #listeners = new Set<(event: WsMessage) => void>()
  readonly #removing = new Set<string>()
  #createTail: Promise<void> = Promise.resolve()
  #runningCount = 0

  constructor(options: TaskServiceOptions) {
    let vault: CredentialVault | undefined
    this.#sourceVault = options.sourceVault ?? (() => vault ??= CredentialVault.inMemory())
    this.#repo = options.repo
    this.#platforms = options.platforms
    this.#media = options.media
    this.#config = options.config
    this.#logger = options.logger ?? silentLogger
    this.#fetch = options.fetchImpl
    this.#dataDir = options.dataDir ?? resolveDataDir()
    this.recoverInterrupted()
  }

  list(): TaskSnapshot[] {
    return this.#repo.list().map(publicTask)
  }

  get(id: string): TaskSnapshot | null {
    const task = this.#repo.get(id)
    return task && publicTask(task)
  }

  subscribe(listener: (event: WsMessage) => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  async create(request: CreateTaskRequest): Promise<CreateTaskResponse> {
    const task = initialSnapshot(request)
    const detected = task.input === '' ? undefined : parseMediaInput(task.input)
    if (detected !== undefined) {
      if (detected.ok) {
        if (detected.value.platform === 'unknown') throw new ApiError('INVALID_TASK', '无法识别媒体来源', 'invalid', 400)
        if (request.platform !== undefined && request.platform !== detected.value.platform) {
          throw new ApiError('INVALID_TASK', '任务来源与媒体链接平台不一致', 'invalid', 400)
        }
        if (request.platform === undefined) task.platform = detected.value.platform
      } else if (request.platform === undefined) {
        throw new ApiError('INVALID_TASK', detected.reason, 'invalid', 400)
      }
    }
    if (task.mode === 'image' && task.platform !== 'xiaohongshu') {
      throw new ApiError('INVALID_TASK', '目前仅支持小红书图文图片下载', 'invalid', 400)
    }
    if (task.platform === 'bilibili' && (task.bvid === '' || task.cid === 0)) {
      if (task.input === '') {
        throw new ApiError('INVALID_TASK', '任务缺少 B站链接或 bvid/cid', 'invalid', 400)
      }
      const parsed = await this.#platforms.parse(task.input)
      task.bvid = parsed.bvid
      task.cid = parsed.cid
      task.title = task.title || parsed.title
      task.input = parsed.input
      task.sourceId = task.bvid
    } else if (task.platform !== 'bilibili') {
      if (task.input === '') throw new ApiError('INVALID_TASK', '任务缺少媒体链接', 'invalid', 400)
      // Creation needs metadata only. Start and retry still fetch live streams.
      const parsed = this.#media.recentSelection?.(task.input) ?? await this.#media.parse(task.input)
      if (parsed.platform !== task.platform) throw new ApiError('INVALID_TASK', '解析结果与任务来源不一致', 'invalid', 400)
      task.sourceId = parsed.id
      task.title = task.title || parsed.title
      task.input = parsed.input
      const selected = selectPrimaryStream<SelectableStream>(task, parsed.streams, true)
      if (!selected && task.streamId !== undefined) throw unavailableSelection(task)
      task.streamId = selected?.id
      if (selected) task.qualityLabel = mediaStreamLabel(selected)
    }
    if (task.streamId && publicMessage(task.streamId) !== task.streamId) {
      throw new ApiError('INVALID_TASK', '资源标识包含临时地址，请重新解析', 'invalid', 400)
    }
    if (task.title === '') task.title = task.bvid
    const record = normalizedTask(task)
    const key = taskDedupeKey(record)
    const release = await this.acquireCreateLock()
    try {
      const existing = this.#repo.list().find(item => taskDedupeKey(normalizedTask(item)) === key)
      if (existing) {
        this.assertAvailable(existing)
        // A new preview may restore a lost or expired credential. Never switch an in-flight source.
        if (!isCancellable(existing.status) && (record.privateInput || existing.privateInput)) {
          if (existing.streamId && existing.qualityLabel && existing.qualityLabel !== record.qualityLabel) throw unavailableSelection(existing)
          const updated = { ...normalizedTask(existing), input: record.input, privateInput: true as const }
          const vault = this.#sourceVault()
          if (vault.get(existing.id) !== task.input) vault.set(existing.id, task.input)
          if (!existing.privateInput || existing.input !== record.input) this.#repo.save(updated)
          return { task: publicTask(updated), deduplicated: true }
        }
        return { task: publicTask(existing), deduplicated: true }
      }
      this.persist(task)
      if (task.status === 'waiting') this.schedule(task.id)
      return { task: publicTask(record), deduplicated: false }
    } finally {
      release()
    }
  }

  start(id: string): TaskSnapshot | null {
    const task = this.#repo.get(id)
    if (task === null || task.status !== 'queued') return task && publicTask(task)
    this.assertAvailable(task)
    const next = this.save(task, { status: 'waiting' })
    this.schedule(id)
    return publicTask(next)
  }

  private schedule(id: string): void {
    this.#active.set(id, { controller: new AbortController() })
    this.#queued.add(id)
    this.pump()
  }

  cancel(id: string): TaskSnapshot | null {
    const task = this.#repo.get(id)
    if (task === null) return null
    if (!isCancellable(task.status)) return publicTask(task)
    const active = this.#active.get(id)
    if (active !== undefined) {
      active.controller.abort()
      if (this.#queued.delete(id)) {
        this.#active.delete(id)
        this.save(task, { status: 'stopped', phase: 'pending', error: '任务已取消' })
        this.pump()
      }
    } else {
      this.save(task, { status: 'stopped', error: '任务已取消' })
    }
    return this.get(id)
  }

  retry(id: string): TaskSnapshot | null {
    const task = this.#repo.get(id)
    if (task === null || !isTerminal(task.status)) return task && publicTask(task)
    this.assertAvailable(task)
    const next = this.save(task, { status: 'waiting', phase: 'pending', error: '', fileName: '', files: [], outputDir: undefined, downloadedBytes: 0, totalBytes: 0, speedBps: 0, transferDurationMs: 0 })
    this.schedule(id)
    return publicTask(next)
  }

  private assertAvailable(task: StoredTask): void {
    if (task.pendingRemoval || this.#removing.has(task.id)) {
      throw new ApiError('TASK_REMOVAL_PENDING', '任务正在清理，请重试删除', 'invalid', 409)
    }
  }

  private finishRemoval(task: StoredTask): void {
    // A durable deletion intent survives either store failing or the process exiting.
    if (task.privateInput) {
      if (!task.pendingRemoval) this.#repo.save({ ...task, pendingRemoval: true })
      this.#sourceVault().delete(task.id)
    }
    this.#repo.delete(task.id)
    this.emit({ type: 'task-removed', id: task.id })
  }

  async remove(id: string): Promise<boolean> {
    if (!this.#repo.get(id)) return false
    if (this.#removing.has(id)) throw new ApiError('TASK_REMOVAL_PENDING', '任务正在清理', 'invalid', 409)
    this.#removing.add(id)
    try {
      const running = this.#active.get(id)?.done
      this.cancel(id)
      if (running) await running
      const current = this.#repo.get(id)
      if (current) this.finishRemoval(current)
      return true
    } finally {
      this.#removing.delete(id)
    }
  }

  private async acquireCreateLock(): Promise<() => void> {
    const previous = this.#createTail
    let release!: () => void
    this.#createTail = new Promise<void>((resolve) => { release = resolve })
    await previous
    return release
  }

  /** 按配置限制同时运行的下载任务，等待中的任务仍然持久化为 waiting。 */
  private pump(): void {
    const configuredPoolSize = this.#config.get().downloadPoolSize
    const poolSize = typeof configuredPoolSize === 'number' && configuredPoolSize > 0 ? configuredPoolSize : 1
    while (this.#runningCount < poolSize && this.#queued.size > 0) {
      const id = this.#queued.values().next().value as string | undefined
      if (id === undefined) return
      this.#queued.delete(id)
      const active = this.#active.get(id)
      const task = this.#repo.get(id)
      if (active === undefined || task === null || !isCancellable(task.status)) {
        this.#active.delete(id)
        continue
      }

      this.#runningCount += 1
      active.done = this.run(id, active.controller)
        .catch((error: unknown) => {
          this.#logger.error({ error: publicMessage(error instanceof Error ? error.message : String(error)) }, '下载任务异常')
        })
        .finally(() => {
          if (this.#active.get(id) === active) this.#active.delete(id)
          this.#runningCount = Math.max(0, this.#runningCount - 1)
          this.pump()
        })
    }
  }

  ffmpegStatus(): Promise<FfmpegStatus> {
    return checkFfmpeg(this.#config.get().ffmpegPath)
  }

  /** Re-evaluate queued work after a runtime setting change such as downloadPoolSize. */
  configChanged(): void {
    this.pump()
  }

  recoverInterrupted(): void {
    for (const task of this.#repo.list()) {
      if (task.pendingRemoval) {
        try { this.finishRemoval(task) } catch { this.#logger.warn({ id: task.id }, '私密链接清理未完成，保留删除标记') }
        continue
      }
      if (task.status === 'waiting' || task.status === 'downloading' || task.status === 'merging') {
        this.save(task, { status: 'fail', speedBps: 0, error: '应用上次退出时任务未完成，可点击重试' })
      }
    }
  }

  private persist(task: StoredTask): StoredTask {
    const record = normalizedTask(task)
    const createLink = record.privateInput && !task.privateInput
    if (createLink) this.#sourceVault().set(task.id, task.input)
    try {
      this.#repo.save(record)
    } catch (error) {
      if (createLink) this.#sourceVault().delete(task.id)
      throw error
    }
    return record
  }

  private save(task: StoredTask, patch: Partial<TaskSnapshot>): StoredTask {
    const next = this.persist({ ...task, ...patch, updatedAt: Date.now() })
    this.emit({ type: 'task-update', task: publicTask(next) })
    return next
  }

  private emit(event: WsMessage): void {
    for (const listener of this.#listeners) {
      try {
        listener(event)
      } catch {
        this.#listeners.delete(listener)
      }
    }
  }

  private async run(id: string, controller: AbortController): Promise<void> {
    let task = this.#repo.get(id)
    if (task === null) return
    const workDir = path.join(this.#dataDir, 'tasks', id)
    let stagingDir: string | undefined

    try {
      await rm(workDir, { recursive: true, force: true })
      await mkdir(workDir, { recursive: true })
      task = this.save(task, { status: 'downloading', phase: 'pending', error: '' })
      if (task.platform === 'unknown') throw new ApiError('INVALID_TASK', '任务来源未知，无法下载', 'invalid', 400)
      const streams = await this.loadStreams(task, controller)
      const selectedStream = selectPrimaryStream(task, streams)
      const video = selectedStream?.kind === 'video' ? selectedStream : undefined
      const image = selectedStream?.kind === 'image' ? selectedStream : undefined
      const audioFromVideo = video !== undefined && (video.combined || task.platform === 'xiaohongshu')
      const audio = selectedStream?.kind === 'audio' ? selectedStream
        : task.mode === 'video+audio' && !audioFromVideo ? streams.find((stream) => stream.kind === 'audio' && stream.available)
        : undefined
      if (task.mode === 'image' && image === undefined) throw new ApiError('NO_IMAGE_STREAM', '没有找到可下载的图片', 'permission', 403)
      if ((task.mode === 'video' || task.mode === 'video+audio') && video === undefined) throw new ApiError('NO_VIDEO_STREAM', '没有找到可下载的视频流', 'permission', 403)
      if ((task.mode === 'audio' || task.mode === 'video+audio') && audio === undefined && !audioFromVideo) throw new ApiError('NO_AUDIO_STREAM', '没有找到可下载的音频流', 'permission', 403)

      let videoPath: string | undefined
      let audioPath: string | undefined
      let imagePath: string | undefined
      let imageMime: string | undefined
      if (video !== undefined) {
        task = this.save(task, { phase: 'video' })
        videoPath = path.join(workDir, 'video.part')
        await this.downloadStream(video, videoPath, task, controller, 'video', audio !== undefined)
      }
      if (audio !== undefined) {
        task = this.save(this.#repo.get(id) ?? task, { phase: 'audio', speedBps: 0 })
        audioPath = path.join(workDir, 'audio.part')
        await this.downloadStream(audio, audioPath, task, controller, 'audio')
      }

      if (image !== undefined) {
        task = this.save(this.#repo.get(id) ?? task, { phase: 'image' })
        imagePath = path.join(workDir, 'image.part')
        imageMime = await this.downloadStream(image, imagePath, task, controller, 'image')
      }

      const config = this.#config.get()
      const targetDir = resolveDownloadDir(config.savePath)
      await mkdir(targetDir, { recursive: true })
      const ext = image ? imageExtension({ ...image, mimeType: imageMime }) : extFor(task.mode, task.audioContainer)
      const imageSuffix = image ? `-${safeName(task.sourceId).slice(0, 32)}-${safeName(image.id)}` : ''
      const fileName = `${safeName(task.title)}${imageSuffix}.${ext}`
      task = this.save(this.#repo.get(id) ?? task, { status: 'merging', phase: 'merge', speedBps: 0 })
      if (selectedStream === undefined) throw new ApiError('OUTPUT_MISSING', '下载结果不存在', 'fatal', 500)

      const pending: PendingOutput[] = []
      const outputWork = await mkdtemp(path.join(targetDir, '.mediagrab-download-'))
      stagingDir = outputWork
      const prepare = (fileName: string, kind: PendingOutput['kind']) => {
        const temp = path.join(outputWork, kind + '.tmp')
        pending.push({ temp, fileName, kind })
        return temp
      }

      if (videoPath !== undefined && task.mode !== 'audio') {
        const videoName = task.mode === 'video+audio' ? `${safeName(task.title)}-video.mp4` : fileName
        const temp = prepare(videoName, 'video')
        if (task.mode === 'video+audio') {
          // DASH sources expose separate video/audio streams. Keep both tracks in
          // the video output, while the audio output below remains a standalone
          // file. Combined sources (for example some short-video platforms) use
          // the same input for both tracks.
          if (video?.combined || task.platform === 'xiaohongshu') {
            await this.runFfmpeg([
              '-i', videoPath,
              '-map', '0:v:0',
              '-map', '0:a:0?',
              '-c:v', 'copy',
              '-c:a', 'copy',
              '-movflags', '+faststart',
              '-f', 'mp4',
              '-y', temp,
            ], controller)
          } else if (audioPath !== undefined) {
            await this.runFfmpeg([
              '-i', videoPath,
              '-i', audioPath,
              '-map', '0:v:0',
              '-map', '1:a:0',
              '-c:v', 'copy',
              '-c:a', 'copy',
              '-movflags', '+faststart',
              '-f', 'mp4',
              '-y', temp,
            ], controller)
          } else {
            throw new ApiError('NO_AUDIO_STREAM', '没有找到可合并的音频流', 'permission', 403)
          }
        } else if (video?.combined || task.platform === 'xiaohongshu') {
          // “仅视频”明确去掉音轨，即使源文件本身是视音频混合流。
          await this.runFfmpeg(['-i', videoPath, '-map', '0:v:0', '-an', '-c:v', 'copy', '-f', 'mp4', '-y', temp], controller)
        } else {
          await this.copyFile(videoPath, temp)
        }
      }
      if (task.mode === 'audio' || task.mode === 'video+audio') {
        const source = audioPath ?? videoPath
        if (source === undefined) throw new ApiError('NO_AUDIO_STREAM', '没有找到可下载的音频流', 'permission', 403)
        const container = task.mode === 'audio' ? task.audioContainer ?? 'm4a' : 'm4a'
        const audioName = task.mode === 'video+audio' ? `${safeName(task.title)}-audio.m4a` : fileName
        const temp = prepare(audioName, 'audio')
        try {
          await this.runFfmpeg(['-i', source, '-map', '0:a:0', '-vn', '-c:a', container === 'mp3' ? 'libmp3lame' : 'copy', ...(container === 'mp3' ? ['-b:a', `${config.audioBitrateKbps}k`] : []), '-f', container === 'mp3' ? 'mp3' : 'ipod', '-y', temp], controller)
        } catch (error) {
          if (error instanceof ApiError && error.code === 'FFMPEG_FAILED' && /matches no streams|does not contain any stream/i.test(error.message)) {
            throw new ApiError('NO_AUDIO_STREAM', '视频文件没有可提取的音轨', 'permission', 403)
          }
          throw error
        }
      }
      if (imagePath !== undefined) await this.copyFile(imagePath, prepare(fileName, 'image'))
      for (const { temp } of pending) {
        if (!existsSync(temp) || (await stat(temp)).size === 0) throw new ApiError('OUTPUT_MISSING', '下载完成但输出文件不存在或为空', 'fatal', 500)
      }
      const files = await publishDownloads(targetDir, pending, controller.signal)
      const saved = this.#repo.get(id) ?? task
      this.save(saved, { status: 'success', phase: 'done', speedBps: 0, fileName: files[0]?.fileName ?? '', files, outputDir: targetDir, error: '' })
    } catch (error) {
      const current = this.#repo.get(id) ?? task
      if (controller.signal.aborted) this.save(current, { status: 'stopped', speedBps: 0, error: '任务已取消' })
      else this.save(current, { status: 'fail', speedBps: 0, error: publicMessage(error instanceof Error ? error.message : String(error)) })
    } finally {
      await rm(workDir, { recursive: true, force: true })
      if (stagingDir) await rm(stagingDir, { recursive: true, force: true })
    }
  }

  private async loadStreams(task: StoredTask, controller: AbortController): Promise<MediaStream[]> {
    const input = task.privateInput ? this.#sourceVault().get(task.id) : task.input
    if (input === null || (task.privateInput && publicSource(input) !== task.input)) {
      throw new ApiError('TASK_SOURCE_MISSING', '原分享链接不可用，请重新解析并创建任务', 'invalid', 409)
    }
    if (this.#media.streamsForDownload !== undefined) {
      if (task.platform === 'unknown') throw new ApiError('INVALID_TASK', '任务来源未知，无法下载', 'invalid', 400)
      return this.#media.streamsForDownload({
        platform: task.platform, input, bvid: task.bvid, cid: task.cid,
        streamId: task.streamId, signal: controller.signal,
      })
    }
    const parsed = await this.#media.parse(input)
    return parsed.streams
  }

  private async downloadStream(
    stream: MediaStream,
    target: string,
    task: TaskSnapshot,
    controller: AbortController,
    phase: 'video' | 'audio' | 'image',
    hasNextStream = false,
  ): Promise<string> {
    const formatHeaders = 'httpHeaders' in stream ? stream.httpHeaders ?? {} : {}
    const headers = new Headers({ 'User-Agent': DEFAULT_USER_AGENT })
    for (const [name, value] of Object.entries(formatHeaders)) headers.set(name, value)
    if (!headers.has('referer')) headers.set('Referer', publicSource(task.input))
    // Some Bilibili DASH CDNs require an explicit byte range, including on the first request.
    if (task.platform === 'bilibili') headers.set('Range', 'bytes=0-')
    const urls = [...new Set([stream.url, ...stream.backupUrls])]
    let response: Response | undefined
    let rangeSize: number | undefined
    let lastError: unknown
    for (const url of urls) {
      try {
        const candidate = await this.#fetch(url, { headers, signal: controller.signal })
        if (candidate.ok && candidate.body !== null) {
          if (candidate.status === 206) {
            rangeSize = completeRangeSize(candidate)
            if (rangeSize === undefined) {
              await candidate.body.cancel().catch(() => {})
              lastError = new Error('媒体服务器只返回了部分文件')
              continue
            }
          }
          response = candidate
          break
        }
        await candidate.body?.cancel().catch(() => {})
        lastError = new Error(`HTTP ${candidate.status}`)
      } catch (error) {
        if (controller.signal.aborted) throw error
        lastError = error
      }
    }
    if (response === undefined || response.body === null) {
      const detail = lastError instanceof Error ? lastError.message : '未知错误'
      throw new ApiError('STREAM_FETCH_FAILED', `取流失败（${detail}）`, 'network', 502)
    }
    const contentType = (response.headers.get('content-type') ?? '').split(';', 1)[0]?.trim().toLowerCase() ?? ''
    if (stream.kind === 'image' && contentType !== '' && !['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'application/octet-stream'].includes(contentType)) {
      await response.body.cancel().catch(() => {})
      throw new ApiError('INVALID_IMAGE_RESPONSE', '图片资源返回了非图片内容', 'network', 502)
    }
    const total = rangeSize ?? Number(response.headers.get('content-length') ?? 0)
    const beforePhase = this.#repo.get(task.id)
    const phaseBaseDownloaded = beforePhase?.downloadedBytes ?? 0
    // Only the last response can establish the overall transfer size. Earlier
    // streams have finished by then, even when they had no Content-Length.
    const totalBytes = !hasNextStream && Number.isSafeInteger(total) && total > 0 ? phaseBaseDownloaded + total : 0
    const phaseBaseDurationMs = beforePhase?.transferDurationMs ?? 0
    const file = createWriteStream(target)
    const reader = response.body.getReader()
    let downloaded = 0
    const started = Date.now()
    let lastUpdate = started
    let reported = 0
    // Persist the first chunk immediately and the tail even on a read error.
    // SQLite and the WebSocket fan-out should not run for every network chunk.
    const report = (flush = false) => {
      if (downloaded === reported) return
      const now = Date.now()
      if (!flush && reported > 0 && now >= lastUpdate && now - lastUpdate < 250) return
      const current = this.#repo.get(task.id)
      if (current === null || current.status !== 'downloading') return
      const elapsedMs = Math.max(1, now - started)
      reported = downloaded
      lastUpdate = now
      this.save(current, {
        totalBytes,
        downloadedBytes: phaseBaseDownloaded + downloaded,
        transferDurationMs: phaseBaseDurationMs + elapsedMs,
        speedBps: Math.round(downloaded * 1000 / elapsedMs),
        phase,
      })
    }
    try {
      while (true) {
        const next = await reader.read()
        if (next.done) break
        downloaded += next.value.byteLength
        if (!file.write(next.value)) await once(file, 'drain')
        report()
      }
    } finally {
      file.end()
      await once(file, 'close').catch(() => {})
      reader.releaseLock()
      report(true)
    }
    if (rangeSize !== undefined && downloaded !== rangeSize) {
      throw new ApiError('STREAM_INCOMPLETE', '媒体数据不完整，请重试', 'network', 502)
    }
    return contentType
  }

  private async copyFile(from: string, to: string): Promise<void> {
    if (!existsSync(from)) throw new ApiError('OUTPUT_MISSING', '下载临时文件不存在', 'fatal', 500)
    const source = await stat(from)
    if (source.size === 0) throw new ApiError('OUTPUT_EMPTY', '下载结果为空', 'fatal', 500)
    const { copyFile } = await import('node:fs/promises')
    await copyFile(from, to)
  }

  private async runFfmpeg(args: string[], controller: AbortController): Promise<void> {
    const executable = resolveFfmpegExecutable(this.#config.get().ffmpegPath)
    const child = spawn(executable, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr?.on('data', (chunk: Buffer) => { stderr = `${stderr}${chunk.toString()}`.slice(-4_000) })
    const abort = () => child.kill('SIGTERM')
    controller.signal.addEventListener('abort', abort, { once: true })
    try {
      const [code] = (await once(child, 'close')) as [number | null]
      if (code !== 0) throw new ApiError('FFMPEG_FAILED', stderr.trim() || `FFmpeg 退出码 ${code ?? 'unknown'}`, 'fatal', 500)
    } catch (error) {
      if (controller.signal.aborted) throw new ApiError('TASK_CANCELLED', '任务已取消', 'invalid', 400)
      throw error
    } finally {
      controller.signal.removeEventListener('abort', abort)
    }
  }
}
