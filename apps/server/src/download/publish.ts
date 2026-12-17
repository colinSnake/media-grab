import { link, lstat, unlink } from 'node:fs/promises'
import path from 'node:path'
import type { TaskOutput } from '@mediagrab/shared'
import { ApiError } from '../lib/errors.js'

export type PendingOutput = TaskOutput & { temp: string }

function numberedName(fileName: string, number: number): string {
  if (number === 1) return fileName
  const { name, ext } = path.parse(fileName)
  return `${name} (${number})${ext}`
}

// A second output can collide after the first link succeeds. Never roll back
// a file someone else placed at that path, or follow a replacement symlink.
async function undoLink(temp: string, output: string): Promise<void> {
  const source = await lstat(temp, { bigint: true })
  try {
    const target = await lstat(output, { bigint: true })
    if (target.isFile() && target.dev === source.dev && target.ino === source.ino) await unlink(output)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

/** Publish complete files without replacing an existing name, even across concurrent tasks. */
export async function publishDownloads(directory: string, pending: PendingOutput[], signal: AbortSignal): Promise<TaskOutput[]> {
  for (let number = 1; number <= 10000; number++) {
    const files: TaskOutput[] = []
    try {
      for (const item of pending) {
        signal.throwIfAborted()
        const fileName = numberedName(item.fileName, number)
        // The staging directory lives on the output volume. An exists check
        // followed by rename would race other downloads and external writers.
        await link(item.temp, path.join(directory, fileName))
        files.push({ kind: item.kind, fileName })
      }
      return files
    } catch (error) {
      for (const [index, file] of files.entries()) {
        await undoLink(pending[index]!.temp, path.join(directory, file.fileName))
      }
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'EEXIST') continue
      if (code === 'ENOTSUP' || code === 'EXDEV' || code === 'EPERM' || code === 'ENOSYS') {
        throw new ApiError('OUTPUT_LINK_UNAVAILABLE', '下载目录无法安全保存文件，请选择可写且支持硬链接的本地目录后重试', 'fatal', 500)
      }
      throw error
    }
  }
  throw new ApiError('OUTPUT_NAME_CONFLICT', '同名文件过多，请更换下载目录后重试', 'invalid', 409)
}
