import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { upscaleRecordSchema } from './record.js'

const id = randomUUID()
const work = path.resolve(`/tmp/.mediagrab-upscale-${id}-work`)
const publishWork = path.resolve(`/tmp/.mediagrab-upscale-${id}-publish-random`)
const candidate = path.join(publishWork, 'candidate.mp4')
const base = {
  task: {
    id,
    input: '/input.mp4',
    output: '/tmp/output.mp4',
    kind: 'video',
    model: 'realesr-animevideov3-x2',
    status: 'interrupted',
    stage: 'validating',
    completedFrames: 1,
    media: { width: 128, height: 72, fps: '24/1', frames: 1, duration: 1 / 24, audio: false },
    createdAt: 1,
    updatedAt: 1,
  },
  identity: 'fixture',
  work,
}
const output = { path: candidate, bytes: 10, sha256: 'a'.repeat(64) }

describe('upscale record publication metadata', () => {
  it('accepts a same-volume publish candidate while keeping the inference workspace separate', () => {
    expect(upscaleRecordSchema.parse({ ...base, publishWork, pendingOutput: output })).toMatchObject({ publishWork, pendingOutput: output })
  })

  it('continues to accept legacy snapshots with candidates under the inference workspace', () => {
    const legacyCandidate = path.join(work, 'candidate.mp4')
    expect(upscaleRecordSchema.parse({ ...base, pendingOutput: { ...output, path: legacyCandidate } })).toMatchObject({ pendingOutput: { path: legacyCandidate } })
  })

  it('rejects candidates not owned by either persisted task directory', () => {
    expect(upscaleRecordSchema.safeParse({ ...base, publishWork, pendingOutput: { ...output, path: '/tmp/foreign.mp4' } }).success).toBe(false)
    expect(upscaleRecordSchema.safeParse({ ...base, publishWork: '/tmp/foreign-publish', pendingOutput: output }).success).toBe(false)
  })
})
