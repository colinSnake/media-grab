import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { Database } from '../store/db.js'
import { TaskRepository } from '../store/repositories.js'
import { CredentialVault } from '../accounts/credential-vault.js'
import { TaskService } from './task-service.js'

it('keeps private share parameters out of snapshots and events but restores them on restart and retry', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'mg-task-source-'))
  const base = 'https://www.xiaohongshu.com/explore/123'
  const input = base + '?xsec_token=private-value&unknown=private-value#private-value'
  const file = path.join(root, 'state.db')
  let db = Database.open(file)
  const streamsForDownload = vi.fn(async () => { throw new Error('failed ' + input) })
  const createService = () => new TaskService({
    repo: new TaskRepository(db), dataDir: root, sourceVault: () => new CredentialVault(root),
    platforms: {} as never, config: { get: () => ({ downloadPoolSize: 1 }) } as never, fetchImpl: vi.fn(),
    media: { recentSelection: () => ({
      platform: 'xiaohongshu', id: input, input, title: input,
      streams: [{ id: 'video', label: '720p', kind: 'video', available: true }],
    }), streamsForDownload } as never,
  })
  try {
    const { task } = await createService().create({ input, mode: 'video', title: '', start: false })
    expect(task.input).toBe(base)
    expect(JSON.stringify(task)).not.toContain('private-value')
    expect(await readFile(path.join(root, 'credentials.vault'), 'utf8')).not.toContain('private-value')
    db.close()
    db = Database.open(file)
    const service = createService()
    const events: unknown[] = []
    service.subscribe(event => events.push(event))
    service.start(task.id)
    await vi.waitFor(() => expect(service.get(task.id)?.status).toBe('fail'))
    service.retry(task.id)
    await vi.waitFor(() => expect(service.get(task.id)?.status).toBe('fail'))
    expect(streamsForDownload).toHaveBeenCalledTimes(2)
    expect(streamsForDownload).toHaveBeenCalledWith(expect.objectContaining({ input }))
    expect(JSON.stringify([events, db.prepare('SELECT * FROM tasks').all()])).not.toContain('private-value')
    await service.remove(task.id)
    expect(JSON.parse(await readFile(path.join(root, 'credentials.vault'), 'utf8'))).toEqual({})
  } finally {
    db.close()
    await rm(root, { recursive: true, force: true })
  }
})

it('retains public YouTube IDs and Bilibili parts, strips unknown query fields from legacy views', async () => {
  const { publicSource, publicTask } = await import('./task-source.js')
  expect(publicSource('https://www.youtube.com/watch?v=abcdefghijk&extra=secret')).toBe('https://www.youtube.com/watch?v=abcdefghijk')
  expect(publicSource('https://www.bilibili.com/video/BV1GJ411x7h7?p=2&sign=secret')).toBe('https://www.bilibili.com/video/BV1GJ411x7h7?p=2')
  const input = 'https://user:secret@www.xiaohongshu.com/note?token=secret'
  const { taskSnapshotSchema } = await import('@mediagrab/shared')
  const old = taskSnapshotSchema.parse({
    id: 'old', platform: 'xiaohongshu', bvid: '', cid: 0, status: 'queued', phase: 'pending', updatedAt: 1,
    input, title: input, sourceId: input, dedupeKey: input, error: 'failed ' + input,
  })
  expect(JSON.stringify(publicTask(old))).not.toContain('secret')
  expect(old.input).toBe(input)
})

it('rolls back the private link on a failed insert and fails closed if the vault is missing', async () => {
  const db = Database.open(':memory:')
  const repo = new TaskRepository(db)
  const vault = CredentialVault.inMemory()
  const input = 'https://www.douyin.com/video/1234?sig=private'
  const del = vi.spyOn(vault, 'delete')
  const set = vi.spyOn(vault, 'set')
  const streamsForDownload = vi.fn()
  const root = await mkdtemp(path.join(os.tmpdir(), 'mg-missing-link-'))
  const service = new TaskService({
    repo, sourceVault: () => vault, dataDir: root, platforms: {} as never, fetchImpl: vi.fn(),
    config: { get: () => ({ downloadPoolSize: 1 }) } as never,
    media: { recentSelection: () => ({
      platform: 'douyin', id: '1234', input, title: 'clip',
      streams: [{ id: 'video', label: '720p', kind: 'video', available: true }],
    }), streamsForDownload } as never,
  })
  const request = { input, start: false, mode: 'video' as const, title: '' }
  try {
    vi.spyOn(repo, 'save').mockImplementationOnce(() => { throw new Error('disk full') })
    await expect(service.create(request)).rejects.toThrow('disk full')
    expect(del).toHaveBeenCalledWith(set.mock.calls[0]![0])
    expect(service.list()).toEqual([])
    const { task } = await service.create(request)
    expect((await service.create(request)).deduplicated).toBe(true)
    expect(set).toHaveBeenCalledTimes(2)
    vault.delete(task.id)
    service.start(task.id)
    await vi.waitFor(() => expect(service.get(task.id)?.error).toContain('重新解析'))
    expect(streamsForDownload).not.toHaveBeenCalled()
  } finally {
    db.close()
    await rm(root, { recursive: true, force: true })
  }
})

describe('identity and private link lifecycle', () => {
  const base = 'https://www.douyin.com/share/view'
  const first = base + '?item=111&token=private-one'
  const second = base + '?item=222&token=private-two'
  const request = (input: string) => ({ input, mode: 'video' as const, title: 'clip', start: false })
  function fixture(stable = false) {
    const db = Database.open(':memory:')
    const repo = new TaskRepository(db)
    const vault = CredentialVault.inMemory()
    const open = () => new TaskService({
      repo, sourceVault: () => vault, fetchImpl: vi.fn(), platforms: {} as never, config: {} as never,
      media: { recentSelection: (input: string) => ({
        platform: 'douyin', id: stable ? 'stable-id' : input, input, title: 'clip',
        streams: [{ id: 'video', label: '720p', kind: 'video', available: true }],
      }) } as never,
    })
    return { db, repo, vault, open, service: open() }
  }

  it('separates URL fallback identities without exposing the query', async () => {
    const { db, service } = fixture()
    try {
      const a = await service.create(request(first)), b = await service.create(request(second))
      expect(b.task.id).not.toBe(a.task.id)
      expect((await service.create(request(first))).deduplicated).toBe(true)
      expect(service.list()).toHaveLength(2)
      expect(JSON.stringify(service.list())).not.toContain('private-')
    } finally { db.close() }
  })

  it('deletes only the requested historical id, even if public URLs coincide', async () => {
    const { db, repo, service } = fixture()
    try {
      const { task } = await service.create(request(first))
      for (const [id, input] of [['a', first], ['b', second]] as const) {
        repo.save({ ...task, id, input, sourceId: input, privateInput: undefined })
      }
      await service.remove('a')
      expect(repo.get('b')).not.toBeNull()
      expect(repo.get(task.id)).not.toBeNull()
    } finally { db.close() }
  })

  it('replaces expired or missing authorization after reparse of the same resource', async () => {
    const { db, service, vault } = fixture(true)
    try {
      const { task } = await service.create(request(first))
      for (const link of [first.replace('one', 'refreshed'), first]) {
        const next = await service.create(request(link))
        expect(next.task.id).toBe(task.id)
        expect(vault.get(task.id)).toBe(link)
        vault.delete(task.id)
      }
    } finally { db.close() }
  })

  it('resumes removal after a vault error on restart and never publishes premature removal', async () => {
    const { db, service, repo, open, vault } = fixture()
    try {
      const { task } = await service.create(request(first))
      const notify = vi.fn()
      service.subscribe(notify)
      vi.spyOn(vault, 'delete').mockImplementationOnce(() => { throw new Error('disk full') })
      await expect(service.remove(task.id)).rejects.toThrow()
      expect(repo.get(task.id)).not.toBeNull()
      expect(notify).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'task-removed' }))
      expect(open().list()).toEqual([])
      expect(vault.get(task.id)).toBeNull()
    } finally { db.close() }
  })

  it('never writes the raw link back when recovering an interrupted legacy download', async () => {
    const { db, repo, service, open, vault } = fixture()
    try {
      const { task } = await service.create(request(first))
      repo.save({ ...task, privateInput: undefined, input: first, sourceId: first, status: 'waiting' })
      vault.delete(task.id)
      const recovered = open()
      expect(recovered.get(task.id)?.status).toBe('fail')
      expect(JSON.stringify(repo.list())).not.toContain('private-one')
      expect(vault.get(task.id)).toBe(first)
    } finally { db.close() }
  })
  it('retries the final SQLite delete after the encrypted link was removed', async () => {
    const { db, service, repo, vault } = fixture()
    try {
      const { task } = await service.create(request(first))
      vi.spyOn(repo, 'delete').mockImplementationOnce(() => { throw new Error('busy') })
      await expect(service.remove(task.id)).rejects.toThrow('busy')
      expect(vault.get(task.id)).toBeNull()
      expect(repo.get(task.id)?.pendingRemoval).toBe(true)
      expect(() => service.start(task.id)).toThrow('清理')
      expect(await service.remove(task.id)).toBe(true)
      expect(service.list()).toEqual([])
    } finally { db.close() }
  })

  it('does not follow a mismatched removal marker into another task', async () => {
    const { db, service, repo, vault, open } = fixture()
    try {
      const { task } = await service.create(request(first))
      db.prepare('INSERT INTO tasks (id,snapshot,status,created_at,updated_at) VALUES (?,?,?,?,?)')
        .run('corrupt', JSON.stringify({ ...repo.get(task.id), pendingRemoval: true }), 'queued', 1, 1)
      expect(open().list().map(row => row.id)).toEqual([task.id])
      expect(vault.get(task.id)).toBe(first)
      expect(repo.get('corrupt')).toBeNull()
    } finally { db.close() }
  })
})
