import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync, utimesSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { checkCommit, checkDocs, checkSource } from './check-repo.mjs'
import { inspectStorage } from './check-build-storage.mjs'
import { sampleScratch } from './upscale-scratch.mjs'

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'mg-repo-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  function file(name, contents) {
    const dest = path.join(root, name)
    mkdirSync(path.dirname(dest), { recursive: true })
    writeFileSync(dest, contents)
    return dest
  }
  return { root, file }
}

test('rejects stale paths, anchors, scripts and circular reading instructions', () => {
  const docs = new Map([['docs/A.md', '[B](B.md#标题)'], ['docs/B.md', '# 标题']])
  assert.deepEqual(checkDocs(docs, {}), [])
  assert.match(checkDocs(docs, {}, new Set(['docs/A.md']))[0], /未加入 Git/)
  for (const value of ['[x](b.md)', '[x](B.md#过期)', 'pnpm build:missing']) {
    docs.set('docs/A.md', value)
    assert.equal(checkDocs(docs, {}).length, 1)
  }
  docs.set('docs/A.md', '[x](B.md)')
  docs.set('docs/B.md', '[y](A.md)')
  assert.match(checkDocs(docs, {})[0], /循环/)
  assert.match(checkDocs(new Map([['docs/archive/plan.md', 'REQUIRED SUB-SKILL: old']]), {})[0], /指令/)
})

test('flags dangling decisions and personal paths in archived evidence', () => {
  const inputs = new Map([['apps/server/src/demo.ts', '// ADR-99'], ['docs/archive/old.md', 'ADR-99']])
  assert.match(checkDocs(inputs, {})[0], /ADR-99/)
  inputs.set('docs/TECH-DESIGN.md', '## ADR-99')
  assert.deepEqual(checkDocs(inputs, {}), [])
  inputs.set('docs/archive/old.md', '/Users/example/Desktop/input.mp4')
  assert.match(checkDocs(inputs, {})[0], /用户路径/)
})

test('component transport and shared dependencies stay in their own layers', () => {
  const component = 'apps/web/src/components/Foo.tsx'
  assert.ok(checkSource(component, "request('/api/test')").length)
  assert.ok(checkSource(component, "fetch(url)").length)
  assert.deepEqual(checkSource(component, 'upscaleApi.list()'), [])
  for (const source of ["import 'node:fs'", "export * from '../../../apps/web/src/api'", "import('react')"]) {
    assert.ok(checkSource('packages/shared/src/foo.ts', source).length)
  }
  assert.deepEqual(checkSource('packages/shared/src/foo.ts', "import { z } from 'zod'"), [])
})

test('new text and icon styles use semantic colors outside brand elements', () => {
  assert.equal(checkSource('style.css', '.message { color: #ccc; fill: rgb(1,2,3); }').length, 2)
  assert.deepEqual(checkSource('style.css', '.message { color: var(--text); fill: currentColor } .platform-logo { color: #fff }'), [])
})

test('commit checks require an English type, scope and Chinese description', () => {
  assert.ok(checkCommit('fix(core): 修复启动失败'))
  for (const value of ['fix: 修复启动', 'fix(核心): 修复启动', 'fix(core): repair startup']) assert.equal(checkCommit(value), false)
})

test('packaging preflight is first, flags installers and old caches without touching them or user inputs', t => {
  const { root, file } = fixture(t)
  const scripts = JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).scripts
  for (const key of ['build:desktop', 'build:desktop:release']) assert.ok(scripts[key].startsWith('node scripts/check-build-storage.mjs --packaging && '))
  const bundle = 'apps/desktop/src-tauri/target/release/bundle'
  const old = file('apps/web/dist/old.js', 'cache')
  utimesSync(old, 1, 1)
  file('apps/web/dist/new.js', 'recent')
  const user = file('data/preserve.dmg', 'user')
  file('apps/desktop/src-tauri/resources/media-tools/engine', 'input')
  const dmg = file(bundle + '/dmg/a.dmg', 'previous')
  const report = inspectStorage(root)
  assert.deepEqual(report.blocked, [bundle + '/dmg/a.dmg'])
  assert.deepEqual(report.old.map(item => item.path), ['apps/web/dist/old.js'])
  assert.equal(readFileSync(dmg, 'utf8'), 'previous')
  assert.equal(readFileSync(user, 'utf8'), 'user')
  if (process.platform !== 'win32') {
    symlinkSync(path.join(root, 'data'), path.join(root, bundle, 'linked'))
    assert.ok(inspectStorage(root).blocked.includes(bundle + '/linked'))
  }
})

test('scratch sampling separates frame cache and output staging, preserving peaks after cleanup', t => {
  const { root, file } = fixture(t)
  const cache = 'tasks/upscale/work/.mediagrab-upscale-id-a'
  file(cache + '/batch/1.png', '1234')
  file('tasks/upscale/work/.mediagrab-upscale-foreign-a/2.png', 'ignore')
  file('.mediagrab-upscale-id-publish-a/output.png', 'abc')
  const peaks = {}
  const sample = () => sampleScratch(path.join(root, 'tasks'), root, peaks, 'id')
  assert.equal(sample().length, 2)
  assert.deepEqual(peaks, { pngFiles: 1, cacheLogicalBytes: 4, publishLogicalBytes: 3, scratchLogicalBytes: 7 })
  rmSync(path.join(root, cache), { recursive: true })
  assert.equal(sample().length, 1)
  assert.equal(peaks.scratchLogicalBytes, 7)
})

test('transport checks resolve imports and do not flag a same-named local callback', () => {
  const file = 'apps/web/src/components/Card.tsx'
  for (const call of [
    "import { request as send } from '../api'; send<T>(path)",
    "import * as core from '../api'; core.fetchWithCoreAuth(path)",
    "globalThis.fetch(path)",
  ]) assert.ok(checkSource(file, call).length)
  assert.deepEqual(checkSource(file, 'function render(request:()=>number){return request()}'), [])
})

test('only a decision heading declares a decision and plain pnpm run names must exist', () => {
  const files = new Map([['apps/server/test.ts', '// ADR-44'], ['docs/x.md', 'See ADR-44\npnpm run missing']])
  assert.equal(checkDocs(files, {}).length, 2)
  assert.equal(checkCommit('fix(x): english 中文'), false)
  assert.ok(checkSource('style.css', 'p {color: oklch(67% .2 220)}').length)
})

test('a new sibling cannot hide an old nested cache', t => {
  const { root, file } = fixture(t)
  const old = file('apps/desktop/src-tauri/target/release/old/lib.a', 'old')
  utimesSync(old, 1, 1)
  file('apps/desktop/src-tauri/target/release/current', 'fresh')
  assert.ok(inspectStorage(root).old.some(item => item.path.endsWith('/old/lib.a')))
})

test('uses the current version in both DMG stages and refuses model resources in base installs', async t => {
  const { localTestDmg, verifyBaseResources } = await import('./installer-layout.mjs')
  const { root, file } = fixture(t)
  file('package.json', '{"version":"2.3.4"}')
  file('apps/desktop/src-tauri/tauri.conf.json', '{"version":"2.3.4","productName":"MediaGrab"}')
  assert.equal(path.basename(localTestDmg(root)), 'MediaGrab_2.3.4_aarch64_upscale-test.dmg')
  file('package.json', '{"version":"2.3.5"}')
  assert.throws(() => localTestDmg(root), /版本/)
  const prefix = 'media-tools/' + process.platform + '-' + process.arch + '/'
  file(prefix + 'tools-manifest.json', '{}')
  file('inpainting/README.md', 'fixture')
  assert.equal(verifyBaseResources(root).length, 2)
  const model = file('inpainting/lama.onnx', 'fixture')
  assert.throws(() => verifyBaseResources(root), /model resource/)
  rmSync(model)
  file(prefix + 'upscale/manifest.json', '{}')
  assert.throws(() => verifyBaseResources(root), /model resource/)
})
