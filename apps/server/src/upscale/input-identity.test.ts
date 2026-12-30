import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { constants } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { chmod, lstat, mkdtemp, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createInputVerifier, inputIdentity, inputUnchanged, snapshotInput } from './input-identity.js'

const control = vi.hoisted(() => ({ opens: 0, beforeOpen: undefined as undefined | ((flags: number) => Promise<void>) }))
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>()
  return { ...actual, open: async (file: string, flags: number) => {
    control.opens++
    const hook = control.beforeOpen
    control.beforeOpen = undefined
    await hook?.(flags)
    return actual.open(file, flags)
  } }
})

let root: string, file: string
beforeEach(async () => {
  control.opens = 0; control.beforeOpen = undefined
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'upscale-identity-')))
  file = path.join(root, 'input.mp4')
  await writeFile(file, 'original', { mode: 0o644 })
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

describe('input content fingerprint', () => {
  it('retries a metadata-only change between lstat and opening the source', async () => {
    const baseline = await inputIdentity(file)
    await chmod(file, 0o600)
    control.beforeOpen = async () => { await chmod(file, 0o644) }
    expect(await inputUnchanged(file, baseline)).toBe(true)
  })
  it.runIf(process.platform === 'darwin')('rejects a FIFO substituted just before open without blocking', async () => {
    control.beforeOpen = async (flags) => {
      if (!(flags & constants.O_NONBLOCK)) throw new Error('unsafe blocking open')
      await rm(file)
      execFileSync('/usr/bin/mkfifo', [file])
    }
    await expect(inputIdentity(file)).rejects.toThrow('变化')
  })
  it.runIf(process.platform === 'darwin')('opens the snapshot source nonblocking before a substituted FIFO can block copying', async () => {
    const baseline = await inputIdentity(file)
    const destination = path.join(root, 'snapshot.mp4')
    control.beforeOpen = async (flags) => {
      if (!(flags & constants.O_NONBLOCK)) throw new Error('unsafe snapshot open')
      await rm(file)
      execFileSync('/usr/bin/mkfifo', [file])
    }
    await expect(snapshotInput(file, baseline, destination, 'video', new AbortController().signal)).rejects.toThrow('变化')
  })
  it('deduplicates content fallback and reuses a validated metadata stamp while invalidating real edits', async () => {
    const time = new Date('2026-01-01T00:00:00Z')
    await utimes(file, time, time)
    const baseline = await inputIdentity(file)
    const verify = createInputVerifier()
    await chmod(file, 0o600)
    control.opens = 0
    expect(await Promise.all(Array.from({ length: 6 }, () => verify(file, baseline)))).toEqual([true, true, true, true, true, true])
    expect(await verify(file, baseline)).toBe(true)
    expect(control.opens).toBe(1)
    await writeFile(file, 'modified')
    await utimes(file, time, time)
    expect(await verify(file, baseline)).toBe(false)
  })
  it.each(['video', 'image'] as const)('accepts readable metadata changes for %s without blessing changed bytes', async (kind) => {
    const source = kind === 'image' ? path.join(root, 'image.png') : file
    if (kind === 'image') await writeFile(source, 'original', { mode: 0o644 })
    const time = new Date('2026-01-01T00:00:00Z')
    await utimes(source, time, time)
    const baseline = await inputIdentity(source, kind)
    await chmod(source, 0o600)
    expect(await inputUnchanged(source, baseline, kind)).toBe(true)
    await writeFile(source, 'modified')
    await utimes(source, time, time)
    expect(await inputUnchanged(source, baseline, kind)).toBe(false)
  })
  it.runIf(process.platform === 'darwin')('accepts a macOS extended attribute update without changing source bytes', async () => {
    const baseline = await inputIdentity(file)
    execFileSync('/usr/bin/xattr', ['-w', 'com.mediagrab.test', 'metadata-only', file])
    expect(await inputUnchanged(file, baseline)).toBe(true)
  })
  it('keeps strict checks for legacy history without inventing an old content hash', async () => {
    const info = await lstat(file)
    const legacy = `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`
    expect(await inputUnchanged(file, legacy)).toBe(true)
    await chmod(file, 0o600)
    expect(await inputUnchanged(file, legacy)).toBe(false)
  })
  it('does not use a content hash to bypass revoked readability or a symbolic link', async () => {
    const baseline = await inputIdentity(file)
    await chmod(file, 0o000)
    await expect(inputUnchanged(file, baseline)).rejects.toThrow()
    await chmod(file, 0o644)
    const alias = path.join(root, 'alias.mp4')
    await symlink(file, alias)
    await expect(inputUnchanged(alias, baseline)).rejects.toThrow('符号链接')
  })
  it('refuses a changed mtime even if the file content is identical', async () => {
    const baseline = await inputIdentity(file)
    await utimes(file, new Date('2026-01-01T00:00:00Z'), new Date('2026-01-01T00:00:00Z'))
    expect(await inputUnchanged(file, baseline)).toBe(false)
  })
  it('honors cancellation before hashing and during a fallback content check', async () => {
    const baseline = await inputIdentity(file)
    await chmod(file, 0o600)
    const abort = new AbortController()
    abort.abort()
    await expect(inputIdentity(file, 'video', abort.signal)).rejects.toMatchObject({ name: 'AbortError' })
    await expect(inputUnchanged(file, baseline, 'video', abort.signal)).rejects.toMatchObject({ name: 'AbortError' })
  })
  it('closes the opened file cleanly when cancelled immediately before reading bytes', async () => {
    const abort = new AbortController()
    control.beforeOpen = async () => { abort.abort() }
    await expect(inputIdentity(file, 'video', abort.signal)).rejects.toMatchObject({ name: 'AbortError' })
  })
  it('rejects malformed new fingerprints instead of trusting a missing digest', async () => {
    expect(await inputUnchanged(file, 'v2:missing-hash')).toBe(false)
  })
})
