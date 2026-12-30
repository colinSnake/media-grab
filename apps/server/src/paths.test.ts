import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveDownloadDir, resolveTaskDataDir } from './paths.js'
afterEach(() => vi.unstubAllEnvs())
describe('task artifact storage', () => {
  it('uses .mediagrab on desktop and isolates different databases', () => {
    vi.stubEnv('MEDIAGRAB_DESKTOP_CORE', '1'); vi.stubEnv('MEDIAGRAB_TASK_DATA_DIR', '')
    expect(resolveTaskDataDir('/tmp/production/mediaGrab.db')).toMatch(new RegExp('^' + os.homedir() + '/\\.mediagrab/tasks/[a-f0-9]{16}$'))
    expect(resolveTaskDataDir('/tmp/production/mediaGrab.db')).not.toBe(resolveTaskDataDir('/tmp/debug/mediaGrab.db'))
    expect(resolveTaskDataDir(':memory:')).toBeUndefined()
  })
  it('keeps desktop test and installed-app smoke artifacts under their isolated data root', () => {
    vi.stubEnv('MEDIAGRAB_DESKTOP_CORE', '1')
    vi.stubEnv('MEDIAGRAB_DESKTOP_DEBUG', '1')
    vi.stubEnv('MEDIAGRAB_TASK_DATA_DIR', '')
    vi.stubEnv('MEDIAGRAB_DESKTOP_TEST_DATA_DIR', '/tmp/desktop-test-data')
    vi.stubEnv('MEDIAGRAB_STARTUP_DIAGNOSTICS', '')
    vi.stubEnv('MEDIAGRAB_SMOKE_DATA_DIR', '')
    expect(resolveTaskDataDir('/tmp/desktop-test-data/mediaGrab.db')).toBe('/tmp/desktop-test-data/tasks')

    vi.stubEnv('MEDIAGRAB_DESKTOP_TEST_DATA_DIR', '')
    vi.stubEnv('MEDIAGRAB_STARTUP_DIAGNOSTICS', '1')
    vi.stubEnv('MEDIAGRAB_SMOKE_DATA_DIR', '/tmp/installed-smoke-data')
    expect(resolveTaskDataDir('/tmp/installed-smoke-data/mediaGrab.db')).toBe('/tmp/installed-smoke-data/tasks')
  })
  it('ignores debug desktop test data overrides in release cores', () => {
    vi.stubEnv('MEDIAGRAB_DESKTOP_CORE', '1')
    vi.stubEnv('MEDIAGRAB_DESKTOP_DEBUG', '0')
    vi.stubEnv('MEDIAGRAB_TASK_DATA_DIR', '')
    vi.stubEnv('MEDIAGRAB_DESKTOP_TEST_DATA_DIR', '/tmp/inherited-debug-test-data')
    vi.stubEnv('MEDIAGRAB_STARTUP_DIAGNOSTICS', '')
    vi.stubEnv('MEDIAGRAB_SMOKE_DATA_DIR', '')
    expect(resolveTaskDataDir('/tmp/production/mediaGrab.db')).toMatch(
      new RegExp('^' + os.homedir() + '/\\.mediagrab/tasks/[a-f0-9]{16}$'),
    )
  })
  it('keeps development artifacts by the database and honors explicit isolation', () => {
    vi.stubEnv('MEDIAGRAB_DESKTOP_CORE', ''); vi.stubEnv('MEDIAGRAB_TASK_DATA_DIR', '')
    expect(resolveTaskDataDir('/tmp/core/mediaGrab.db')).toBe('/tmp/core/tasks')
    vi.stubEnv('MEDIAGRAB_TASK_DATA_DIR', '/tmp/task-test')
    expect(resolveTaskDataDir('/tmp/core/mediaGrab.db')).toBe('/tmp/task-test')
  })
})

describe('resolveDownloadDir', () => {
  it('expands the default Downloads directory under the current user home', () => {
    expect(resolveDownloadDir('~/Downloads/mediaGrab', '/tmp/mediaGrab-test'))
      .toBe(path.join(os.homedir(), 'Downloads', 'mediaGrab'))
  })

  it('preserves configured absolute directories', () => {
    expect(resolveDownloadDir('/tmp/mediaGrab-downloads', '/tmp/mediaGrab-test'))
      .toBe('/tmp/mediaGrab-downloads')
  })
})
