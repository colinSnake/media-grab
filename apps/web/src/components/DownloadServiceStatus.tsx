import { RotateCw, Server } from 'lucide-react'
import type { MediaToolStatus } from '../api'
import { ServiceStatusPopover } from './ServiceStatusPopover'

export function DownloadServiceStatus({ connection, extractor, ffmpeg, retryCount, onRecheck }: {
  connection: 'connecting' | 'ready' | 'disconnected'
  extractor: MediaToolStatus | null
  ffmpeg: MediaToolStatus | null
  onRecheck: () => void
  retryCount: number
}) {
  const connected = connection === 'ready'
  const missing = extractor?.available === false || ffmpeg?.available === false
  const checking = extractor === null || ffmpeg === null
  const state = connection === 'disconnected' ? 'unavailable' : !connected ? 'checking' : missing ? 'unavailable' : checking ? 'checking' : 'ready'
  const label = !connected ? connection === 'connecting' ? '连接中' : '未连接' : missing ? '依赖不可用' : checking ? '检查中' : '已就绪'
  const serviceLabel = connected ? '已连接' : retryCount > 0 ? `正在重连 · 第 ${retryCount} 次` : connection === 'disconnected' ? '未连接' : '正在启动'
  return <ServiceStatusPopover title="下载服务" state={state} label={label} icon={<Server aria-hidden="true" />} className="download-service" action={
    <button type="button" className="service-status-refresh" aria-label="重新检查下载组件" data-tooltip="重新检查" disabled={!connected || checking} onClick={onRecheck}><RotateCw /></button>
  }>
    <dl className="service-status-details">
      <div><dt>服务</dt><dd>{serviceLabel}</dd></div>
      <div><dt>yt-dlp</dt><dd>{!connected ? '待连接' : extractor === null ? '检查中' : extractor.available ? extractor.version || '可用' : '不可用'}</dd></div>
      <div><dt>FFmpeg</dt><dd>{!connected ? '待连接' : ffmpeg === null ? '检查中' : ffmpeg.available ? ffmpeg.version.split(' ').slice(0, 3).join(' ') || '可用' : '不可用'}</dd></div>
    </dl>
    {connected && ffmpeg && !ffmpeg.available && <p className="service-status-reason" role="alert">FFmpeg 不可用，无法合并或提取音轨。请恢复组件后重新检查。</p>}
    {connected && extractor && !extractor.available && <p className="service-status-reason" role="alert">yt-dlp 不可用，请在设置中检查可执行文件路径。</p>}
  </ServiceStatusPopover>
}
