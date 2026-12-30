import { constants } from 'node:fs'
import { lstat, mkdir, open, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'

const signature = Buffer.from('89504e470d0a1a0a', 'hex')
export function validCover(image: Buffer): boolean {
  return image.length >= 8 && image.length <= 512 * 1024 && image.subarray(0, 8).equals(signature)
}

/** Small task-owned artifacts survive inference cleanup and app restarts. */
export class CoverStore {
  private directory: string
  constructor(workspaceDir: string) { this.directory = path.resolve(workspaceDir, 'upscale', 'covers') }
  private file(id: string): string {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('封面任务 ID 不合法')
    return path.join(this.directory, `${id}.png`)
  }
  private async checkDirectory(create = false): Promise<void> {
    if (create) await mkdir(this.directory, { recursive: true, mode: 0o700 })
    if (await realpath(this.directory) !== this.directory || !(await lstat(this.directory)).isDirectory()) throw new Error('封面目录不是普通规范目录')
  }
  async read(id: string): Promise<Buffer | undefined> {
    try {
      await this.checkDirectory()
      const handle = await open(this.file(id), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
      try {
        const info = await handle.stat()
        if (!info.isFile() || info.size > 512 * 1024 || info.size < 8) return
        // Bounded even when another process grows the file after stat().
        const image = Buffer.alloc(info.size + 1)
        let bytes = 0
        while (bytes < image.length) {
          const chunk = await handle.read(image, bytes, image.length - bytes, null)
          if (!chunk.bytesRead) break
          bytes += chunk.bytesRead
        }
        const result = image.subarray(0, bytes)
        return validCover(result) ? result : undefined
      } finally { await handle.close() }
    } catch { return undefined }
  }
  async write(id: string, image: Buffer): Promise<void> {
    if (!validCover(image)) throw new Error('封面数据不合法')
    await this.checkDirectory(true)
    const destination = this.file(id), temporary = `${destination}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, image, { flag: 'wx', mode: 0o600 })
      await rename(temporary, destination)
    } finally { await rm(temporary, { force: true }) }
  }
  async remove(id: string): Promise<void> {
    try { await this.checkDirectory(); await rm(this.file(id), { force: true }) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  }
}
