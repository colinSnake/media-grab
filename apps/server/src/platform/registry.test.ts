import { describe, expect, it, vi } from 'vitest'
import { MediaRegistry } from './registry.js'
import * as extractor from './ytdlp.js'

function registry(): MediaRegistry {
  return new MediaRegistry({
    bili: {} as never,
    config: { get: () => ({ ytDlpPath: '' }) } as never,
  })
}

describe('MediaRegistry platform readiness', () => {
  it('rechecks a repaired executable on demand while sharing concurrent probes', async () => {
    const tools = registry()
    const status = { available: true, path: 'test', version: '1', error: '' }
    const check = vi.spyOn(extractor, 'checkYtDlp').mockResolvedValueOnce({ ...status, available: false }).mockResolvedValue(status)
    try {
      expect((await tools.extractorStatus()).available).toBe(false)
      expect((await tools.extractorStatus()).available).toBe(false)
      const refreshed = await Promise.all([tools.extractorStatus(true), tools.extractorStatus(true)])
      expect(refreshed).toEqual([status, status])
      expect(await tools.extractorStatus()).toEqual(status)
      expect(check).toHaveBeenCalledTimes(2)
    } finally {
      check.mockRestore()
    }
  })

  it('keeps native B站 readiness independent from yt-dlp', () => {
    expect(registry().platformReadiness('bilibili', false)).toEqual({ ready: true, reason: '' })
  })

  it('reports extractor dependency when yt-dlp is unavailable', () => {
    expect(registry().platformReadiness('douyin', false)).toEqual({ ready: false, reason: '需要 yt-dlp extractor' })
  })

  it('reports a registered extractor platform ready when the tool is available', () => {
    expect(registry().platformReadiness('youtube', true)).toEqual({ ready: true, reason: '' })
  })
})
