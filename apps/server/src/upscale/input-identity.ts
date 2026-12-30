import { createHash } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import { access, lstat, open, realpath } from 'node:fs/promises'
import path from 'node:path'
import type { UpscaleKind } from '@mediagrab/shared'

const invalid = (message: string): Error & { statusCode: number } => Object.assign(new Error(message), { statusCode: 400 })
const stamp = (info: Stats): string => `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`
const contentStamp = (info: Stats): string => `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}`

async function sourceStat(file: string, kind: UpscaleKind): Promise<Stats> {
  const accepted = kind === 'image' ? /\.(?:png|jpe?g)$/i.test(file) : /\.mp4$/i.test(file)
  if (!path.isAbsolute(file) || !accepted) throw invalid(kind === 'image' ? '仅接受本地 PNG/JPG/JPEG 图片绝对路径' : '仅接受本地 MP4 绝对路径')
  const info = await lstat(file)
  if (!info.isFile() || info.isSymbolicLink() || await realpath(file) !== file) throw invalid('仅接受普通文件的规范路径，不支持符号链接')
  await access(file, constants.R_OK)
  if (!(info.mode & 0o444)) throw invalid('输入文件不可读')
  if (kind === 'image' && info.size > 100 * 1024 ** 2) throw invalid('图片文件不能超过 100 MB')
  return info
}

/** Persist a content baseline before probing; metadata alone does not identify media bytes. */
export async function inputIdentity(file: string, kind: UpscaleKind = 'video', signal?: AbortSignal): Promise<string> {
  // Retry once if metadata changes while hashing (e.g. macOS attaches an access xattr).
  // Never accept a hash assembled while a file was being rewritten or replaced.
  for (let attempt = 0; attempt < 2; attempt++) {
    signal?.throwIfAborted()
    const before = await sourceStat(file, kind)
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try {
      const opened = await handle.stat()
      if (!opened.isFile() || contentStamp(opened) !== contentStamp(before)) throw invalid('输入文件在校验期间发生变化，请重新选择')
      if (stamp(opened) !== stamp(before)) continue
      const hash = createHash('sha256')
      const buffer = Buffer.allocUnsafe(1024 * 1024)
      for (;;) {
        signal?.throwIfAborted()
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, null)
        if (!bytesRead) break
        hash.update(buffer.subarray(0, bytesRead))
      }
      signal?.throwIfAborted()
      const after = await handle.stat(), current = await sourceStat(file, kind)
      if (contentStamp(before) !== contentStamp(after) || contentStamp(before) !== contentStamp(current)) throw invalid('输入文件在校验期间发生变化，请重新选择')
      if (stamp(before) !== stamp(after) || stamp(before) !== stamp(current)) continue
      return `v2:${stamp(after)}:${hash.digest('hex')}`
    } finally { await handle.close() }
  }
  throw invalid('输入文件在校验期间发生变化，请重新选择')
}

export function createInputVerifier(): (file: string, expected: string, kind?: UpscaleKind, signal?: AbortSignal) => Promise<boolean> {
  const verified = new Map<string, string>()
  const pending = new Map<string, Promise<boolean>>()
  return async (file, expected, kind = 'video', signal) => {
    signal?.throwIfAborted()
    const current = await sourceStat(file, kind)
    // Old history has no content baseline: keep its strict behavior, never invent one.
    if (!expected.startsWith('v2:')) return stamp(current) === expected
    const parts = expected.split(':')
    if (parts.length !== 7 || !/^[a-f0-9]{64}$/.test(parts[6]!)) return false
    if (contentStamp(current) !== parts.slice(1, 5).join(':')) return false
    const key = JSON.stringify([file, kind, expected]), currentStamp = stamp(current)
    if (currentStamp === parts.slice(1, 6).join(':') || verified.get(key) === currentStamp) return true
    const pendingKey = JSON.stringify([key, currentStamp])
    let check = pending.get(pendingKey)
    if (!check) {
      if (pending.size >= 8) throw invalid('源文件校验繁忙，请稍后重试')
      // Hash only once per observed metadata revision, even across concurrent covers.
      check = inputIdentity(file, kind, signal).then((identity) => {
        const actual = identity.split(':')
        const same = actual.slice(1, 5).join(':') === parts.slice(1, 5).join(':') && actual[6] === parts[6]
        if (same) {
          verified.delete(key); verified.set(key, actual.slice(1, 6).join(':'))
          if (verified.size > 128) verified.delete(verified.keys().next().value!)
        }
        return same
      }).finally(() => pending.delete(pendingKey))
      pending.set(pendingKey, check)
    }
    const same = await check
    signal?.throwIfAborted()
    return same
  }
}

export const inputUnchanged = createInputVerifier()

/** All decoder/audio reads use these verified, task-owned bytes, never a moving source. */
export async function snapshotInput(file: string, expected: string, destination: string, kind: UpscaleKind, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  const parts = expected.split(':'), baseline = parts.slice(1, 5).join(':')
  const changed = () => invalid('源文件在创建处理副本期间发生变化，请重新选择')
  if (parts.length !== 7 || parts[0] !== 'v2') throw changed()
  const before = await sourceStat(file, kind)
  if (contentStamp(before) !== baseline) throw changed()
  const source = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const opened = await source.stat()
    if (!opened.isFile() || contentStamp(opened) !== baseline) throw changed()
    signal.throwIfAborted()
    const output = await open(destination, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600)
    try {
      const hash = createHash('sha256'), buffer = Buffer.allocUnsafe(1024 * 1024)
      let total = 0
      for (;;) {
        signal.throwIfAborted()
        const { bytesRead } = await source.read(buffer, 0, buffer.length, null)
        if (!bytesRead) break
        total += bytesRead
        if (total > before.size) throw changed()
        hash.update(buffer.subarray(0, bytesRead))
        let offset = 0
        while (offset < bytesRead) {
          signal.throwIfAborted()
          const { bytesWritten } = await output.write(buffer, offset, bytesRead - offset, null)
          if (!bytesWritten) throw new Error('源文件副本写入未取得进展')
          offset += bytesWritten
        }
      }
      signal.throwIfAborted()
      const after = await source.stat(), current = await sourceStat(file, kind)
      if (total !== before.size || contentStamp(after) !== baseline || contentStamp(current) !== baseline || hash.digest('hex') !== parts[6]) throw changed()
    } finally { await output.close() }
  } finally { await source.close() }
}
