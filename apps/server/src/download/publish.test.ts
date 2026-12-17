import { link, mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { publishDownloads, type PendingOutput } from './publish.js'

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, link: vi.fn(fs.link) }
})

describe('download publication', () => {
  let root: string
  let pending: PendingOutput[]
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'mediagrab-publish-'))
    pending = [
      { temp: path.join(root, 'video.tmp'), kind: 'video', fileName: 'clip-video.mp4' },
      { temp: path.join(root, 'audio.tmp'), kind: 'audio', fileName: 'clip-audio.m4a' },
    ]
    for (const item of pending) await writeFile(item.temp, item.kind)
  })
  afterEach(async () => {
    vi.mocked(link).mockReset()
    await rm(root, { recursive: true, force: true })
  })

  it('rolls back only its own file if the second output fails', async () => {
    await unlink(path.join(root, 'audio.tmp'))
    await expect(publishDownloads(root, pending, new AbortController().signal)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readdir(root)).toEqual(['video.tmp'])
  })

  it('leaves a concurrent replacement intact during rollback', async () => {
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    const output = path.join(root, 'clip-video.mp4')
    vi.mocked(link).mockImplementationOnce(fs.link).mockImplementationOnce(async () => {
      await unlink(output)
      await writeFile(output, 'other content')
      throw Object.assign(new Error('full'), { code: 'ENOSPC' })
    })
    await expect(publishDownloads(root, pending, new AbortController().signal)).rejects.toMatchObject({ code: 'ENOSPC' })
    expect(await readFile(output, 'utf8')).toBe('other content')
  })

  it('fails without copying or overwriting when the volume does not support hard links', async () => {
    vi.mocked(link).mockRejectedValueOnce(Object.assign(new Error('unsupported'), { code: 'ENOTSUP' }))
    await expect(publishDownloads(root, pending, new AbortController().signal)).rejects.toMatchObject({ code: 'OUTPUT_LINK_UNAVAILABLE' })
    expect((await readdir(root)).sort()).toEqual(['audio.tmp', 'video.tmp'])
  })

  it('cancels between files and removes the incomplete pair', async () => {
    const controller = new AbortController()
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    vi.mocked(link).mockImplementationOnce(async (from, to) => {
      await fs.link(from, to)
      controller.abort()
    })
    await expect(publishDownloads(root, pending, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect((await readdir(root)).sort()).toEqual(['audio.tmp', 'video.tmp'])
  })
})
