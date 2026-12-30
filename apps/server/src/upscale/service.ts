import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { access, lstat, realpath, stat, mkdir, mkdtemp, writeFile, link, rm, readFile } from 'node:fs/promises'
import path from 'node:path'
import { upscaleCreateSchema, type UpscalePreview, type RepairStrokes, type UpscaleCreate, type UpscaleEvent, type UpscaleKind, type UpscaleMedia, type UpscaleTask } from '@mediagrab/shared'
import type { Database } from '../store/db.js'
import { ApiError } from '../lib/errors.js'
import { Processes } from './process.js'
import { capability } from './tools.js'
import { inspect, inspectImage, supportedImage, supportedMedia, timeline, validateUpscaledImage } from './probe.js'
import { checkPublishSpace, checkSpace, pipeline, videoHash } from './pipeline.js'
import { imagePipeline } from './image-pipeline.js'
import { checkAtomicOutput } from './output.js'
import { checkVideoEncoder } from './video-output.js'
import { insideWork, upscaleRecordSchema } from './record.js'
import { firstFrame } from './thumbnail.js'
import { repairImagePreview } from './inpainting.js'
import { repairCapability } from './repair-capability.js'
import { createInputVerifier, inputIdentity, snapshotInput } from './input-identity.js'
import { CoverStore } from './cover-store.js'
import { resolveTaskDataDir } from '../paths.js'
import { copyCandidateForPublish, createPublishWork, ownsPublishWork, removePublishWork } from './publish.js'
export { inputIdentity } from './input-identity.js'

export function invalid(message: string, statusCode = 400): Error & { statusCode: number } { return Object.assign(new Error(message), { statusCode }) }
async function outputDirectory(directory: string): Promise<string> {
  if (!path.isAbsolute(directory) || await realpath(directory) !== directory || !(await lstat(directory)).isDirectory()) throw invalid('输出目录必须是已存在的普通规范目录')
  await access(directory, constants.W_OK | constants.X_OK)
  return directory
}
function isStorageFull(cause: unknown, depth = 0): boolean {
  if (!cause || depth > 5) return false
  const error = cause as NodeJS.ErrnoException & { cause?: unknown }
  return /SQLITE_FULL|ENOSPC|EDQUOT|database or disk is full|disk.*full|No space left on device|Disk quota exceeded/i.test(error.message ?? String(cause))
    || ['ENOSPC', 'EDQUOT', 'SQLITE_FULL'].includes(String(error.code)) || isStorageFull(error.cause, depth + 1)
}
function storageFailure(cause: unknown): Error & { statusCode: number; code: string } {
  const full = isStorageFull(cause)
  const code = full ? 'STORAGE_FULL' : 'STORAGE_ERROR'
  const message = full ? '存储空间不足，已暂停新任务；请释放空间后点击重新检查' : '任务记录写入失败，已暂停新任务；请检查数据目录后点击重新检查'
  return Object.assign(new ApiError(code, message, 'fatal', 503), { statusCode: 503, cause })
}
interface Grant { input: string; directory: string; identity: string; kind: UpscaleKind; media: UpscaleMedia; expires: number }
interface Record { task: UpscaleTask; identity: string; repair?: RepairStrokes; work?: string; publishWork?: string; pendingOutput?: NonNullable<UpscaleTask['result']> }
export class UpscaleService {
  private inputUnchanged = createInputVerifier()
  // The single active job has reserved validation capacity; cover traffic cannot fail a commit.
  private taskInputUnchanged = createInputVerifier()
  private records = new Map<string, Record>()
  private grants = new Map<string, Grant>()
  private repairPreviews = new Map<string, string>()
  private preview?: { abort: AbortController; promise: Promise<Buffer> }
  private storageError?: ReturnType<typeof storageFailure>
  private dirty = new Set<Record>()
  private outputErrors = new Map<string, ReturnType<typeof storageFailure>>()
  private spaceProbes = new Map<string, { media: UpscaleMedia; sourceBytes: number }>()
  private recovery?: Promise<void>
  private get blockedStorage() { return this.storageError ?? this.outputErrors.values().next().value }
  private thumbnails = new Map<string, Buffer>()
  private thumbnailRequests = new Map<string, Promise<Buffer>>()
  private thumbnailTail: Promise<void> = Promise.resolve()
  private thumbnailBusy = false
  private covers?: CoverStore
  private readonly workspaceDir?: string
  private readonly workRoot?: string
  private retrying = new Set<string>()
  private listeners = new Set<(event: UpscaleEvent) => void>()
  private active?: { id: string; abort: AbortController; promise: Promise<void>; committing: boolean }
  private shutdown = new AbortController()
  private closing = false
  private ready: Promise<void>
  private capabilityPromise?: ReturnType<typeof capability>
  constructor(private db: Database, options: { workspaceDir?: string } = {}) {
    this.workspaceDir = options.workspaceDir ?? resolveTaskDataDir(db.file)
    this.workRoot = this.workspaceDir ? path.resolve(this.workspaceDir, 'upscale', 'work') : undefined
    if (this.workspaceDir) this.covers = new CoverStore(this.workspaceDir)
    const recovered: Record[] = []
    for (const row of db.prepare('SELECT id,snapshot FROM upscale_tasks ORDER BY created_at').all()) {
      let record: Record
      try {
        record = upscaleRecordSchema.parse(JSON.parse(String(row.snapshot)))
        if (record.task.id !== row.id) throw new Error('Task ID mismatch')
      } catch {
        // Preserve the row for diagnosis; never delete files based on an invalid snapshot.
        console.warn('[upscale] 忽略损坏或不兼容的任务记录，保留原记录供恢复')
        continue
      }
      this.records.set(record.task.id, record)
      if (['queued', 'running'].includes(record.task.status)) {
        record.task.status = 'interrupted'; record.task.error = { code: 'INTERRUPTED', message: '上次运行被中断，可点击重做从头处理' }
        if (!record.pendingOutput) this.safeSave(record)
      }
      // A crash after saving a terminal state but before finally{} must not leak frames.
      if (record.work || record.publishWork) recovered.push(record)
    }
    this.ready = Promise.all(recovered.map((r) => this.recoverOutput(r))).then(() => {})
  }
  async capabilities(refresh = false): ReturnType<typeof capability> {
    if (refresh) {
      this.capabilityPromise = undefined
      await this.recoverStorage()
    }
    this.capabilityPromise ??= capability(this.shutdown.signal).then((result) => { if (!result.tools) this.capabilityPromise = undefined; return result })
    const result = await this.capabilityPromise
    return { ...result, capability: { ...result.capability, ...(this.blockedStorage ? { storageReason: this.blockedStorage.message } : {}) } }
  }
  get storageReason(): string | undefined { return this.blockedStorage?.message }
  list(): UpscaleTask[] { return [...this.records.values()].map((r) => structuredClone(r.task)).reverse().slice(0, 100) }
  get(id: string): UpscaleTask { const r = this.records.get(id); if (!r) throw invalid('超分任务不存在', 404); return structuredClone(r.task) }
  async thumbnail(id: string): Promise<Buffer> {
    await this.ready
    if (this.closing) throw invalid('服务正在关闭', 503)
    const record = this.records.get(id)
    if (!record) throw invalid('超分任务不存在', 404)
    const retained = this.thumbnails.get(id) ?? await this.covers?.read(id)
    if (this.records.get(id) !== record) throw invalid('超分任务不存在', 404)
    if (retained) return retained
    // Covers are historical artifacts, not permission to run inference. Legacy
    // records can acquire a fresh baseline for this decode without rewriting theirs.
    const identity = this.covers ? await inputIdentity(record.task.input, record.task.kind ?? 'video', this.shutdown.signal) : record.identity
    if (this.covers) {
      const expected = record.identity.split(':'), actual = identity.split(':')
      const same = record.identity.startsWith('v2:')
        ? expected[6] === actual[6]
        : expected.slice(0, 4).join(':') === actual.slice(1, 5).join(':')
      if (!same) throw invalid('源文件发生变化，无法补生成历史封面', 409)
    }
    const verify = async () => {
      if (!await this.inputUnchanged(record.task.input, identity, record.task.kind ?? 'video', this.shutdown.signal)) throw invalid('源文件发生变化，无法读取封面', 409)
      if (this.records.get(id) !== record) throw invalid('超分任务不存在', 404)
    }
    await verify()
    const cached = this.thumbnails.get(id)
    if (cached) { this.thumbnails.delete(id); this.thumbnails.set(id, cached); return cached }
    const existing = this.thumbnailRequests.get(id)
    if (existing) return existing
    // Serialize tiny decodes so scrolling a long queue cannot compete with inference.
    if (this.thumbnailRequests.size >= 8) throw invalid('封面加载繁忙，请稍后重试', 429)
    const request = this.thumbnailTail.then(async () => {
      this.thumbnailBusy = true
      try {
        while (this.active || this.preview) await (this.active?.promise ?? this.preview!.promise).catch(() => {})
        this.shutdown.signal.throwIfAborted()
        await verify()
        const { tools } = await this.capabilities()
        if (!tools) throw invalid('本地视频解码引擎不可用', 503)
        const image = await firstFrame(tools.ffmpeg, record.task.input, this.shutdown.signal, record.task.kind ?? 'video')
        await verify()
        await this.retainCover(record, image)
        return image
      } finally {
        this.thumbnailBusy = false
        this.pump()
      }
    }).finally(() => { this.thumbnailRequests.delete(id) })
    this.thumbnailRequests.set(id, request)
    this.thumbnailTail = request.then(() => {}, () => {})
    return request
  }
  private async retainCover(record: Record, image: Buffer): Promise<void> {
    const id = record.task.id
    if (this.records.get(id) !== record) throw invalid('超分任务不存在', 404)
    if (this.covers) {
      try { await this.covers.write(id, image) }
      catch { console.warn('[upscale] 封面保存失败，将在下次读取时重新生成') }
    }
    if (this.records.get(id) !== record) { await this.covers?.remove(id); throw invalid('超分任务不存在', 404) }
    this.thumbnails.set(id, image)
    if (this.thumbnails.size > 32) this.thumbnails.delete(this.thumbnails.keys().next().value!)
  }
  async grantThumbnail(id: string): Promise<Buffer> {
    const grant = this.grants.get(id)
    if (!grant || grant.expires < Date.now() || grant.kind !== 'image') throw invalid('图片授权已失效，请重新选择文件', 403)
    if (!await this.inputUnchanged(grant.input, grant.identity, grant.kind, this.shutdown.signal)) throw invalid('源图片发生变化，请重新选择')
    const { tools } = await this.capabilities()
    if (!tools) throw invalid('本地图片处理依赖不可用', 503)
    return firstFrame(tools.ffmpeg, grant.input, this.shutdown.signal, 'image', true)
  }
  repairPreview(id: string, strokes: RepairStrokes, signal?: AbortSignal): Promise<Buffer> {
    if (this.closing) return Promise.reject(invalid('服务正在关闭', 503))
    if (this.blockedStorage) return Promise.reject(this.blockedStorage)
    if (this.active || this.thumbnailBusy || this.preview) return Promise.reject(invalid('当前正在处理媒体，请等待任务结束后再生成修补预览', 429))
    const abort = new AbortController()
    const cancel = () => abort.abort()
    signal?.addEventListener('abort', cancel, { once: true })
    if (signal?.aborted) abort.abort()
    // Acquire synchronously before filesystem awaits; pump() observes this lease.
    const state = { abort, promise: Promise.resolve(Buffer.alloc(0)) as Promise<Buffer> }
    this.preview = state
    state.promise = this.generateRepairPreview(id, strokes, abort.signal).finally(() => {
      signal?.removeEventListener('abort', cancel)
      if (this.preview === state) this.preview = undefined
      this.pump()
    })
    return state.promise
  }
  private async generateRepairPreview(id: string, strokes: RepairStrokes, signal: AbortSignal): Promise<Buffer> {
    signal.throwIfAborted()
    const grant = this.grants.get(id)
    if (!grant || grant.expires < Date.now() || grant.kind !== 'image') throw invalid('图片授权已失效，请重新选择文件', 403)
    if (!await this.inputUnchanged(grant.input, grant.identity, grant.kind, signal)) throw invalid('源图片发生变化，请重新选择')
    const { tools, capability: cap } = await this.capabilities()
    if (!tools) throw invalid('本地图片处理依赖不可用', 503)
    if (!cap.repairAvailable) throw invalid(cap.repairReason ?? '图片修补不可用', 503)
    // Model files can change after the cached idle capability check.
    const repair = await repairCapability(signal)
    signal.throwIfAborted()
    if (!repair.repairAvailable) throw invalid(repair.repairReason ?? '图片修补不可用', 503)
    const image = await repairImagePreview(grant.input, grant.media, strokes, tools.ffmpeg, signal)
    signal.throwIfAborted()
    if (!await this.inputUnchanged(grant.input, grant.identity, grant.kind, signal)) throw invalid('源图片在修补期间发生变化，请重新选择')
    if (this.grants.get(id) !== grant || grant.expires < Date.now()) throw invalid('图片授权已失效，请重新选择文件', 403)
    this.repairPreviews.set(id, createHash('sha256').update(JSON.stringify(strokes)).digest('hex'))
    return image
  }
  subscribe(fn: (event: UpscaleEvent) => void): () => void { this.listeners.add(fn); return () => this.listeners.delete(fn) }
  async authorize(input: string, directory: string, kind: UpscaleKind = 'video'): Promise<UpscalePreview> {
    if (this.closing) throw invalid('服务正在关闭', 503)
    if (this.blockedStorage) throw this.blockedStorage
    // Limit expensive preflight and grant accumulation independently of the task queue.
    for (const [key, g] of this.grants) if (g.expires < Date.now()) { this.grants.delete(key); this.repairPreviews.delete(key) }
    if (this.authorizing) throw invalid('请等待当前探测完成，或稍后重试', 429)
    while (this.grants.size >= 20) {
      const oldest = this.grants.keys().next().value as string | undefined
      if (!oldest) break
      this.grants.delete(oldest)
      this.repairPreviews.delete(oldest)
    }
    this.authorizing = true
    const processes = new Processes(this.shutdown.signal)
    try {
      const identity = await inputIdentity(input, kind, this.shutdown.signal)
      const sourceStat = await stat(input)
      if (kind === 'image' && sourceStat.size > 100 * 1024 ** 2) throw invalid('图片文件不能超过 100 MB')
      await outputDirectory(directory)
      const { tools, capability } = await this.capabilities()
      if (!tools) throw invalid(capability.reason ?? '本地引擎不可用', 503)
      if (kind === 'image' && !capability.imageAvailable) throw invalid(capability.imageReason ?? '当前本地 FFmpeg 不支持图片超分，请更新超分依赖', 503)
      const media = kind === 'image'
        ? supportedImage(await inspectImage(input, tools, processes))
        : supportedMedia(await inspect(input, tools, processes))
      if (kind === 'video') {
        await timeline(input, media, tools, processes)
        await checkVideoEncoder(input, media, tools, processes)
      }
      try { await this.checkTaskSpace(directory, media, sourceStat.size) }
      catch (error) {
        if (isStorageFull(error)) {
          const failure = storageFailure(error)
          this.outputErrors.set(directory, failure)
          this.spaceProbes.set(directory, { media, sourceBytes: sourceStat.size })
          throw failure
        }
        throw error
      }
      await checkAtomicOutput(directory)
      if (!await this.inputUnchanged(input, identity, kind, this.shutdown.signal)) throw invalid('输入文件在探测期间发生变化')
      const grant = randomUUID()
      this.grants.set(grant, { input, directory, identity, kind, media, expires: Date.now() + 10 * 60_000 })
      return { grant, kind, media }
    } finally { await processes.settle(); this.authorizing = false }
  }
  private authorizing = false
  async create(request: UpscaleCreate): Promise<UpscaleTask> {
    await this.ready
    const parsed = upscaleCreateSchema.safeParse(request)
    if (!parsed.success) throw invalid(parsed.error.issues[0]?.message ?? '任务参数不合法')
    request = parsed.data
    if (this.closing) throw invalid('服务正在关闭', 503)
    if (this.blockedStorage) throw this.blockedStorage
    const g = this.grants.get(request.grant)
    if (!g || g.expires < Date.now()) throw invalid('文件授权已失效，请重新选择文件', 403)
    if ((request.kind ?? 'video') !== g.kind) throw invalid('输入类型与文件授权不一致，请重新选择文件', 403)
    if (request.repair) {
      const previewHash = this.repairPreviews.get(request.grant)
      const requestedHash = createHash('sha256').update(JSON.stringify(request.repair)).digest('hex')
      if (g.kind !== 'image' || !previewHash || previewHash !== requestedHash) throw invalid('修补选区与已确认的预览不一致，请重新生成预览', 409)
    }
    this.grants.delete(request.grant) // single-use, before any await
    this.repairPreviews.delete(request.grant)
    if ([...this.records.values()].filter((r) => ['queued', 'running'].includes(r.task.status)).length >= 10) throw invalid('超分队列已满', 429)
    if (!await this.inputUnchanged(g.input, g.identity, g.kind, this.shutdown.signal)) throw invalid('输入文件已经变化，请重新选择')
    await outputDirectory(g.directory)
    const output = path.join(g.directory, request.fileName)
    if (output === g.input) throw invalid('输出不能是源文件')
    await this.unoccupied(output)
    if ([...this.records.values()].some((r) => r.task.output === output && ['queued', 'running'].includes(r.task.status))) throw invalid('输出路径已被队列占用', 409)
    // Recheck after filesystem awaits: concurrent creates must not overfill the queue.
    if (this.blockedStorage) throw this.blockedStorage
    if (this.closing) throw invalid('服务正在关闭', 503)
    if ([...this.records.values()].filter((r) => ['queued', 'running'].includes(r.task.status)).length >= 10) throw invalid('超分队列已满', 429)
    const now = Date.now()
    const task: UpscaleTask = { id: randomUUID(), input: g.input, output, kind: g.kind, model: 'realesr-animevideov3-x2', status: 'queued', stage: 'queued', completedFrames: 0, media: g.media, createdAt: now, updatedAt: now }
    const record: Record = { task, identity: g.identity, ...(request.repair ? { repair: request.repair } : {}) }
    this.records.set(task.id, record)
    try { this.save(record) } catch (error) { this.records.delete(task.id); this.dirty.delete(record); throw error }
    this.pump()
    return structuredClone(task)
  }
  async retry(id: string): Promise<UpscaleTask> {
    if (this.retrying.has(id)) throw invalid('任务正在重做检查，请稍候', 409)
    this.retrying.add(id)
    let grantId: string | undefined
    try {
      await this.ready
      const record = this.records.get(id)
      if (!record) throw invalid('超分任务不存在', 404)
      if (!['failed', 'cancelled', 'interrupted'].includes(record.task.status)) throw invalid('仅失败、取消或中断的任务可以重做', 409)
      if (this.active?.id === id) await this.active.promise
      await this.thumbnailRequests.get(id)?.catch(() => {})
      if (record.work || record.publishWork) await this.cleanup(record)
      if (record.work || record.publishWork) throw invalid('上次任务的临时目录尚未清理，暂时无法重做', 409)
      const kind = record.task.kind ?? 'video'
      const checked = await this.authorize(record.task.input, path.dirname(record.task.output), kind)
      grantId = checked.grant
      const grant = this.grants.get(grantId)!
      if (record.repair) {
        // A previously confirmed repair region must never be applied to new bytes.
        const same = record.identity.startsWith('v2:')
          ? record.identity.split(':')[6] === grant.identity.split(':')[6]
          : await this.inputUnchanged(record.task.input, record.identity, kind, this.shutdown.signal)
        if (!same) throw invalid('源图片已经变化，请重新选择图片并确认修补预览', 409)
        const { capability: cap } = await this.capabilities()
        if (!cap.repairAvailable) throw invalid(cap.repairReason ?? '图片修补不可用', 503)
      }
      await this.unoccupied(record.task.output)
      if (!await this.inputUnchanged(grant.input, grant.identity, kind, this.shutdown.signal)) throw invalid('输入文件在重做检查期间发生变化')
      if (this.records.get(id) !== record) throw invalid('超分任务不存在', 404)
      if (this.blockedStorage) throw this.blockedStorage
      if (this.closing) throw invalid('服务正在关闭', 503)
      // Remove the prior source cover before publishing a changed input baseline.
      await this.covers?.remove(id)
      if (this.records.get(id) !== record) throw invalid('超分任务不存在', 404)
      if (this.closing) throw invalid('服务正在关闭', 503)
      if (this.blockedStorage) throw this.blockedStorage
      const active = [...this.records.values()].filter((r) => ['queued', 'running'].includes(r.task.status))
      if (active.length >= 10) throw invalid('超分队列已满', 429)
      if (active.some((r) => r.task.output === record.task.output)) throw invalid('输出路径已被队列占用', 409)
      this.thumbnails.delete(id)
      const previous = structuredClone(record)
      record.identity = grant.identity
      Object.assign(record.task, { kind, media: checked.media, status: 'queued', stage: 'queued', completedFrames: 0 })
      delete record.task.error; delete record.task.result
      try { this.save(record) }
      catch (error) { Object.assign(record, previous); this.dirty.add(record); throw error }
      this.pump()
      return structuredClone(record.task)
    } finally {
      if (grantId) { this.grants.delete(grantId); this.repairPreviews.delete(grantId) }
      this.retrying.delete(id)
    }
  }
  cancel(id: string): UpscaleTask {
    const r = this.records.get(id)
    if (!r) throw invalid('超分任务不存在', 404)
    if (this.active?.id === id) {
      if (this.active.committing) throw invalid('输出正在原子提交，请等待结果', 409)
      this.active.abort.abort()
    } else if (r.task.status === 'queued') { r.task.status = 'cancelled'; this.safeSave(r) }
    return structuredClone(r.task)
  }
  async remove(id: string): Promise<void> {
    await this.ready
    if (this.retrying.has(id)) throw invalid('任务正在重做检查，请稍后删除', 409)
    const r = this.records.get(id)
    if (!r) throw invalid('超分任务不存在', 404)
    if (r.task.status === 'running') throw invalid('请先取消处理中的任务，再删除记录', 409)
    // Terminal status is published before finally{} completes. Never let late cleanup
    // save() resurrect a deleted record or race the no-overwrite output commit.
    if (this.active?.id === id) await this.active.promise
    if (this.records.get(id) !== r) throw invalid('超分任务不存在', 404)
    if (r.work || r.publishWork) await this.cleanup(r)
    if (r.work || r.publishWork) throw invalid('临时目录清理未完成，保留任务记录供检查，请稍后重试', 409)
    this.db.prepare('DELETE FROM upscale_tasks WHERE id=?').run(id)
    this.records.delete(id)
    this.dirty.delete(r)
    this.thumbnails.delete(id)
    try { await this.covers?.remove(id) } catch { console.warn('[upscale] 已删除任务，封面文件清理失败') }
  }
  private pump(): void {
    if (this.active || this.preview || this.thumbnailBusy || this.closing || this.blockedStorage) return
    const r = [...this.records.values()].find((r) => r.task.status === 'queued')
    if (!r) return
    const abort = new AbortController()
    // Install active before the first async step, including cancellation during preflight.
    const state = { id: r.task.id, abort, committing: false, promise: Promise.resolve() }
    this.active = state
    state.promise = this.run(r, state).catch((error: unknown) => {
      // Last boundary for unexpected failures (including cleanup/event callbacks).
      if (r.task.status !== 'succeeded') {
        r.task.status = 'failed'
        r.task.error = { code: 'UPSCALE_FAILED', message: error instanceof Error ? error.message : String(error) }
      }
      this.safeSave(r)
    }).finally(() => { this.active = undefined; this.pump() })
  }
  private async run(r: Record, state: { abort: AbortController; committing: boolean }): Promise<void> {
    const processes = new Processes(state.abort.signal)
    try {
      r.task.status = 'running'; r.task.stage = 'probing'; this.save(r)
      // Rehash dependencies for every job: an idle capability cache is not a trust boundary.
      const { tools, capability: cap } = await capability(state.abort.signal)
      if (!tools) throw new Error(cap.reason ?? '缺少超分依赖')
      if (r.repair && !cap.repairAvailable) throw new Error(cap.repairReason ?? '图片修补不可用')
      if (!await this.taskInputUnchanged(r.task.input, r.identity, r.task.kind ?? 'video', state.abort.signal)) throw new Error('源文件发生变化')
      await outputDirectory(path.dirname(r.task.output)); await this.unoccupied(r.task.output)
      await checkAtomicOutput(path.dirname(r.task.output))
      r.work = await this.createWorkDirectory(r.task)
      try { await writeFile(path.join(r.work, 'owner.json'), JSON.stringify({ id: r.task.id }), { flag: 'wx', mode: 0o600 }) }
      catch (error) { await rm(r.work, { recursive: true, force: true }); delete r.work; throw error }
      try { this.save(r) }
      catch (error) {
        // The workspace path may not have reached SQLite. Remove only the
        // directory just created by this run, after rechecking its owner marker.
        try {
          if (await this.ownsWork(r)) { await rm(r.work!, { recursive: true }); delete r.work }
        } catch { /* Keep ownership evidence if safe cleanup cannot be completed. */ }
        throw error
      }
      const sourceBytes = (await stat(r.task.input)).size
      await this.checkTaskSpace(path.dirname(r.task.output), r.task.media!, sourceBytes)
      const snapshot = path.join(r.work, `source${path.extname(r.task.input)}`)
      await snapshotInput(r.task.input, r.identity, snapshot, r.task.kind ?? 'video', state.abort.signal)
      if (this.covers) {
        try { await this.retainCover(r, await firstFrame(tools.ffmpeg, snapshot, state.abort.signal, r.task.kind ?? 'video')) }
        catch { /* A cover failure must not discard an otherwise processable task. */ }
        state.abort.signal.throwIfAborted()
      }
      const runPipeline = r.task.kind === 'image' ? imagePipeline : pipeline
      const result = await runPipeline(snapshot, r.work, tools, processes, (stage, completedFrames, media) => {
        Object.assign(r.task, { stage, completedFrames, ...(media ? { media } : {}) }); this.save(r)
      }, r.repair)
      if (!await this.taskInputUnchanged(r.task.input, r.identity, r.task.kind ?? 'video', state.abort.signal)) throw new Error('源文件在处理期间发生变化，拒绝提交')
      await outputDirectory(path.dirname(r.task.output))
      await checkPublishSpace(path.dirname(r.task.output), r.task.media!, sourceBytes)
      state.abort.signal.throwIfAborted()
      r.publishWork = await createPublishWork(path.dirname(r.task.output), r.task.id)
      try { this.save(r) }
      catch (error) {
        try {
          if (await removePublishWork(path.dirname(r.task.output), r.task.id, r.publishWork)) delete r.publishWork
        } catch { /* Preserve ownership evidence if immediate cleanup cannot be proven safe. */ }
        throw error
      }
      const publishCandidate = await copyCandidateForPublish(
        result.path, r.publishWork, r.task.id, { bytes: result.bytes, sha256: result.sha256 },
        r.task.kind === 'image' ? '.png' : '.mp4', state.abort.signal,
      )
      state.abort.signal.throwIfAborted()
      // Commit linearization point: once here, cancel returns 409 instead of racing link().
      state.committing = true
      // Durable intent precedes publication: a crash between link() and save() is recoverable.
      r.pendingOutput = { ...result, path: publishCandidate }; this.save(r)
      await link(publishCandidate, r.task.output) // same-volume atomic, never overwrites a file/symlink
      r.task.result = { ...result, path: r.task.output }; r.task.status = 'succeeded'; r.task.stage = 'done'; this.save(r)
    } catch (e) {
      const cancelled = state.abort.signal.aborted
      if (!this.storageError && isStorageFull(e)) this.outputErrors.set(path.dirname(r.task.output), storageFailure(e))
      const storage = this.blockedStorage
      if (!r.task.result) {
        r.task.status = cancelled ? 'cancelled' : 'failed'
        r.task.error = { code: storage?.code ?? (cancelled ? 'CANCELLED' : 'UPSCALE_FAILED'), message: storage?.message ?? (cancelled ? '任务已取消' : e instanceof Error ? e.message : String(e)) }
      }
      // A successful hard-link commit is not undone/misreported if SQLite then fails.
      this.safeSave(r)
    } finally {
      state.abort.abort(); await processes.settle(); await this.cleanup(r)
    }
  }
  private async unoccupied(file: string): Promise<void> {
    try { await lstat(file) } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return; throw e }
    throw invalid('输出文件已存在，绝不覆盖', 409)
  }
  private async createWorkDirectory(task: UpscaleTask): Promise<string> {
    const parent = await this.ensureWorkRoot(path.dirname(task.output))
    return mkdtemp(path.join(parent, `.mediagrab-upscale-${task.id}-`))
  }
  private async ensureWorkRoot(fallbackDirectory: string): Promise<string> {
    if (!this.workRoot) return fallbackDirectory
    await mkdir(this.workRoot, { recursive: true, mode: 0o700 })
    const info = await lstat(this.workRoot)
    if (info.isSymbolicLink() || !info.isDirectory() || await realpath(this.workRoot) !== this.workRoot) throw new Error('超分工作目录不是安全的本地目录')
    return this.workRoot
  }
  private async checkTaskSpace(directory: string, media: UpscaleMedia, sourceBytes: number): Promise<void> {
    const cacheDirectory = await this.ensureWorkRoot(directory)
    await checkSpace(cacheDirectory, media, sourceBytes, sourceBytes)
    await checkPublishSpace(directory, media, sourceBytes)
  }
  private async ownsWork(r: Record): Promise<boolean> {
    if (!r.work) return false
    const parent = path.dirname(r.work)
    // Accept output-adjacent workspaces from older versions so their recovery
    // markers can still be safely validated and cleaned after an app upgrade.
    const allowedParents = [this.workRoot, path.dirname(r.task.output)].filter((value): value is string => Boolean(value))
    if (!allowedParents.includes(parent) || !path.basename(r.work).startsWith(`.mediagrab-upscale-${r.task.id}-`) || await realpath(parent) !== parent || await realpath(r.work) !== r.work) return false
    const workInfo = await lstat(r.work)
    if (workInfo.isSymbolicLink() || !workInfo.isDirectory()) return false
    const ownerFile = path.join(r.work, 'owner.json'), info = await lstat(ownerFile)
    if (!info.isFile() || info.isSymbolicLink() || info.size > 1024) return false
    const owner = JSON.parse(await readFile(ownerFile, 'utf8')) as { id?: string }
    return owner.id === r.task.id
  }
  private async recoverOutput(r: Record): Promise<void> {
    const legacyCandidate = r.work && (r.task.kind === 'image'
      ? path.join(r.work, 'out', 'input.png')
      : path.join(r.work, 'candidate.mp4'))
    const expectedPublishCandidate = r.publishWork && path.join(r.publishWork, r.task.kind === 'image' ? 'candidate.png' : 'candidate.mp4')
    const expectedStage = r.task.kind === 'image' ? 'done' : 'validating'
    const candidatePath = r.pendingOutput?.path
    if (r.pendingOutput && r.task.status === 'interrupted' && r.task.stage === expectedStage && r.task.media
      && (candidatePath === legacyCandidate || candidatePath === expectedPublishCandidate)) {
      try {
        const candidateOwned = candidatePath === legacyCandidate
          ? await this.ownsWork(r) && Boolean(r.work && insideWork(r.work, candidatePath!))
          : Boolean(r.publishWork && await ownsPublishWork(path.dirname(r.task.output), r.task.id, r.publishWork) && insideWork(r.publishWork, candidatePath!))
        if (candidateOwned && await realpath(candidatePath!) === candidatePath) {
          const [candidate, output] = await Promise.all([lstat(candidatePath!), lstat(r.task.output)])
          // Same bytes alone are insufficient: only our published hard link is evidence.
          if (candidate.isFile() && output.isFile() && candidate.dev === output.dev && candidate.ino === output.ino && output.size === r.pendingOutput.bytes
            && await realpath(r.task.output) === r.task.output
            && await videoHash(r.task.output, AbortSignal.timeout(30_000)) === r.pendingOutput.sha256) {
            const { tools } = await capability(AbortSignal.timeout(30_000), 'validation')
            if (!tools) throw new Error('Output validation tools are unavailable')
            const processes = new Processes(AbortSignal.timeout(30_000))
            try {
              if (r.task.kind === 'image') {
                validateUpscaledImage(await inspectImage(r.task.output, tools, processes), r.task.media.width * 2, r.task.media.height * 2)
              } else {
                const outputProbe = await inspect(r.task.output, tools, processes, true)
                const outputVideo = outputProbe.streams.find((stream) => stream.codec_type === 'video')
                if (!outputVideo || outputVideo.width !== r.task.media.width * 2 || outputVideo.height !== r.task.media.height * 2) throw new Error('Recovered video dimensions mismatch')
                outputVideo.width = r.task.media.width
                outputVideo.height = r.task.media.height
                const media = supportedMedia(outputProbe, true)
                if (media.width !== r.task.media.width || media.height !== r.task.media.height || media.frames !== r.task.media.frames
                  || media.fps !== r.task.media.fps || media.audio !== r.task.media.audio
                  || Math.abs(media.duration - r.task.media.duration) > 0.001) throw new Error('Recovered video metadata mismatch')
                await timeline(r.task.output, media, tools, processes, true)
              }
            } finally { await processes.settle() }
            r.task.result = { ...r.pendingOutput, path: r.task.output }
            r.task.status = 'succeeded'; r.task.stage = 'done'; delete r.task.error
          }
        }
      } catch { /* Missing, changed or inaccessible evidence is not proof of a successful commit. */ }
      this.safeSave(r)
    }
    await this.cleanup(r)
  }
  private async cleanup(r: Record): Promise<void> {
    if (this.storageError) return
    let changed = false
    if (r.work) {
      try {
        const info = await lstat(r.work).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return undefined; throw error })
        if (!info) { delete r.work; changed = true }
        else if (await this.ownsWork(r)) { await rm(r.work, { recursive: true }); delete r.work; changed = true }
      } catch { /* Keep ownership evidence and directory for manual recovery; never delete unrelated files. */ }
    }
    if (r.publishWork) {
      try {
        const info = await lstat(r.publishWork).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return undefined; throw error })
        if (!info) { delete r.publishWork; changed = true }
        else if (await removePublishWork(path.dirname(r.task.output), r.task.id, r.publishWork)) { delete r.publishWork; changed = true }
      } catch { /* Keep ownership evidence and directory for manual recovery; never delete unrelated files. */ }
    }
    if (changed && r.pendingOutput && ![r.work, r.publishWork].some((directory) => directory && insideWork(directory, r.pendingOutput!.path))) delete r.pendingOutput
    if (changed) this.safeSave(r)
  }
  private publish(r: Record): void {
    for (const fn of this.listeners) {
      try { fn({ type: 'upscale.updated', task: structuredClone(r.task) }) }
      catch { console.warn('[upscale] 任务事件订阅失败，已隔离订阅者异常') }
    }
  }
  private save(r: Record): void {
    r.task.updatedAt = Date.now()
    try {
      const snapshot = { ...r, task: { ...r.task, storageWarning: undefined } }
      this.db.prepare('INSERT INTO upscale_tasks(id,snapshot,created_at) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET snapshot=excluded.snapshot').run(r.task.id, JSON.stringify(snapshot), r.task.createdAt)
      this.dirty.delete(r)
      delete r.task.storageWarning
    } catch (error) {
      this.storageError = storageFailure(error)
      this.dirty.add(r)
      r.task.storageWarning = this.storageError.message
      throw this.storageError
    }
    this.publish(r)
  }
  private safeSave(r: Record): void {
    try { this.save(r) } catch {
      console.error('[upscale] 任务记录无法落盘，保留内存状态并暂停调度')
      this.publish(r)
    }
  }
  private recoverStorage(): Promise<void> {
    if (this.recovery) return this.recovery
    this.recovery = this.retryStorage().finally(() => { this.recovery = undefined })
    return this.recovery
  }
  private async retryStorage(): Promise<void> {
    await this.ready
    if (!this.blockedStorage || this.closing) return
    try {
      for (const r of this.dirty) this.save(r)
      // A failed initial INSERT leaves no accepted record to flush: probe SQLite too.
      this.db.exec('BEGIN IMMEDIATE; COMMIT;')
      this.storageError = undefined
      for (const directory of this.outputErrors.keys()) {
        await checkAtomicOutput(directory)
        const records = [...this.records.values()].filter((r) => path.dirname(r.task.output) === directory)
        const queued = records.filter((r) => r.task.status === 'queued')
        for (const r of queued.length ? queued : records.slice(-1)) {
          const sourceBytes = await stat(r.task.input).then((info) => info.size, () => 0)
          if (r.task.media) await this.checkTaskSpace(directory, r.task.media, sourceBytes)
        }
        const probe = this.spaceProbes.get(directory)
        if (probe) await this.checkTaskSpace(directory, probe.media, probe.sourceBytes)
        this.spaceProbes.delete(directory)
        this.outputErrors.delete(directory)
      }
      for (const r of this.records.values()) if ((r.work || r.publishWork) && this.active?.id !== r.task.id && !['queued', 'running'].includes(r.task.status)) await this.cleanup(r)
      this.pump()
    } catch {
      try { this.db.exec('ROLLBACK;') } catch { /* No transaction may be active. */ }
    }
  }
  async close(): Promise<void> {
    this.closing = true; this.shutdown.abort(); this.active?.abort.abort(); this.preview?.abort.abort()
    for (const r of this.records.values()) if (r.task.status === 'queued') { r.task.status = 'interrupted'; this.safeSave(r) }
    await Promise.allSettled([this.active?.promise, this.preview?.promise, this.ready, this.recovery, this.thumbnailTail])
    this.thumbnails.clear()
  }
}
