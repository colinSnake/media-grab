import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, realpath, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { copyCandidateForPublish, createPublishWork, ownsPublishWork, removePublishWork } from './publish.js'

let root: string
async function setup() {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'upscale-publish-')))
  const output = path.join(root, 'output')
  await mkdir(output)
  return { output, id: randomUUID() }
}
afterEach(async () => { if (root) await rm(root, { recursive: true, force: true }) })

describe('same-volume publication staging', () => {
  it('copies and verifies the candidate in a task-owned directory beside the output', async () => {
    const { output, id } = await setup()
    const cache = path.join(root, 'cache')
    await mkdir(cache)
    const source = path.join(cache, 'candidate.mp4')
    const bytes = Buffer.from('verified final media bytes')
    await writeFile(source, bytes)
    const work = await createPublishWork(output, id)
    const candidate = await copyCandidateForPublish(source, work, id, {
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    }, '.mp4')

    expect(path.dirname(work)).toBe(output)
    expect(path.dirname(candidate)).toBe(work)
    expect(await readFile(candidate)).toEqual(bytes)
    expect(await ownsPublishWork(output, id, work)).toBe(true)
    expect(await removePublishWork(output, id, work)).toBe(true)
    expect(await readdir(output)).toEqual([])
  })

  it('never overwrites an existing staged candidate', async () => {
    const { output, id } = await setup()
    const source = path.join(root, 'source.mp4')
    const bytes = Buffer.from('source bytes')
    await writeFile(source, bytes)
    const work = await createPublishWork(output, id)
    const candidate = path.join(work, 'candidate.mp4')
    await writeFile(candidate, 'existing staged bytes')

    await expect(copyCandidateForPublish(source, work, id, {
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    }, '.mp4')).rejects.toMatchObject({ code: 'EEXIST' })
    expect(await readFile(candidate, 'utf8')).toBe('existing staged bytes')
  })

  it('rejects a copied candidate whose size or digest differs from the pipeline result', async () => {
    const { output, id } = await setup()
    const source = path.join(root, 'source.png')
    await writeFile(source, 'actual image bytes')
    const work = await createPublishWork(output, id)

    await expect(copyCandidateForPublish(source, work, id, { bytes: 100, sha256: 'a'.repeat(64) }, '.png')).rejects.toThrow('校验')
    expect(await ownsPublishWork(output, id, work)).toBe(true)
  })

  it('does not claim or remove a directory with foreign ownership or a symlink path', async () => {
    const { output, id } = await setup()
    const foreign = path.join(output, `.mediagrab-upscale-${id}-publish-foreign`)
    await mkdir(foreign)
    await writeFile(path.join(foreign, 'owner.json'), JSON.stringify({ id: randomUUID() }))
    expect(await ownsPublishWork(output, id, foreign)).toBe(false)
    expect(await removePublishWork(output, id, foreign)).toBe(false)
    expect(await readdir(foreign)).toEqual(['owner.json'])

    const valid = await createPublishWork(output, id)
    const alias = path.join(output, 'publish-alias')
    await symlink(valid, alias)
    expect(await ownsPublishWork(output, id, alias)).toBe(false)
    expect(await removePublishWork(output, id, alias)).toBe(false)
    expect(await ownsPublishWork(output, id, valid)).toBe(true)
  })
})
