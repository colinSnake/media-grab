import {
  ArrowDownToLine,
  CalendarClock,
  Check,
  CircleAlert,
  Clock3,
  Copy,
  FileAudio2,
  FileImage,
  FileVideo2,
  FolderDown,
  FolderOpen,
  Gauge,
  HardDrive,
  Link2,
  LoaderCircle,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { isCancellable, platformLabel, qualityMeta, taskProgress, type TaskSnapshot } from '@mediagrab/shared'
import { fetchWithCoreAuth } from '../api'
import { isDesktop, openDownloadFile } from '../native'
import { PlatformLogo } from './PlatformLogo'
import { TaskIconButton, TaskIconTooltip } from './TaskIconTooltip'

export type DownloadResult = { status: 'success' | 'fail'; error?: string }

export function isTerminalTask(task: TaskSnapshot): boolean {
  return task.status === 'success' || task.status === 'fail' || task.status === 'stopped'
}

function taskStatusLabel(status: TaskSnapshot['status']): string {
  const labels: Record<TaskSnapshot['status'], string> = {
    queued: '待启动',
    waiting: '排队中',
    downloading: '下载中',
    merging: '处理中',
    success: '下载成功',
    fail: '失败',
    stopped: '已取消',
  }
  return labels[status]
}

function taskFileUrl(id: string, kind?: 'video' | 'audio' | 'image'): string {
  return `/api/tasks/${encodeURIComponent(id)}/file${kind ? `?kind=${kind}` : ''}`
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  for (const unit of units) {
    if (value < 1024 || unit === units[units.length - 1]) return `${value.toFixed(value >= 10 ? 0 : 1)} ${unit}`
    value /= 1024
  }
  return `${bytes} B`
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '剩余时间未知'
  const rounded = Math.ceil(seconds)
  if (rounded < 60) return `约 ${rounded} 秒`
  const minutes = Math.floor(rounded / 60)
  const rest = rounded % 60
  return rest === 0 ? `约 ${minutes} 分钟` : `约 ${minutes} 分 ${rest} 秒`
}

function formatElapsedDuration(milliseconds: number): string {
  if (milliseconds < 1000) return '不足 1 秒'
  const seconds = Math.round(milliseconds / 1000)
  if (seconds < 60) return `${seconds} 秒`
  const minutes = Math.floor(seconds / 60)
  return `${minutes} 分 ${seconds % 60} 秒`
}

function phaseLabel(task: TaskSnapshot): string {
  if (task.status === 'success') return '已完成'
  if (task.status === 'merging' || (task.status === 'downloading' && task.phase === 'merge')) {
    return task.mode === 'video+audio' ? '正在合并' : task.mode === 'audio' ? '处理音频' : '保存文件'
  }
  if (task.status !== 'downloading') return taskStatusLabel(task.status)
  if (task.phase === 'video') return '下载视频'
  if (task.phase === 'audio') return '下载音频'
  if (task.phase === 'image') return '下载图片'
  return '准备中'
}

function detailsStatus(task: TaskSnapshot, downloadResult?: DownloadResult): string {
  if (downloadResult?.status === 'success') return '下载成功'
  if (downloadResult?.status === 'fail') return '文件操作失败'
  return taskStatusLabel(task.status)
}

export function TaskStatusIndicator({ status, error, focusable = true }: { status: TaskSnapshot['status']; error?: string; focusable?: boolean }) {
  const label = error ? `${taskStatusLabel(status)}：${error}` : taskStatusLabel(status)
  return <TaskIconTooltip label={label}>
    <span className={`task-indicator ${status}`} role="img" aria-label={label} tabIndex={focusable ? 0 : undefined}>
      {status === 'success' ? <Check /> : status === 'fail' || status === 'stopped' ? <X /> : status === 'waiting' || status === 'queued' ? <Clock3 /> : status === 'downloading' || status === 'merging' ? <span className="task-scan-mark" aria-hidden="true" /> : <LoaderCircle className="spin" />}
    </span>
  </TaskIconTooltip>
}

export interface TaskRowProps {
  task: TaskSnapshot
  variant?: 'compact' | 'detail'
  selected?: boolean
  isHistory?: boolean
  onSelect?: (id: string) => void
  downloadDirectory?: string
  downloadResult?: DownloadResult
  onCancel?: (id: string) => void | Promise<void>
  onStart?: (id: string) => void | Promise<void>
  onRetry?: (id: string) => void | Promise<void>
  onRemove?: (id: string) => void | Promise<void>
  removeLabel?: string
  onDownloadResult?: (id: string, result: DownloadResult) => void
}

export function TaskRow({ task, variant = 'detail', selected = false, isHistory = false, onSelect, downloadDirectory, downloadResult, onCancel, onStart, onRetry, onRemove, removeLabel = '删除历史任务', onDownloadResult }: TaskRowProps) {
  const [isSaving, setIsSaving] = useState(false)
  const [busyAction, setBusyAction] = useState<'cancel' | 'start' | 'retry' | 'remove' | null>(null)
  const openRef = useRef<HTMLButtonElement>(null)
  const dialogRef = useRef<HTMLElement>(null)
  const [showDetails, setShowDetails] = useState(false)
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')

  useEffect(() => {
    if (!showDetails) return
    const trigger = openRef.current
    const buttons = dialogRef.current?.querySelectorAll('button')
    buttons?.[0]?.focus()
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setShowDetails(false)
      if (event.key !== 'Tab' || !buttons?.length) return
      const first = buttons[0], last = buttons[buttons.length - 1]
      if (document.activeElement === (event.shiftKey ? first : last)) {
        event.preventDefault()
        ;(event.shiftKey ? last : first)?.focus()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      trigger?.focus({ preventScroll: true })
    }
  }, [showDetails])

  async function runAction(action: 'cancel' | 'start' | 'retry' | 'remove', handler: (id: string) => void | Promise<void>) {
    if (busyAction !== null) return
    setBusyAction(action)
    try {
      await handler(task.id)
    } finally {
      setBusyAction(null)
    }
  }

  async function downloadFile() {
    if (isSaving) return
    setIsSaving(true)
    try {
      const targets = task.mode === 'video+audio' && outputFiles.length > 1
        ? outputFiles
        : outputFiles.slice(0, 1)
      if (targets.length === 0) throw new Error('没有可下载的输出文件。')
      const downloads: Array<{ fileName: string; blob: Blob }> = []
      for (const target of targets) {
        const kind = 'legacy' in target ? undefined : target.kind
        if (isHistory && isDesktop()) {
          const directory = task.outputDir ?? downloadDirectory
          if (!directory) throw new Error('找不到文件保存目录，请检查下载设置。')
          await openDownloadFile(directory, target.fileName)
          continue
        }
        const response = await fetchWithCoreAuth(taskFileUrl(task.id, kind))
        if (!response.ok) {
          const data = await response.json().catch(() => null) as { error?: { code?: string; message?: string } } | null
          throw new Error(response.status === 404 && data?.error?.code === 'FILE_NOT_FOUND'
            ? '文件不存在，请点击重新下载。'
            : data?.error?.message ?? `HTTP ${response.status}`)
        }
        downloads.push({ fileName: target.fileName, blob: await response.blob() })
      }
      for (const download of downloads) {
        const url = URL.createObjectURL(download.blob)
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.download = download.fileName
        document.body.append(anchor)
        anchor.click()
        anchor.remove()
        window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
      }
      onDownloadResult?.(task.id, { status: 'success' })
    } catch (error) {
      onDownloadResult?.(task.id, { status: 'fail', error: error instanceof Error ? error.message : typeof error === 'string' ? error : '文件操作失败' })
    } finally {
      setIsSaving(false)
    }
  }

  async function copySourceLink() {
    const source = task.input || task.sourceId || task.bvid
    if (!source) return
    try {
      let copied = false
      if (navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(source)
          copied = true
        } catch {
          // Fall back when the WebView denies clipboard access.
        }
      }
      if (!copied) {
        const input = document.createElement('textarea')
        input.value = source
        input.setAttribute('readonly', '')
        input.style.position = 'fixed'
        input.style.opacity = '0'
        document.body.append(input)
        input.select()
        copied = document.execCommand('copy')
        input.remove()
      }
      if (!copied) throw new Error('复制失败')
      setCopyState('copied')
      window.setTimeout(() => setCopyState('idle'), 1800)
    } catch {
      setCopyState('failed')
      window.setTimeout(() => setCopyState('idle'), 2200)
    }
  }

  const terminal = isTerminalTask(task)
  const cancellable = isCancellable(task.status) && onCancel !== undefined
  const title = task.title || task.bvid || task.input
  const modeLabel = task.mode === 'image' ? '图片' : task.mode === 'audio'
    ? `音频 ${task.audioContainer ?? 'm4a'}`
    : task.mode === 'video' ? '仅视频' : '视频 + 音频'
  const resolutionLabel = task.qualityLabel ?? (task.qn === undefined ? '' : qualityMeta(task.qn)?.label ?? `${task.qn}P`)
  const processing = task.status === 'merging' || task.phase === 'merge'
  const transferring = task.status === 'downloading' && !processing && task.phase !== 'pending'
  const percent = task.status === 'success' ? 100
    : task.totalBytes > 0 && !processing && task.downloadedBytes < task.totalBytes
      ? Math.floor(taskProgress(task) * 100) : undefined
  const averageSpeedBps = task.transferDurationMs && task.downloadedBytes > 0
    ? Math.round(task.downloadedBytes * 1000 / task.transferDurationMs)
    : 0
  const transferSize = task.totalBytes > 0
    ? `${formatBytes(task.downloadedBytes)} / ${formatBytes(task.totalBytes)}`
    : `${formatBytes(task.downloadedBytes)} 已下载`
  const remainingSeconds = transferring && task.speedBps > 0 && task.totalBytes > task.downloadedBytes
    ? (task.totalBytes - task.downloadedBytes) / task.speedBps
    : 0
  const speed = transferring && task.speedBps > 0 ? `${formatBytes(task.speedBps)}/s` : ''
  const phase = phaseLabel(task)
  const showBar = task.status === 'downloading' || task.status === 'merging'
  const progressBar = <span className={`task-progress-bar ${percent === undefined ? 'indeterminate' : ''}`}
    role="progressbar" aria-label={phase} aria-valuenow={percent}>
    <span style={percent === undefined ? undefined : { width: `${percent}%` }} />
  </span>
  const progressText = transferring && percent !== undefined ? `${percent}%` : transferring ? formatBytes(task.downloadedBytes) : ''

  const savedAt = new Date(task.updatedAt)
  const savedAtLabel = Number.isFinite(savedAt.getTime()) ? savedAt.toLocaleString() : ''
  const statusLabel = detailsStatus(task, downloadResult)
  const statusClass = downloadResult?.status === 'fail' ? 'fail' : task.status
  const errorDetails = downloadResult?.status === 'fail' ? downloadResult.error : task.error
  const sourceLink = task.input || task.sourceId || task.bvid || '未提供'
  const outputFiles = task.files.length > 0 ? task.files : task.fileName ? [{ kind: task.mode === 'audio' ? 'audio' as const : task.mode === 'image' ? 'image' as const : 'video' as const, fileName: task.fileName, legacy: true }] : []
  return (
    <div
      className={`${variant === 'compact' ? 'task-row' : `task-view-row ${terminal ? 'terminal' : ''}`} ${selected ? 'is-selected' : ''}`}
      role="listitem"
      aria-current={selected ? 'true' : undefined}
    >
      <button ref={openRef} type="button" className="task-open" aria-haspopup="dialog"
        aria-label={`查看任务详情，${title}，${phase}`}
        onClick={() => { onSelect?.(task.id); setShowDetails(true) }}>
        <span className={`task-platform-icon ${task.platform}`} data-tooltip={platformLabel[task.platform]}>
          {task.platform === 'unknown' ? <FileVideo2 /> : <PlatformLogo platform={task.platform} />}
        </span>
        <span className="task-title">
          <strong data-tooltip={title}>{title}</strong>
          {variant === 'detail' ? <span className="task-meta">
            <span className={`task-mode-tag ${task.mode}`}>{modeLabel}</span>
            {resolutionLabel !== '' && <span className="task-resolution-tag" data-tooltip={resolutionLabel}>{resolutionLabel}</span>}
            {task.status === 'fail' && task.error && <small className="task-failure" data-tooltip={task.error}>{task.error}</small>}
          </span> : <small>{[phase, progressText, speed].filter(Boolean).join(' · ')}</small>}
        </span>
        {variant === 'detail' && <span className={`task-state ${task.status} ${showBar ? 'running' : ''}`}>
          <span className="task-state-line">
            <span>{phase}</span>
            {transferring && <span className="task-rate">{[progressText, speed, remainingSeconds > 0 && formatDuration(remainingSeconds)].filter(Boolean).join(' · ')}</span>}
          </span>
          {showBar && progressBar}
        </span>}
      </button>
      <span className="task-actions">
        {task.status === 'queued' && onStart && <button className="task-command start" type="button" onClick={() => void runAction('start', onStart)} disabled={busyAction !== null}>
          {busyAction === 'start' ? <LoaderCircle className="spin" /> : <ArrowDownToLine />}开始
        </button>}
        {cancellable && <button className="task-command cancel" type="button" onClick={() => void runAction('cancel', onCancel)} disabled={busyAction !== null}>
          {busyAction === 'cancel' ? <LoaderCircle className="spin" /> : <X />}取消
        </button>}
        {variant === 'detail' && task.status === 'success' && outputFiles.length > 0 && (
          <button className="task-command start" type="button" onClick={() => void downloadFile()} disabled={isSaving || busyAction !== null} aria-busy={isSaving}>
            {isSaving ? <LoaderCircle className="spin" /> : isHistory && isDesktop() ? <FolderOpen /> : <FolderDown />}
            {isHistory && isDesktop() ? '打开文件' : '保存文件'}
          </button>
        )}
        {terminal && onRetry && <button className="task-command retry" type="button" onClick={() => void runAction('retry', onRetry)} disabled={busyAction !== null || isSaving}>
          {busyAction === 'retry' ? <LoaderCircle className="spin" /> : <RotateCcw />}{task.status === 'fail' ? '重试' : '重新下载'}
        </button>}
        {(terminal || task.status === 'queued') && onRemove && <TaskIconButton className="task-action" type="button" label={busyAction === 'remove' ? '正在删除任务' : removeLabel} onClick={() => void runAction('remove', onRemove)} disabled={busyAction !== null || isSaving} aria-busy={busyAction === 'remove'}>{busyAction === 'remove' ? <LoaderCircle className="spin" /> : <Trash2 />}</TaskIconButton>}
      </span>
      {showDetails && createPortal(<div className="modal-backdrop task-details-backdrop" role="presentation" onClick={() => setShowDetails(false)}>
        <section ref={dialogRef} className="task-details-modal" role="dialog" aria-modal="true" aria-labelledby={`task-details-title-${task.id}`} onClick={(event) => event.stopPropagation()}>
          <div className="modal-heading task-details-heading">
            <div className="task-details-heading-copy">
              <span className={`task-platform-icon ${task.platform}`} aria-hidden="true">{task.platform === 'unknown' ? <FileVideo2 /> : <PlatformLogo platform={task.platform} />}</span>
              <div><h2 id={`task-details-title-${task.id}`}>任务详情</h2><span className="task-details-title" data-tooltip={title}>{title}</span></div>
            </div>
            <button className="icon-button" type="button" data-tooltip="关闭详情" aria-label="关闭详情" onClick={() => setShowDetails(false)}><X /></button>
          </div>
          <div className="task-details-content">
            <section className="task-detail-section task-resource-section">
              <span className="task-detail-inline-icon large">{task.mode === 'image' ? <FileImage /> : <FileAudio2 />}</span>
              <div className="task-detail-copy">
                <strong className="task-detail-label">资源配置</strong>
                <div className="task-resource-values"><span className={`task-mode-tag ${task.mode}`}>{modeLabel}</span>{resolutionLabel !== '' && <span className="task-resolution-tag">{resolutionLabel}</span>}<span className={`task-platform-pill ${task.platform}`}>{platformLabel[task.platform]}</span><span className={`task-result-tag ${statusClass}`}>{statusLabel}</span></div>
              </div>
            </section>
            <section className="task-detail-section task-source-row">
              <span className="task-detail-inline-icon large"><Link2 /></span>
              <div className="task-source-content">
                <strong className="task-detail-label">来源链接</strong>
                <div className="task-source-value-row">
                  <span className="task-detail-source-value" data-tooltip={sourceLink}>{sourceLink}</span>
                  <button className={`task-copy-button ${copyState}`} type="button" onClick={() => void copySourceLink()} disabled={sourceLink === '未提供'} data-tooltip={copyState === 'copied' ? '已复制' : copyState === 'failed' ? '复制失败' : '复制来源链接'} aria-label={copyState === 'copied' ? '链接已复制' : copyState === 'failed' ? '复制链接失败' : '复制来源链接'}>
                    {copyState === 'copied' ? <Check /> : <Copy />}
                  </button>
                </div>
              </div>
            </section>
            <div className="task-detail-file-row">
              <section className="task-detail-file-item output"><span className="task-detail-inline-icon large">{task.mode === 'image' ? <FileImage /> : <FileVideo2 />}</span><div><strong className="task-detail-label">输出文件</strong>{outputFiles.length ? outputFiles.map((file) => <span className="task-detail-file-value" key={file.kind} data-tooltip={file.fileName}>{file.fileName}</span>) : <span className="task-detail-file-value">尚未生成</span>}</div></section>
              <section className="task-detail-file-item"><span className="task-detail-inline-icon large"><HardDrive /></span><div><strong className="task-detail-label">文件大小</strong><span className="task-detail-file-value">{task.totalBytes > 0 ? formatBytes(task.totalBytes) : '未知'}</span></div></section>
              <section className="task-detail-file-item"><span className="task-detail-inline-icon large"><CalendarClock /></span><div><strong className="task-detail-label">更新时间</strong><span className="task-detail-file-value" data-tooltip={savedAtLabel}>{savedAtLabel || '未知'}</span></div></section>
            </div>
            {task.status !== 'queued' && <section className="task-detail-section task-detail-progress">
              <div className="task-detail-section-heading"><span><Gauge /></span><div><small>{terminal ? '下载记录' : phase}</small><strong>{percent !== undefined ? `${percent}%` : processing && !terminal ? '正在处理' : '总进度未知'}</strong></div><span className="task-detail-progress-size">{transferSize}</span></div>
              {(percent !== undefined || showBar) && progressBar}
              <small className="task-detail-progress-meta">{terminal
                ? `平均速率 ${averageSpeedBps > 0 ? `${formatBytes(averageSpeedBps)}/s` : '无记录'} · 传输耗时 ${task.transferDurationMs ? formatElapsedDuration(task.transferDurationMs) : '无记录'}`
                : processing ? '传输完成，正在生成文件' : [speed || phase, remainingSeconds > 0 && formatDuration(remainingSeconds)].filter(Boolean).join(' · ')}</small>
            </section>}
            {errorDetails && task.status !== 'stopped' && <section className="task-detail-error"><CircleAlert /><div><strong>错误原因</strong><p>{errorDetails}</p></div></section>}
          </div>
        </section>
      </div>, document.body)}
    </div>
  )
}
