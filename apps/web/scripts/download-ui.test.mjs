import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

let vite, prepareDownload, TaskRow
before(async () => {
  vite = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)), configFile: false, appType: 'custom', logLevel: 'error',
    optimizeDeps: { noDiscovery: true }, esbuild: { jsx: 'automatic' }, server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  })
  ;({ prepareDownload } = await vite.ssrLoadModule('/src/lib/download-selection.ts'))
  ;({ TaskRow } = await vite.ssrLoadModule('/src/components/TaskRow.tsx'))
})
after(async () => { await vite?.close() })

const source = 'https://b23.tv/short'
const bili = {
  bvid: 'BV1GJ411x7h7', input: 'BV1GJ411x7h7', cid: 42, page: 2, title: '分段二',
  qualities: [{ qn: 80, label: '1080P', available: true }, { qn: 112, available: false }], audioQualities: [{ available: true }],
}
const selection = { input: source, preview: { source, result: bili }, quality: 80, mode: 'video+audio', audioContainer: 'm4a', ffmpeg: true, extractor: true }
const decide = (changes = {}) => prepareDownload({ ...selection, ...changes })

test('a resolved short link retains the selected part and exact quality, but edits invalidate it', () => {
  assert.deepEqual(decide().request, { start: false, input: bili.input, bvid: bili.bvid, cid: 42, title: '分段二', platform: 'bilibili', mode: 'video+audio', audioContainer: 'm4a', qn: 80, qualityLabel: '1080P' })
  for (const change of [{ input: 'new link' }, { preview: null }, { quality: null }, { quality: 112 }, { quality: 64 }]) {
    assert.equal(decide(change).request, undefined)
  }
})

test('no video or audio tracks cannot create a task even after successful parsing', () => {
  const preview = { source, result: { ...bili, qualities: [], audioQualities: [] } }
  for (const mode of ['video', 'audio', 'video+audio']) assert.equal(decide({ mode, preview }).request, undefined)
  const audioOnly = decide({ mode: 'audio', quality: null, preview: { source, result: { ...bili, qualities: [] } } }).request
  assert.equal(audioOnly.mode, 'audio')
  assert.equal(audioOnly.qn, undefined)
})

test('Bilibili video-only does not depend on either external tool, extracting audio does', () => {
  for (const ffmpeg of [null, false]) {
    assert.equal(decide({ mode: 'video', ffmpeg, extractor: false }).request.qn, 80)
    for (const mode of ['audio', 'video+audio']) assert.match(decide({ mode, ffmpeg }).reason, /FFmpeg/)
  }
})

test('extractor resources require a live selection and only applicable dependencies', () => {
  const stream = { id: 'a', kind: 'video', label: '720P', available: true }
  const choose = (changes, patch = {}, platform = 'youtube') => decide({
    streamId: stream.id, mode: 'video', ffmpeg: false, preview: { source, result: { input: source, platform, streams: [{ ...stream, ...patch }] } }, ...changes,
  })
  assert.equal(choose({}).request.streamId, 'a')
  assert.match(choose({ extractor: false }).reason, /yt-dlp/)
  assert.match(choose({}, { combined: true }).reason, /FFmpeg/)
  assert.match(choose({}, {}, 'xiaohongshu').reason, /FFmpeg/)
  assert.equal(choose({}, { kind: 'image' }, 'xiaohongshu').request.mode, 'image')
  assert.equal(choose({ streamId: 'gone' }).request, undefined)
  assert.equal(choose({}, { available: false }).request, undefined)
  assert.equal(choose({}, { kind: 'audio' }).request, undefined)
  assert.match(choose({ mode: 'video+audio' }).reason, /音轨/)
})

const base = { id: 't', platform: 'bilibili', title: '测试', mode: 'video+audio', qualityLabel: '1080P', status: 'downloading', phase: 'audio', totalBytes: 1000, downloadedBytes: 420, speedBps: 100, files: [], error: '', updatedAt: 1 }
const render = (patch = {}, variant = 'detail') => renderToStaticMarkup(createElement(TaskRow, {
  task: { ...base, ...patch }, variant, onSelect() {}, onStart() {}, onCancel() {}, onRetry() {}, onRemove() {},
}))

test('row opens a dialog, cancel is a separate button and active tasks cannot be deleted by accident', () => {
  for (const variant of ['compact', 'detail']) {
    for (const status of ['downloading', 'waiting', 'merging']) {
      const html = render({ status }, variant)
      assert.match(html, /<button [^>]*aria-haspopup="dialog"[^>]*aria-label="查看任务详情/)
      assert.match(html, /<\/button>.*<button [^>]*class="task-command cancel".*取消<\/button>/s)
      assert.doesNotMatch(html, /点击取消|删除历史|删除队列/)
    }
  }
  assert.match(render({ status: 'queued' }), /待启动.*开始/s)
  assert.doesNotMatch(render({ status: 'queued' }), /取消/)
  assert.match(render({ status: 'waiting' }), /排队中/)
})

test('only known in-flight totals show a percentage and ETA, merging drops the transfer rate', () => {
  const known = render()
  assert.match(known, /下载音频.*42% · 100 B\/s · 约 6 秒/s)
  assert.match(known, /aria-valuenow="42"/)
  const unknown = render({ totalBytes: 0, phase: 'video' })
  assert.match(unknown, /下载视频.*420 B · 100 B\/s/s)
  assert.doesNotMatch(unknown, /aria-valuenow|\d+%|约 \d+ 秒/)
  assert.doesNotMatch(render({ downloadedBytes: 1000 }), /100%/)
  const merging = render({ status: 'merging', phase: 'merge' })
  assert.match(merging, /正在合并/)
  assert.doesNotMatch(merging, /aria-valuenow|B\/s|\d+%/)
})

test('history shows distinct outcomes, the failure reason and explicit file actions', () => {
  assert.match(render({ status: 'fail', error: '源文件失效' }), /源文件失效.*重试/s)
  assert.match(render({ status: 'stopped' }), /已取消.*重新下载/s)
  assert.match(render({ status: 'success', fileName: 'clip.mp4' }), /已完成.*保存文件.*重新下载/s)
})
