import { createHash } from 'node:crypto'
import { lstat, readFile, readdir } from 'node:fs/promises'
import path from 'node:path'

// The Mac directory distribution loads these libraries beside the executable.
// Bind relative names and contents, independent of the staging path or mtimes.
export async function runtimeDigest(root) {
  const hash = createHash('sha256')
  let files = 0
  async function visit(relative) {
    const current = path.join(root, relative)
    const entry = await lstat(current)
    if (entry.isDirectory()) {
      for (const name of (await readdir(current)).sort()) await visit(path.join(relative, name))
    } else if (entry.isFile()) {
      const digest = createHash('sha256').update(await readFile(current)).digest('hex')
      hash.update(JSON.stringify([relative, digest]))
      files++
    } else {
      throw new Error('yt-dlp 运行库存在符号链接或特殊文件')
    }
  }
  await visit('')
  if (!files) throw new Error('yt-dlp 运行库为空')
  return hash.digest('hex')
}

export async function verifyRuntime(directory, manifest) {
  const runtime = path.join(directory, '_internal')
  const info = await lstat(runtime).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!info && !manifest.runtimeSha256) return
  if (!info?.isDirectory() || !manifest.runtimeSha256 || await runtimeDigest(runtime) !== manifest.runtimeSha256) {
    throw new Error('yt-dlp 运行库与工具清单不一致')
  }
}
