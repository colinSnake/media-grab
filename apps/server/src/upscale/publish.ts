import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { createReadStream, createWriteStream } from 'node:fs'
import { lstat, mkdtemp, open, realpath, rm, writeFile } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import path from 'node:path'

const noFollow = constants.O_NOFOLLOW ?? 0
const taskIdPattern = /^[a-f0-9-]{36}$/
const digestPattern = /^[a-f0-9]{64}$/

async function canonicalDirectory(directory: string): Promise<boolean> {
  try {
    const info = await lstat(directory)
    return info.isDirectory() && !info.isSymbolicLink() && await realpath(directory) === directory
  } catch { return false }
}

export async function createPublishWork(outputDirectory: string, taskId: string): Promise<string> {
  if (!taskIdPattern.test(taskId) || !await canonicalDirectory(outputDirectory)) throw new Error('发布暂存目录或任务 ID 不合法')
  const work = await mkdtemp(path.join(outputDirectory, `.mediagrab-upscale-${taskId}-publish-`))
  try {
    await writeFile(path.join(work, 'owner.json'), JSON.stringify({ id: taskId }), { flag: 'wx', mode: 0o600 })
    return work
  } catch (error) {
    await rm(work, { recursive: true, force: true })
    throw error
  }
}

export async function ownsPublishWork(outputDirectory: string, taskId: string, work: string): Promise<boolean> {
  if (!taskIdPattern.test(taskId) || path.dirname(work) !== outputDirectory
    || !path.basename(work).startsWith(`.mediagrab-upscale-${taskId}-publish-`)
    || path.basename(work).length <= `.mediagrab-upscale-${taskId}-publish-`.length
    || !await canonicalDirectory(outputDirectory) || !await canonicalDirectory(work)) return false
  try {
    const ownerFile = path.join(work, 'owner.json')
    const info = await lstat(ownerFile)
    if (!info.isFile() || info.isSymbolicLink() || info.size > 1024) return false
    const file = await open(ownerFile, constants.O_RDONLY | noFollow)
    try {
      const owner = JSON.parse(await file.readFile('utf8')) as { id?: unknown }
      return owner.id === taskId
    } finally { await file.close() }
  } catch { return false }
}

async function closeHandle(handle: Awaited<ReturnType<typeof open>>): Promise<void> {
  try { await handle.close() } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EBADF') throw error }
}

async function hashFile(file: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash('sha256')
  const handle = await open(file, constants.O_RDONLY | noFollow)
  try {
    for await (const chunk of createReadStream(file, { fd: handle.fd, autoClose: false, signal })) hash.update(chunk)
    return hash.digest('hex')
  } finally { await closeHandle(handle) }
}

export async function copyCandidateForPublish(
  source: string,
  work: string,
  taskId: string,
  expected: { bytes: number; sha256: string },
  extension: '.mp4' | '.png',
  signal?: AbortSignal,
): Promise<string> {
  if (!await ownsPublishWork(path.dirname(work), taskId, work)) throw new Error('发布暂存目录归属校验失败')
  if (!Number.isSafeInteger(expected.bytes) || expected.bytes <= 0 || !digestPattern.test(expected.sha256)) throw new Error('候选成片校验参数不合法')
  const sourceInfo = await lstat(source)
  if (!sourceInfo.isFile() || sourceInfo.isSymbolicLink() || await realpath(source) !== source) throw new Error('候选成片不是普通规范文件')

  const candidate = path.join(work, `candidate${extension}`)
  signal?.throwIfAborted()
  const sourceHandle = await open(source, constants.O_RDONLY | noFollow)
  try {
    signal?.throwIfAborted()
    const input = createReadStream(source, { fd: sourceHandle.fd, autoClose: false, signal })
    const output = createWriteStream(candidate, { flags: 'wx', mode: 0o600, signal })
    await pipeline(input, output, ...(signal ? [{ signal }] : []))
  } finally { await closeHandle(sourceHandle) }

  const destination = await open(candidate, constants.O_RDWR | noFollow)
  try {
    await destination.sync()
    const copied = await destination.stat()
    if (!copied.isFile() || copied.size !== expected.bytes) throw new Error('发布暂存候选大小校验失败')
  } finally { await destination.close() }

  if (await realpath(candidate) !== candidate || await hashFile(candidate, signal) !== expected.sha256) throw new Error('发布暂存候选 SHA-256 校验失败')
  return candidate
}

export async function removePublishWork(outputDirectory: string, taskId: string, work: string): Promise<boolean> {
  if (!await ownsPublishWork(outputDirectory, taskId, work)) return false
  await rm(work, { recursive: true })
  return true
}
