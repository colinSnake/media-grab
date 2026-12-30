import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { CoverStore } from './cover-store.js'
let root: string
beforeEach(async () => { root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'task-covers-'))) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })
const png = Buffer.from('89504e470d0a1a0a', 'hex')
it('persists bounded task-owned PNGs across store instances and deletes only the cover', async () => {
  const id = randomUUID(), store = new CoverStore(root)
  expect(await store.read(id)).toBeUndefined()
  await store.write(id, png)
  expect(await new CoverStore(root).read(id)).toEqual(png)
  const directory = path.join(root, 'upscale', 'covers')
  if (process.platform !== 'win32') expect((await stat(path.join(directory, `${id}.png`))).mode & 0o777).toBe(0o600)
  expect(await readdir(directory)).toEqual([`${id}.png`])
  await store.remove(id); expect(await store.read(id)).toBeUndefined()
  await expect(store.write('../escape', png)).rejects.toThrow()
  await expect(store.write(id, Buffer.from('not png'))).rejects.toThrow()
  await expect(store.write(id, Buffer.alloc(512 * 1024 + 1))).rejects.toThrow()
})
it('refuses symlink and oversized cached entries and never rewrites their targets', async () => {
  const id = randomUUID(), store = new CoverStore(root)
  await store.write(id, png)
  const file = path.join(root, 'upscale', 'covers', `${id}.png`), external = path.join(root, 'external.png')
  await writeFile(external, png); await rm(file); await symlink(external, file)
  expect(await store.read(id)).toBeUndefined()
  await store.write(id, png)
  expect(await readFile(external)).toEqual(png)
  await writeFile(file, Buffer.alloc(512 * 1024 + 1))
  expect(await store.read(id)).toBeUndefined()
})
