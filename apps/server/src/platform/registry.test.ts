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

describe('short lived queue selection', () => {
  const input = 'https://www.douyin.com/video/12345'
  function sample() {
    let cookie = 'first', executable = 'one'
    const media = new MediaRegistry({
      bili: {} as never, config: { get: () => ({ ytDlpPath: executable }) } as never,
      cookieProviders: { douyin: () => cookie },
    })
    const parse = vi.fn(async () => ({
      platform: 'douyin' as const, input, id: '12345', title: 'video', authorName: '', cover: 'https://cdn.test/secret',
      durationSec: 3, itemCount: 1, capabilities: { video: true, audio: true, image: false, download: true },
      streams: [{ id: 'format1', kind: 'video' as const, label: '720P', available: true, reason: '', combined: true,
        url: 'https://cdn.test/secret', backupUrls: ['https://cdn.test/backup'], httpHeaders: { Referer: 'private' } }],
    }))
    media.register({ platform: 'douyin', parse })
    return { media, parse, switchAccount: () => { cookie = 'second' }, switchTool: () => { executable = 'two' } }
  }

  it('reuses only the resolved metadata for enqueue and always resolves live URLs at start', async () => {
    const { media, parse } = sample()
    await media.parse('https://v.douyin.com/abc/')
    expect(media.recentSelection(input)?.streams[0]?.id).toBe('format1')
    expect(JSON.stringify(media.recentSelection(input))).not.toMatch(/cdn.test|private|httpHeaders|backupUrls/)
    expect(media.recentSelection(input + '0')).toBeUndefined()
    expect(parse).toHaveBeenCalledOnce()
    parse.mockRejectedValueOnce(new Error('removed'))
    await expect(media.streamsForDownload({ platform: 'douyin', input })).rejects.toThrow('removed')
    expect(parse).toHaveBeenCalledTimes(2)
  })

  it('passes the selected stream id and cancellation signal only on download', async () => {
    const { media, parse } = sample()
    const signal = new AbortController().signal
    const streamId = 'douyin-public:format1'
    await media.parse(input)
    await media.streamsForDownload({ platform: 'douyin', input, streamId, signal })
    expect(parse).toHaveBeenNthCalledWith(1, input)
    expect(parse).toHaveBeenNthCalledWith(2, input, { streamId, signal })
  })

  it('expires and invalidates the selection on credential, tool and adapter changes', async () => {
    const { media, parse, switchAccount, switchTool } = sample()
    vi.useFakeTimers()
    try {
      for (const change of [switchAccount, switchTool, () => vi.advanceTimersByTime(61_000), () => media.register({ platform: 'douyin', parse })]) {
        await media.parse(input)
        expect(media.recentSelection(input)).toBeDefined()
        change()
        expect(media.recentSelection(input)).toBeUndefined()
      }
    } finally { vi.useRealTimers() }
  })

  it('does not let a late preview overwrite a newer selection', async () => {
    const { media, parse } = sample()
    const previous = await parse()
    let finish!: (result: typeof previous) => void
    parse.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const pending = media.parse(input)
    await media.parse(input)
    finish({ ...previous, title: 'stale' })
    await pending
    expect(media.recentSelection(input)?.title).toBe('video')
  })

  it('discards the previous preview when a refresh fails', async () => {
    const { media, parse } = sample()
    await media.parse(input)
    parse.mockRejectedValueOnce(new Error('expired'))
    await expect(media.parse(input)).rejects.toThrow('expired')
    expect(media.recentSelection(input)).toBeUndefined()
  })
})
