import { afterEach, describe, expect, it, vi } from 'vitest'

const available = vi.hoisted(() => ({ bytes: 20_000_000 }))
vi.mock('node:fs/promises', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:fs/promises')>(),
  statfs: vi.fn(async () => ({ bavail: available.bytes, bsize: 1 })),
}))

import { checkPublishSpace, requiredPublishSpace } from './pipeline.js'

const media = { width: 1920, height: 1080, fps: '24/1', frames: 24, duration: 1, audio: false }

describe('publish volume space budget', () => {
  afterEach(() => { available.bytes = 20_000_000 })

  it('reserves the expected bounded final-candidate space separately from frame scratch', () => {
    expect(requiredPublishSpace(media, 10)).toBe(20_000_000)
    available.bytes = 20_000_000
    return expect(checkPublishSpace('/output', media, 10)).resolves.toBeUndefined()
  })

  it('rejects the publish volume when it is one byte below the candidate reserve', async () => {
    available.bytes = 19_999_999
    await expect(checkPublishSpace('/output', media, 10)).rejects.toMatchObject({ code: 'ENOSPC' })
  })

  it('scales the conservative candidate reserve with source bytes and duration', () => {
    expect(requiredPublishSpace({ ...media, duration: 5 }, 10)).toBe(100_000_000)
    expect(requiredPublishSpace(media, 6_000_000)).toBe(48_000_000)
  })
})
