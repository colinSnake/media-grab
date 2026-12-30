import { useEffect, useRef, useState, type ReactNode } from 'react'
import { FileVideo2, Image as ImageIcon } from 'lucide-react'
import type { UpscaleKind } from '@mediagrab/shared'
import { upscaleApi } from '../api'
import { loadUpscaleCover } from '../lib/upscale-cover'

export function UpscaleTaskCover({ taskId, kind = 'video', revision, children }: { taskId: string; kind?: UpscaleKind; revision?: string; children: ReactNode }) {
  const element = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  const [source, setSource] = useState('')
  useEffect(() => {
    if (!element.current) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) { setVisible(true); observer.disconnect() }
    }, { rootMargin: '120px' })
    observer.observe(element.current)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (!visible) return
    let disposed = false, url = ''
    const controller = new AbortController()
    setSource('')
    const sleep = (ms: number) => new Promise<void>((resolve) => {
      const finish = () => { clearTimeout(timer); controller.signal.removeEventListener('abort', finish); resolve() }
      const timer = setTimeout(finish, ms)
      controller.signal.addEventListener('abort', finish, { once: true })
      if (controller.signal.aborted) finish()
    })
    void loadUpscaleCover(() => upscaleApi.cover(taskId, controller.signal), controller.signal, sleep).then((image) => {
      if (disposed || !image) return
      url = URL.createObjectURL(image)
      setSource(url)
    }).catch(() => { /* A missing/moved source must not break task actions. */ })
    return () => { disposed = true; controller.abort(); if (url) URL.revokeObjectURL(url) }
  }, [taskId, visible, revision])
  return <div ref={element} className="upscale-job-cover">
    {kind === 'image' ? <ImageIcon className="upscale-cover-fallback" aria-hidden="true" /> : <FileVideo2 className="upscale-cover-fallback" aria-hidden="true" />}
    {source && <img src={source} alt={kind === 'image' ? '源图片预览' : '源视频首帧'} onError={() => setSource('')} />}
    {children}
  </div>
}
