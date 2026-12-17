import { UpscalePage } from './components/UpscalePage'
import { GlobalUpscaleEngineStatus, UpscaleEngineProvider } from './components/UpscaleEngineProvider'
import { DownloadServiceStatus } from './components/DownloadServiceStatus'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { getCurrentWindow } from '@tauri-apps/api/window'
import {
  Activity,
  ArrowDownToLine,
  ArrowRight,
  Check,
  Clock3,
  ChevronDown,
  Globe2,
  Link2,
  ListChecks,
  LoaderCircle,
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Settings2,
  Sun,
  WandSparkles,
  X,
} from 'lucide-react'
import type {
  AccountSummary,
  AccountPlatform,
  AppConfig,
  AppConfigPatch,
  AudioContainer,
  CookieAccountPlatform,
  DownloadMode,
  PublicMediaParseResult,
  Platform,
  TaskSnapshot,
} from '@mediagrab/shared'
import { compareTaskCreation, detectPlatform, platformCatalog, platformLabel, taskDedupeKey } from '@mediagrab/shared'
import { cancelTask, clearCookie, createTask, getAccounts, getConfig, getCookieStatus, getExtractorStatus, getFfmpegStatus, getHealth, getTaskEventConnection, getTasks, importBiliAccount, isAccountAuthenticationError, parseMedia, parseUniversalMedia, patchConfig, removeAccount, removeTask, retryTask, saveCookie, startTask, verifyAccount, RequestError, type HealthResponse, type MediaToolStatus } from './api'
import logoUrl from './assets/mediagrab-logo-small.svg'
import { TaskRow, type DownloadResult } from './components/TaskRow'
import { TaskIconTooltip } from './components/TaskIconTooltip'
import { GlobalTooltip } from './components/GlobalTooltip'
import { TaskSearchDialog } from './components/TaskSearchDialog'
import { isTerminalTask } from './components/TaskRow'
import { SettingsModal } from './components/SettingsModal'
import { MediaPreview } from './components/MediaPreview'
import { PlatformLogo } from './components/PlatformLogo'
import { prepareDownload, type DownloadPreview } from './lib/download-selection'
import { modeOptions } from './lib/options'
import { applyCookieStatus, invalidateAccount, type CookieAccountState } from './lib/account-state'
import { chooseDownloadDirectory, notifyDownloadFinished } from './native'

type HistoryPlatformFilter = Platform | 'all'
type SettingsAccountPlatform = AccountPlatform | 'youtube'
type AutoSaveField = 'savePath' | 'ytDlpPath' | 'defaultDownloadMode'
type SettingsErrors = Partial<Record<AutoSaveField, string>>
type WorkspaceView = 'new' | 'queue' | 'history' | 'upscale'
type ThemeMode = 'system' | 'light' | 'dark'
type CoreConnection = 'connecting' | 'ready' | 'disconnected'

const THEME_STORAGE_KEY = 'mediagrab-theme'
const SIDEBAR_STORAGE_KEY = 'mediagrab-sidebar-collapsed'
const themeModes: ThemeMode[] = ['system', 'dark', 'light']
const themeLabels: Record<ThemeMode, string> = {
  system: '跟随系统',
  light: '浅色主题',
  dark: '深色主题',
}

const sourcePlatforms = platformCatalog.filter((platform) => platform.parse)
const heroTitlePrimary = '把喜欢的内容，'
const heroTitleAccent = '带回本地。'
const heroTitle = `${heroTitlePrimary}${heroTitleAccent}`

function readThemeMode(): ThemeMode {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY)
    if (stored === 'system' || stored === 'light' || stored === 'dark') return stored
  } catch {
    // Restricted webviews may not expose localStorage.
  }
  return 'system'
}

function isTauriDesktop(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

function uniqueTaskList(items: TaskSnapshot[]): TaskSnapshot[] {
  const seen = new Set<string>()
  return items.filter((task) => {
    const key = taskDedupeKey(task)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }).sort(compareTaskCreation)
}

function App() {
  const [themeMode, setThemeMode] = useState<ThemeMode>(readThemeMode)
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(() => {
    try {
      const stored = localStorage.getItem(SIDEBAR_STORAGE_KEY)
      if (stored !== null) return stored === 'true'
    } catch {
      // Keep the sidebar usable when storage is unavailable.
    }
    return window.matchMedia('(max-width: 760px)').matches
  })
  const [heroTitleLength, setHeroTitleLength] = useState(0)
  const [historyPlatform, setHistoryPlatform] = useState<HistoryPlatformFilter>('all')
  const [historyFilterOpen, setHistoryFilterOpen] = useState(false)
  const historyFilterRef = useRef<HTMLDivElement>(null)
  const [activeView, setActiveView] = useState<WorkspaceView>('new')
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
  const [input, setInput] = useState('')
  const inputElementRef = useRef<HTMLInputElement>(null)
  const [preview, setPreview] = useState<DownloadPreview | null>(null)
  const parseController = useRef<AbortController | null>(null)
  const [selectedStreamId, setSelectedStreamId] = useState<string | null>(null)
  const [selectedQuality, setSelectedQuality] = useState<number | null>(null)
  const [mode, setMode] = useState<DownloadMode>('video+audio')
  const modeTouchedRef = useRef(false)
  const [audioContainer, setAudioContainer] = useState<AudioContainer>('mp3')
  const [isParsing, setIsParsing] = useState(false)
  const [isEnqueuing, setIsEnqueuing] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'info' | 'error' | 'success'; text: string } | null>(null)
  const [showConnectionNotice, setShowConnectionNotice] = useState(true)
  const [health, setHealth] = useState<HealthResponse | null>(null)
  const [coreConnection, setCoreConnection] = useState<CoreConnection>('connecting')
  const [coreRetryCount, setCoreRetryCount] = useState(0)
  const [extractor, setExtractor] = useState<MediaToolStatus | null>(null)
  const [ffmpeg, setFfmpeg] = useState<MediaToolStatus | null>(null)
  const [toolRevision, setToolRevision] = useState(0)
  const [config, setConfig] = useState<AppConfig | null>(null)
  const configRef = useRef<AppConfig | null>(null)
  const settingsSaveTailRef = useRef<Promise<void>>(Promise.resolve())
  const settingsErrorsRef = useRef<SettingsErrors>({})
  const [settingsErrors, setSettingsErrors] = useState<SettingsErrors>({})
  const [draft, setDraft] = useState<AppConfigPatch>({})
  const [showSettings, setShowSettings] = useState(false)
  const [showTaskSearch, setShowTaskSearch] = useState(false)
  const [tasks, setTasks] = useState<TaskSnapshot[]>([])
  const notifiedTaskIdsRef = useRef(new Set<string>())
  const [downloadResults, setDownloadResults] = useState<Record<string, DownloadResult>>(() => {
    try {
      const stored = localStorage.getItem('mediagrab:download-results')
      if (stored !== null) {
        const value: unknown = JSON.parse(stored)
        if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
          return Object.fromEntries(Object.entries(value).filter(([, result]) =>
            result !== null && typeof result === 'object' && 'status' in result &&
            (result.status === 'success' || result.status === 'fail'))) as Record<string, DownloadResult>
        }
      }
      const legacy: unknown = JSON.parse(localStorage.getItem('mediagrab:downloaded-tasks') ?? '[]')
      return Array.isArray(legacy) ? Object.fromEntries(legacy.filter((id): id is string => typeof id === 'string').map((id) => [id, { status: 'success' }])) : {}
    } catch { return {} }
  })
  const [accounts, setAccounts] = useState<AccountSummary[]>([])
  const accountRevisionRef = useRef(0)
  const [accountAction, setAccountAction] = useState<{ id: string; action: 'activate' | 'verify' | 'delete' | 'clear-cookie' } | null>(null)
  const [activeAccountPlatform, setActiveAccountPlatform] = useState<SettingsAccountPlatform>('bilibili')
  const [accountCookie, setAccountCookie] = useState('')
  const [biliAuthFailed, setBiliAuthFailed] = useState(false)
  const [isSavingAccount, setIsSavingAccount] = useState(false)
  const cookieAccountPlatforms: CookieAccountPlatform[] = ['douyin', 'xiaohongshu', 'youtube']
  const [cookieAccounts, setCookieAccounts] = useState<Record<CookieAccountPlatform, CookieAccountState>>({
    douyin: { cookie: '', configured: false, saving: false, authFailed: false },
    xiaohongshu: { cookie: '', configured: false, saving: false, authFailed: false },
    youtube: { cookie: '', configured: false, saving: false, authFailed: false },
  })
  const visibleNotice = coreConnection === 'connecting' && showConnectionNotice
    ? { kind: 'info', text: coreRetryCount === 0 ? '正在启动下载服务，请稍等…' : `正在连接下载服务，第 ${coreRetryCount} 次重试…` }
    : coreConnection === 'disconnected' && showConnectionNotice
      ? { kind: 'error', text: `下载服务暂时不可用，仍在自动重试（第 ${coreRetryCount} 次）…` }
      : notice

  useEffect(() => {
    if (coreConnection === 'ready') {
      setShowConnectionNotice(false)
      return
    }
    setShowConnectionNotice(true)
    const timeout = window.setTimeout(() => setShowConnectionNotice(false), 3_000)
    return () => window.clearTimeout(timeout)
  }, [coreConnection])

  useEffect(() => {
    try { localStorage.setItem('mediagrab:download-results', JSON.stringify(downloadResults)) } catch { /* Keep session usable. */ }
  }, [downloadResults])

  useEffect(() => {
    if (notice === null) return
    const timeout = window.setTimeout(() => setNotice((current) => current === notice ? null : current), 3_000)
    return () => window.clearTimeout(timeout)
  }, [notice])

  useEffect(() => {
    if (!historyFilterOpen) return
    const handleOutsidePointerDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Node && historyFilterRef.current?.contains(target)) return
      setHistoryFilterOpen(false)
    }
    document.addEventListener('pointerdown', handleOutsidePointerDown)
    return () => document.removeEventListener('pointerdown', handleOutsidePointerDown)
  }, [historyFilterOpen])

  useLayoutEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const applyTheme = () => {
      const resolvedTheme = themeMode === 'system' ? (media.matches ? 'dark' : 'light') : themeMode
      document.documentElement.dataset.theme = resolvedTheme
      document.documentElement.style.colorScheme = resolvedTheme
      const themeColor = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', themeColor)
    }
    applyTheme()
    media.addEventListener('change', applyTheme)
    return () => media.removeEventListener('change', applyTheme)
  }, [themeMode])

  useEffect(() => {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, themeMode)
    } catch {
      // Keep the current session usable when storage is unavailable.
    }
  }, [themeMode])

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, String(isSidebarCollapsed))
    } catch {
      // Keep the current session usable when storage is unavailable.
    }
  }, [isSidebarCollapsed])

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setHeroTitleLength(heroTitle.length)
      return
    }

    let current = 0
    let timer = 0
    const tick = () => {
      current = current >= heroTitle.length ? 0 : current + 1
      setHeroTitleLength(current)
      timer = window.setTimeout(tick, current === heroTitle.length ? 1800 : current === 0 ? 420 : 140)
    }
    timer = window.setTimeout(tick, 420)
    return () => window.clearTimeout(timer)
  }, [])

  useLayoutEffect(() => {
    inputElementRef.current?.scrollTo({ left: 0 })
  }, [input])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeSettings()
        setShowTaskSearch(false)
        return
      }
      if (!isTauriDesktop() || !(event.metaKey || event.ctrlKey) || event.altKey) return
      if (event.key.toLowerCase() === 'l') {
        event.preventDefault()
        setActiveView('new')
        requestAnimationFrame(() => inputElementRef.current?.focus())
      } else if (event.key === ',') {
        event.preventDefault()
        setShowSettings(true)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const themeIcon = themeMode === 'system' ? <Monitor /> : themeMode === 'light' ? <Sun /> : <Moon />
  const nextThemeMode = themeModes[(themeModes.indexOf(themeMode) + 1) % themeModes.length] ?? 'system'
  const themeTooltip = themeLabels[themeMode]

  function handleWindowDragPointerDown(event: ReactPointerEvent<HTMLElement>) {
    if (event.button !== 0 || !isTauriDesktop()) return
    const target = event.target as HTMLElement
    if (target.closest('button, a, input, select, textarea, [role="button"]') !== null) return
    void getCurrentWindow().startDragging().catch(() => {})
  }

  useEffect(() => {
    let active = true
    let checking = false
    let initialized = false
    const startedAt = Date.now()
    let requestController: AbortController | undefined

    const initialize = async () => {
      const accountRevision = accountRevisionRef.current
      await Promise.allSettled([
        getConfig().then((configData) => {
          if (!active) return
          configRef.current = configData
          setConfig(configData)
          setDraft({
            savePath: configData.savePath,
            ytDlpPath: configData.ytDlpPath,
            defaultDownloadMode: configData.defaultDownloadMode,
            audioContainer: configData.audioContainer,
          })
          if (!modeTouchedRef.current) setMode(configData.defaultDownloadMode)
          setAudioContainer(configData.audioContainer)
        }).catch(() => { initialized = false }),
        getAccounts().then((data) => { if (active && accountRevision === accountRevisionRef.current) setAccounts(data.accounts) }),
        ...(['douyin', 'xiaohongshu', 'youtube'] as const).map((platform) => getCookieStatus(platform).then((data) => {
          if (!active || accountRevision !== accountRevisionRef.current) return
          setCookieAccounts((current) => ({
            ...current,
            [platform]: applyCookieStatus(current[platform], data),
          }))
        })),
      ])
    }

    const refresh = async () => {
      if (checking) return
      checking = true
      const controller = new AbortController()
      requestController = controller
      const timeout = window.setTimeout(() => controller.abort(), 5_000)
      try {
        const healthData = await getHealth(controller.signal)
        if (!active) return
        setHealth(healthData)
        setCoreConnection('ready')
        setCoreRetryCount(0)
        if (!initialized) {
          initialized = true
          void initialize()
        }
      } catch {
        if (!active) return
        setHealth(null)
        setCoreRetryCount((current) => current + 1)
        setCoreConnection(Date.now() - startedAt < 60_000 ? 'connecting' : 'disconnected')
      } finally {
        window.clearTimeout(timeout)
        checking = false
      }
    }

    void refresh()
    const timer = window.setInterval(() => void refresh(), 1_500)
    return () => {
      active = false
      requestController?.abort()
      window.clearInterval(timer)
    }
  }, [])

  function recheckTools() {
    setToolRevision(revision => revision + 1)
  }

  useEffect(() => {
    setExtractor(null)
    setFfmpeg(null)
    if (coreConnection !== 'ready') return
    const controller = new AbortController()
    const check = async (load: typeof getFfmpegStatus, update: (status: MediaToolStatus) => void) => {
      try {
        const status = await load(controller.signal)
        if (!controller.signal.aborted) update(status)
      } catch {
        if (!controller.signal.aborted) update({ available: false, version: '', path: '', error: '无法检查组件' })
      }
    }
    void check(signal => getExtractorStatus(signal, toolRevision > 0), setExtractor)
    void check(getFfmpegStatus, setFfmpeg)
    return () => controller.abort()
  }, [coreConnection, toolRevision])

  // Recheck saved authentication when settings open, regain focus, or stay open.
  useEffect(() => {
    if (!showSettings || coreConnection !== 'ready') return
    let active = true
    let refreshing = false
    const refresh = async () => {
      if (refreshing || document.visibilityState === 'hidden') return
      refreshing = true
      const revision = ++accountRevisionRef.current
      const canApply = () => active && revision === accountRevisionRef.current
      try {
        await Promise.allSettled([
          (async () => {
            const data = await getAccounts()
            if (!canApply()) return
            setAccounts(data.accounts)
            const account = data.accounts.find((item) => item.platform === 'bilibili' && item.active)
            if (account?.status !== 'active') return
            try {
              const verified = await verifyAccount(account.id)
              if (canApply()) {
                setAccounts((current) => current.map((item) => item.id === account.id ? verified : item))
                setBiliAuthFailed(false)
              }
            } catch (error) {
              if (canApply() && isAccountAuthenticationError(error)) {
                setBiliAuthFailed(true)
                setAccounts((current) => current.map((item) => item.id === account.id ? invalidateAccount(item) : item))
              }
            }
          })(),
          ...(['douyin', 'xiaohongshu', 'youtube'] as const).map(async (platform) => {
            const status = await getCookieStatus(platform)
            if (canApply()) setCookieAccounts((current) => ({ ...current, [platform]: applyCookieStatus(current[platform], status) }))
          }),
        ])
      } finally {
        refreshing = false
      }
    }
    void refresh()
    const timer = window.setInterval(() => void refresh(), 60_000)
    const onFocus = () => { void refresh() }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onFocus)
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onFocus)
    }
  }, [showSettings, coreConnection])

  useEffect(() => {
    let active = true
    let firstSnapshot = true
    const onTaskUpdate = (task: TaskSnapshot) => {
      if (task.status !== 'success' || notifiedTaskIdsRef.current.has(task.id)) return
      notifiedTaskIdsRef.current.add(task.id)
      void notifyDownloadFinished(task.title || task.fileName).catch(() => {})
    }
    const refresh = () => {
      void getTasks().then((next) => {
        if (!active) return
        if (firstSnapshot) {
          firstSnapshot = false
          for (const task of next) if (task.status === 'success') notifiedTaskIdsRef.current.add(task.id)
        } else {
          for (const task of next) onTaskUpdate(task)
        }
        setTasks(uniqueTaskList(next))
      }).catch(() => {})
    }
    refresh()
    let timer: number | undefined
    const startPolling = () => {
      if (timer === undefined) timer = window.setInterval(refresh, 1_500)
    }
    let socket: WebSocket | undefined
    void getTaskEventConnection().then(({ url, protocols }) => {
      if (!active) return
      socket = new WebSocket(url, protocols)
      socket.onopen = () => {
        if (timer !== undefined) {
          window.clearInterval(timer)
          timer = undefined
        }
      }
      socket.onmessage = (event) => {
        try {
          const message = JSON.parse(event.data as string) as { type?: string; task?: TaskSnapshot; id?: string }
          if (message.type === 'task-update' && message.task !== undefined) {
            if (!firstSnapshot) onTaskUpdate(message.task)
            setTasks((current) => uniqueTaskList([message.task as TaskSnapshot, ...current.filter((item) => item.id !== message.task?.id)]))
          } else if (message.type === 'task-removed' && message.id !== undefined) {
            setTasks((current) => current.filter((item) => item.id !== message.id))
            setSelectedTaskId((current) => current === message.id ? null : current)
          }
        } catch {
          // Ignore malformed event payloads; the polling fallback will reconcile state.
        }
      }
      socket.onerror = startPolling
      socket.onclose = () => { if (active) startPolling() }
    }).catch(startPolling)
    return () => {
      active = false
      if (timer !== undefined) window.clearInterval(timer)
      socket?.close()
    }
  }, [])

  const detectedPlatform = useMemo(() => (input.trim() === '' ? null : detectPlatform(input)), [input])
  const parsed = preview && 'bvid' in preview.result ? preview.result : null
  const genericParsed = preview && 'streams' in preview.result ? preview.result : null
  const selectedGenericStream = genericParsed?.streams.find((stream) => stream.id === selectedStreamId)
  const selection = { input, preview, quality: selectedQuality, streamId: selectedStreamId, mode, audioContainer, ffmpeg: ffmpeg?.available ?? null, extractor: extractor?.available ?? null }
  const decision = prepareDownload(selection)
  const canEnqueue = coreConnection === 'ready' && !isParsing && !isEnqueuing && !!decision.request
  const outputHint = !preview ? '' : coreConnection !== 'ready' ? '正在等待下载服务连接。' : decision.reason
  const listPlatformTasks = historyPlatform === 'all' ? tasks : tasks.filter((task) => task.platform === historyPlatform)
  const historyTasks = listPlatformTasks.filter(isTerminalTask)
  const queueTasks = listPlatformTasks.filter((task) => !isTerminalTask(task))
  const recentTasks = tasks.slice(0, 3)

  useEffect(() => () => parseController.current?.abort(), [])

  function resetPreview() {
    parseController.current?.abort()
    parseController.current = null
    setIsParsing(false)
    setPreview(null)
    setSelectedStreamId(null)
    setSelectedQuality(null)
  }

  function changeInput(value: string) {
    resetPreview()
    setNotice(null)
    setInput(value)
  }

  function selectStream(result: PublicMediaParseResult, id: string | null) {
    const stream = result.streams.find(item => item.id === id)
    setSelectedStreamId(id)
    if (stream?.kind === 'audio') setMode('audio')
    if (stream?.kind === 'video' && !stream.combined && result.platform !== 'xiaohongshu' &&
        !result.streams.some(item => item.kind === 'audio' && item.available)) setMode('video')
  }

  async function handleParse(page?: number) {
    if (isParsing || isEnqueuing || (page !== undefined && (!parsed || page === parsed.page))) return
    const source = input.trim()
    resetPreview()
    if (!source || detectedPlatform === 'unknown' || detectedPlatform === null) {
      setNotice({ kind: 'error', text: source ? '无法识别这个媒体链接，请检查链接是否完整。' : '先粘贴一个视频链接或平台短链。' })
      return
    }
    const controller = new AbortController()
    parseController.current = controller
    setIsParsing(true)
    setNotice(null)
    try {
      const result = detectedPlatform === 'bilibili'
        ? await parseMedia(page === undefined ? source : parsed?.input ?? source, page, controller.signal)
        : await parseUniversalMedia(source, controller.signal)
      // A late resolution or rejection must not touch the next link, even A → B → A.
      if (controller.signal.aborted) return
      if ('bvid' in result) {
        if (page !== undefined && (result.page !== page || result.bvid !== parsed?.bvid)) {
          throw new Error('返回的分段与选择不符，请重新解析。')
        }
        setSelectedQuality(result.qualities.find(item => item.available)?.qn ?? null)
      } else {
        const available = result.streams.filter(item => item.available)
        const stream = available.find(item => item.kind === 'video' && (item.combined || mode === 'video'))
          ?? available.find(item => item.kind === 'video') ?? available[0]
        selectStream(result, stream?.id ?? null)
      }
      setPreview({ source, result })
    } catch (error) {
      if (!controller.signal.aborted) setNotice({ kind: 'error', text: error instanceof Error ? error.message : '解析失败，请检查链接或稍后重试。' })
    } finally {
      if (parseController.current === controller) {
        parseController.current = null
        setIsParsing(false)
      }
    }
  }

  async function enqueue() {
    if (!canEnqueue || !decision.request || parseController.current) return
    setIsEnqueuing(true)
    try {
      const result = await createTask(decision.request)
      const task = result.task
      setTasks((current) => uniqueTaskList([task, ...current.filter((item) => item.id !== task.id)]))
      setSelectedTaskId(task.id)
      changeInput('')
      modeTouchedRef.current = false
      setMode(configRef.current?.defaultDownloadMode ?? mode)
      setActiveView(isTerminalTask(task) ? 'history' : 'queue')
      setNotice(historyPlatform !== 'all' && historyPlatform !== task.platform
        ? { kind: 'info', text: '当前来源筛选未显示此任务，选择「全部来源」查看。' }
        : result.deduplicated
        ? { kind: 'info', text: '相同下载配置已存在，未重复创建任务。' }
        : { kind: 'success', text: '任务已加入队列，点击「开始」下载。' })
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : '任务创建失败。' })
    } finally {
      setIsEnqueuing(false)
    }
  }

  function saveSettingField(field: AutoSaveField, value: string) {
    const label = { savePath: '下载目录', ytDlpPath: 'yt-dlp 路径', defaultDownloadMode: '默认输出' }[field]
    settingsSaveTailRef.current = settingsSaveTailRef.current.then(async () => {
      if (configRef.current?.[field] === value) return
      try {
        const next = await patchConfig({ [field]: value })
        configRef.current = next
        setConfig(next)
        if (field === 'ytDlpPath') recheckTools()
        setDraft((current) => current[field] === value ? { ...current, [field]: next[field] } : current)
        if (field === 'defaultDownloadMode' && !modeTouchedRef.current && parsed === null && genericParsed === null) setMode(next.defaultDownloadMode)
        const errors = { ...settingsErrorsRef.current }
        delete errors[field]
        settingsErrorsRef.current = errors
        setSettingsErrors(errors)
        const remainingErrors = Object.values(errors)
        setNotice(remainingErrors.length > 0
          ? { kind: 'error', text: remainingErrors.join('；') }
          : { kind: 'success', text: `${label}已保存。` })
      } catch (error) {
        const errors = { ...settingsErrorsRef.current, [field]: `${label}保存失败：${error instanceof Error ? error.message : '请稍后重试。'}` }
        settingsErrorsRef.current = errors
        setSettingsErrors(errors)
        setNotice({ kind: 'error', text: Object.values(errors).join('；') })
      }
    })
  }

  function closeSettings() {
    const focused = document.activeElement
    if (focused instanceof HTMLElement && focused.closest('.settings-modal')) focused.blur()
    setShowSettings(false)
  }

  async function stopTask(id: string) {
    try {
      const next = await cancelTask(id)
      setTasks((current) => current.map((item) => item.id === next.id ? next : item))
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : '取消任务失败。' })
    }
  }

  function showTask(task: TaskSnapshot) {
    setSelectedTaskId(task.id)
    setHistoryPlatform(task.platform === 'unknown' ? 'all' : task.platform)
    setActiveView(isTerminalTask(task) ? 'history' : 'queue')
    setShowTaskSearch(false)
  }

  async function beginDownload(id: string) {
    try {
      const next = await startTask(id)
      setTasks((current) => {
        const existing = current.find((item) => item.id === id)
        const latest = existing && existing.updatedAt >= next.updatedAt && existing.status !== 'queued' ? existing : next
        return uniqueTaskList([latest, ...current.filter((item) => item.id !== id)])
      })
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : '启动下载失败。' })
    }
  }

  async function retryDownload(id: string) {
    try {
      const next = await retryTask(id)
      setDownloadResults((current) => { const updated = { ...current }; delete updated[id]; return updated })
      setTasks((current) => uniqueTaskList([next, ...current.filter((item) => item.id !== next.id)]))
      setSelectedTaskId(id)
      setActiveView('queue')
      setNotice({ kind: 'success', text: '任务正在重新下载。' })
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : '任务重试失败。' })
    }
  }

  async function removeListedTask(id: string) {
    const fromQueue = tasks.some((task) => task.id === id && !isTerminalTask(task))
    try {
      await removeTask(id)
      setDownloadResults((current) => { const updated = { ...current }; delete updated[id]; return updated })
      setTasks((current) => current.filter((item) => item.id !== id))
      setSelectedTaskId((current) => current === id ? null : current)
      setNotice({ kind: 'success', text: fromQueue ? '队列任务已删除。' : '历史任务已删除。' })
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : '删除任务失败。' })
    }
  }

  function markTaskDownloaded(id: string, result: DownloadResult) {
    setSelectedTaskId(id)
    setDownloadResults((current) => ({ ...current, [id]: result }))
    setNotice(result.status === 'success'
      ? { kind: 'success', text: isTauriDesktop() ? '已打开已保存文件。' : '文件下载已开始。' }
      : { kind: 'error', text: `${isTauriDesktop() ? '打开文件' : '下载文件'}失败：${result.error ?? '请稍后重试。'}` })
  }

  async function saveBiliAccount() {
    if (isSavingAccount || accountCookie.trim() === '') return
    accountRevisionRef.current++
    setIsSavingAccount(true)
    try {
      const account = await importBiliAccount(accountCookie)
      setBiliAuthFailed(false)
      setAccountCookie('')
      setAccounts((current) => [account, ...current.filter((item) => item.id !== account.id).map((item) => ({ ...item, active: false }))])
      setNotice({ kind: 'success', text: `B站账号「${account.displayName || account.label}」已验证并启用。` })
    } catch (error) {
      setBiliAuthFailed(true)
      if (isAccountAuthenticationError(error)) setAccountCookie('')
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'B站账号导入失败。' })
    } finally {
      accountRevisionRef.current++
      setIsSavingAccount(false)
    }
  }

  async function saveCookieAccount(platform: CookieAccountPlatform) {
    accountRevisionRef.current++
    setCookieAccounts((current) => ({ ...current, [platform]: { ...current[platform], saving: true } }))
    try {
      const result = await saveCookie(platform, cookieAccounts[platform].cookie)
      setCookieAccounts((current) => ({ ...current, [platform]: { ...current[platform], cookie: '', configured: result.configured, credentialPreview: result.credentialPreview, saving: false, authFailed: false } }))
      setNotice({ kind: 'success', text: `${platformLabel[platform]} Cookie 已加密保存。` })
    } catch (error) {
      setCookieAccounts((current) => ({ ...current, [platform]: { ...current[platform], cookie: error instanceof RequestError && error.code === 'COOKIE_EXPIRED' ? '' : current[platform].cookie, saving: false, authFailed: true } }))
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : `${platformLabel[platform]} Cookie 保存失败。` })
    } finally {
      accountRevisionRef.current++
    }
  }

  async function clearCookieAccount(platform: CookieAccountPlatform) {
    accountRevisionRef.current++
    if (!cookieAccounts[platform].configured) {
      setCookieAccounts((current) => ({ ...current, [platform]: { ...current[platform], cookie: '', authFailed: false } }))
      return
    }
    const actionId = `cookie:${platform}`
    if (accountAction !== null) return
    setAccountAction({ id: actionId, action: 'clear-cookie' })
    try {
      const result = await clearCookie(platform)
      setCookieAccounts((current) => ({ ...current, [platform]: { ...current[platform], cookie: '', configured: result.configured, credentialPreview: null, authFailed: false } }))
      setNotice({ kind: 'success', text: `${platformLabel[platform]} Cookie 已清除。` })
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : `${platformLabel[platform]} Cookie 清除失败。` })
    } finally {
      accountRevisionRef.current++
      setAccountAction(null)
    }
  }

  async function verifyBiliAccount(id: string) {
    if (accountAction !== null) return
    accountRevisionRef.current++
    setAccountAction({ id, action: 'verify' })
    try {
      const account = await verifyAccount(id)
      setAccounts((current) => current.map((item) => item.id === id ? account : item))
      setNotice({ kind: 'success', text: `「${account.displayName || account.label}」登录状态有效。` })
    } catch (error) {
      if (isAccountAuthenticationError(error)) {
        setBiliAuthFailed(true)
        setAccountCookie('')
        setAccounts((current) => current.map((item) => item.id === id ? invalidateAccount(item) : item))
      }
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : '账号验证失败。' })
    } finally {
      accountRevisionRef.current++
      setAccountAction(null)
    }
  }

  async function deleteBiliAccount(id: string) {
    if (accountAction !== null) return
    accountRevisionRef.current++
    setAccountAction({ id, action: 'delete' })
    try {
      await removeAccount(id)
      setBiliAuthFailed(false)
      setAccounts((current) => current.filter((item) => item.id !== id))
      if (accounts.some((account) => account.id === id && account.active)) {
        setAccountCookie('')
      }
      setNotice({ kind: 'success', text: '账号及其本地凭据已删除。' })
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : '删除账号失败。' })
    } finally {
      accountRevisionRef.current++
      setAccountAction(null)
    }
  }

  function clearBiliCookie() {
    const active = accounts.find((account) => account.platform === 'bilibili' && account.active)
    if (active) void deleteBiliAccount(active.id)
    else {
      setAccountCookie('')
      setBiliAuthFailed(false)
    }
  }

  return (
    <UpscaleEngineProvider connection={coreConnection}><div className={`app-shell ${isSidebarCollapsed ? 'sidebar-collapsed' : ''}`}>
      <aside className="sidebar">
        <div className="sidebar-window-drag-region" data-tauri-drag-region onPointerDown={handleWindowDragPointerDown} aria-hidden="true" />
        <div className="brand-lockup">
          <div className="brand-mark"><img src={logoUrl} width={35} height={35} alt="" aria-hidden="true" /></div>
          <div className="brand-name"><strong>MediaGrab</strong><span>让内容回到本地</span></div>
          <button
            className="sidebar-toggle tooltip-target"
            type="button"
            aria-label={isSidebarCollapsed ? '展开侧栏' : '收起侧栏'}
            data-tooltip={isSidebarCollapsed ? '展开侧栏' : '收起侧栏'}
            onClick={() => setIsSidebarCollapsed((collapsed) => !collapsed)}
          >
            {isSidebarCollapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
          </button>
        </div>

        <div className="sidebar-label">工作区</div>
        <nav className="side-nav" aria-label="主导航">
          <button className={`nav-item tooltip-target ${activeView === 'new' ? 'active' : ''}`} type="button" data-tooltip="新建任务" onClick={() => setActiveView('new')}><Plus /><span>新建任务</span></button>
          <button className={`nav-item tooltip-target ${activeView === 'queue' ? 'active' : ''}`} type="button" data-tooltip="下载队列" onClick={() => setActiveView('queue')}><ListChecks /><span>下载队列</span></button>
          <button className={`nav-item tooltip-target ${activeView === 'history' ? 'active' : ''}`} type="button" data-tooltip="历史记录" onClick={() => setActiveView('history')}><Clock3 /><span>历史记录</span></button>
        </nav>

        <div className="sidebar-label sources-label">媒体工具</div>
        <nav className="side-nav" aria-label="媒体工具">
          <button className={`nav-item tooltip-target ${activeView === 'upscale' ? 'active' : ''}`} type="button" data-tooltip="媒体超分" onClick={() => setActiveView('upscale')}><WandSparkles /><span>媒体超分</span></button>
        </nav>

        <div className="sidebar-label sources-label">平台来源</div>
        <nav className="source-nav" aria-label="平台筛选">
          {sourcePlatforms.map((platform) => (
            <button key={platform.platform} type="button" data-tooltip={`筛选${platform.label}任务`} aria-pressed={historyPlatform === platform.platform} className={`source-item tooltip-target ${platform.platform} ${historyPlatform === platform.platform ? 'selected' : ''}`} onClick={() => {
              setHistoryPlatform(current => current === platform.platform ? 'all' : platform.platform)
              if (activeView !== 'history') setActiveView('queue')
            }}>
              <span className="source-mark"><PlatformLogo platform={platform.platform} /></span>
              <span>{platform.label}</span>
              <span className={`source-state ${!platform.requiresExtractor || extractor?.available ? 'ready' : ''}`} />
            </button>
          ))}
          <div className="source-note">更多来源持续接入</div>
        </nav>

        <div className="sidebar-bottom">
          <button className="settings-link tooltip-target" type="button" data-tooltip="设置" onClick={() => setShowSettings(true)}><Settings2 /><span>设置</span></button>
        </div>
      </aside>

      <main className={`main-content ${activeView !== 'new' ? 'list-view' : ''}`}>
        <header className="topbar" data-tauri-drag-region onPointerDown={handleWindowDragPointerDown}>
          <div className="topbar-actions">
            <button className="icon-button" type="button" data-tooltip="搜索任务" aria-label="搜索任务" onClick={() => setShowTaskSearch(true)}><Search /></button>
            <button
              className="icon-button theme-toggle"
              type="button"
              data-tooltip={themeTooltip}
              aria-label={themeTooltip}
              onClick={() => setThemeMode(nextThemeMode)}
            >
              {themeIcon}
            </button>
            <DownloadServiceStatus connection={coreConnection} extractor={extractor} ffmpeg={ffmpeg} retryCount={coreRetryCount} onRecheck={recheckTools} />
            <GlobalUpscaleEngineStatus />
          </div>
        </header>

        {activeView === 'upscale' && <UpscalePage />}

        {activeView === 'new' && <section className="hero-panel">
          <div className="hero-heading">
            <div className="hero-copy">
              <h1 aria-label={heroTitle}><span className="hero-title-primary">{heroTitle.slice(0, Math.min(heroTitleLength, heroTitlePrimary.length))}</span><span className="hero-title-accent">{heroTitle.slice(heroTitlePrimary.length, heroTitleLength)}</span><span className="hero-caret" aria-hidden="true">|</span></h1>
              <p className="hero-subtitle">多平台媒体资源整理</p>
            </div>
            <div className="hero-platforms" aria-label="支持的平台">
              {sourcePlatforms.map((platform) => (
                <span className={`hero-platform ${platform.platform}`} key={platform.platform}><PlatformLogo platform={platform.platform} /><span>{platform.label}</span></span>
              ))}
            </div>
          </div>
          <div className="input-row">
            <div className="url-input-wrap">
              <span className="url-input-leading" aria-hidden="true"><Link2 className="input-link-icon" /></span>
              <div className={`url-input-field ${input.trim() !== '' ? 'has-value' : ''}`}>
                <input
                  ref={inputElementRef}
                  value={input}
                  disabled={isEnqueuing}
                  onChange={(event) => changeInput(event.target.value)}
                  onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) void handleParse() }}
                  placeholder="粘贴媒体链接或分享链接"
                  aria-label="媒体链接"
                />
              </div>
              {detectedPlatform !== null && detectedPlatform !== 'unknown' && <span className={`detected-badge ${detectedPlatform}`} data-tooltip={platformLabel[detectedPlatform]} aria-label={platformLabel[detectedPlatform]}><PlatformLogo platform={detectedPlatform} /></span>}
            </div>
            <button className="primary-button" type="button" onClick={() => void handleParse()} disabled={isParsing || isEnqueuing} aria-busy={isParsing}>
              {isParsing ? <LoaderCircle className="spin" /> : <Plus />}
              <span>{isParsing ? '正在解析' : '解析链接'}</span>
              {!isParsing && <ArrowRight className="button-trailing" />}
            </button>
          </div>
        </section>}

        {activeView === 'new' && <div className="workspace-grid">
          <MediaPreview parsed={parsed} genericParsed={genericParsed} selectedQuality={selectedQuality} selectedStreamId={selectedStreamId} isParsing={isParsing || isEnqueuing} onSelectQuality={setSelectedQuality} onSelectStream={(id) => { if (genericParsed) selectStream(genericParsed, id) }} onSelectPage={(page) => void handleParse(page)} />

          <div className="right-stack">
            <section className="panel output-panel">
              <div className="panel-heading compact-heading">
                <div className="heading-title"><div><h2>保存设置</h2></div></div>
              </div>
              <div className="mode-list">
                {selectedGenericStream?.kind === 'image' ? <div className="mode-option selected"><span className="mode-choice"><span className="mode-radio" /><span className="mode-copy"><strong>保存图片</strong><small>保留原始图片格式；每次选择一张</small></span></span><span className="mode-check"><Check /></span></div> : modeOptions.map((option) => {
                  const reason = preview ? prepareDownload({ ...selection, mode: option.value }).reason : undefined
                  return <div key={option.value} className={`mode-option ${mode === option.value ? 'selected' : ''} ${reason ? 'unavailable' : ''}`}>
                    <button className="mode-choice" type="button" aria-pressed={mode === option.value} disabled={!!reason || isEnqueuing} data-tooltip={reason} onClick={() => { modeTouchedRef.current = true; setMode(option.value) }}>
                      <span className="mode-radio" />
                      <span className="mode-copy"><strong>{option.label}</strong>{option.detail !== '' && <small>{option.detail}</small>}</span>
                    </button>
                    {option.value === 'audio' && mode === 'audio' && <span className="segmented" role="group" aria-label="音频格式">
                      {(['m4a', 'mp3'] as AudioContainer[]).map((container) => <button key={container} type="button" aria-pressed={audioContainer === container} className={audioContainer === container ? 'selected' : ''} onClick={() => { modeTouchedRef.current = true; setMode('audio'); setAudioContainer(container) }}>{container.toUpperCase()}</button>)}
                    </span>}
                    <span className="mode-check">{mode === option.value && <Check />}</span>
                  </div>
                })}
              </div>
              {outputHint && <div className="output-hint" role="status">
                <span>{outputHint}</span>
                {(ffmpeg?.available === false || (genericParsed && extractor?.available === false)) && <button type="button" onClick={recheckTools}>重新检查</button>}
              </div>}
              <button className="queue-button" type="button" onClick={() => void enqueue()} disabled={!canEnqueue} aria-busy={isEnqueuing}>{isEnqueuing ? <LoaderCircle className="spin" /> : <ArrowDownToLine />}<span>{isEnqueuing ? '正在加入队列' : '加入队列，稍后启动'}</span></button>
            </section>

            <section className="panel tasks-panel">
              <div className="panel-heading compact-heading">
                <div className="heading-title"><div><h2><span className="heading-main">最近任务</span><small className="heading-count">（{recentTasks.length}项）</small></h2></div></div>
              </div>
              {recentTasks.length === 0 ? <div className="tasks-empty"><TaskIconTooltip label="暂无最近任务"><Clock3 /></TaskIconTooltip><span>新任务会显示在这里</span></div> : <div className="task-list" role="list">{recentTasks.map((task) => <TaskRow key={task.id} task={task} variant="compact" selected={selectedTaskId === task.id} onSelect={setSelectedTaskId} onStart={beginDownload} onCancel={stopTask} onRemove={removeListedTask} removeLabel={isTerminalTask(task) ? '删除历史任务' : '删除队列任务'} />)}</div>}
            </section>
          </div>
        </div>}

        {(activeView === 'queue' || activeView === 'history') && <section className="panel task-view-panel">
          <div className="panel-heading">
            <div className="heading-title"><div><h2><span className="heading-main">{activeView === 'history' ? '历史记录' : '下载队列'}</span><small className="heading-count">（{activeView === 'history' ? historyTasks.length : queueTasks.length}项）</small></h2></div></div>
            <div ref={historyFilterRef} className="platform-filter" data-open={historyFilterOpen ? 'true' : 'false'}>
              <button className="platform-filter-trigger" type="button" aria-haspopup="listbox" aria-expanded={historyFilterOpen} onClick={() => setHistoryFilterOpen((open) => !open)}>
                <span className={`platform-filter-icon ${historyPlatform === 'all' || historyPlatform === 'unknown' ? 'douyin' : historyPlatform}`} aria-hidden="true">{historyPlatform === 'all' || historyPlatform === 'unknown' ? <Globe2 className="platform-filter-globe" /> : <PlatformLogo platform={historyPlatform} />}</span>
                <span>{historyPlatform === 'all' || historyPlatform === 'unknown' ? '全部来源' : platformLabel[historyPlatform]}</span>
                <ChevronDown className="platform-filter-chevron" />
              </button>
              {historyFilterOpen && <div className="platform-filter-menu" role="listbox" aria-label="任务平台筛选">
                <button className={historyPlatform === 'all' ? 'selected' : ''} type="button" role="option" aria-selected={historyPlatform === 'all'} onClick={() => { setHistoryPlatform('all'); setHistoryFilterOpen(false) }}><span className="platform-filter-icon douyin" aria-hidden="true"><Globe2 className="platform-filter-globe" /></span><span>全部来源</span>{historyPlatform === 'all' && <Check />}</button>
                {sourcePlatforms.map((platform) => <button className={historyPlatform === platform.platform ? 'selected' : ''} type="button" role="option" aria-selected={historyPlatform === platform.platform} key={platform.platform} onClick={() => { setHistoryPlatform(platform.platform); setHistoryFilterOpen(false) }}><span className={`platform-filter-icon ${platform.platform}`} aria-hidden="true"><PlatformLogo platform={platform.platform} /></span><span>{platform.label}</span>{historyPlatform === platform.platform && <Check />}</button>)}
              </div>}
            </div>
          </div>
          {(activeView === 'queue' ? queueTasks : historyTasks).length === 0 ? <div className="task-view-empty"><TaskIconTooltip label={activeView === 'queue' ? '当前没有下载任务' : '还没有历史任务'}><Clock3 /></TaskIconTooltip><strong>{activeView === 'queue' ? '当前没有下载任务' : '还没有历史任务'}</strong><span>{activeView === 'queue' ? '从新建任务解析内容后加入下载队列。' : '下载过的任务会显示在这里，可查看结果或重新下载。'}</span></div> : <div className="task-view-list" role="list">{(activeView === 'queue' ? queueTasks : historyTasks).map((task) => <TaskRow key={task.id} task={task} selected={selectedTaskId === task.id} onSelect={setSelectedTaskId} isHistory={activeView === 'history'} downloadDirectory={health?.config.resolvedSavePath} downloadResult={downloadResults[task.id]} onStart={beginDownload} onCancel={stopTask} onRetry={retryDownload} onRemove={removeListedTask} removeLabel={activeView === 'queue' ? '删除队列任务' : '删除历史任务'} onDownloadResult={markTaskDownloaded} />)}</div>}
        </section>}
      </main>

      <GlobalTooltip />

      {visibleNotice !== null && createPortal(
        <div key={`${visibleNotice.kind}:${visibleNotice.text}`} className={`notice global-notice ${visibleNotice.kind}`} role="status">
          <span>{visibleNotice.kind === 'error' ? <X /> : visibleNotice.kind === 'success' ? <Check /> : coreConnection !== 'ready' ? <LoaderCircle className="spin" /> : <Activity />}</span>
          <span className="notice-message">{visibleNotice.text}</span>
        </div>, document.body,
      )}

      <TaskSearchDialog
        open={showTaskSearch}
        tasks={tasks}
        onClose={() => setShowTaskSearch(false)}
        onSelect={showTask}
      />

      <SettingsModal
        open={showSettings}
        draft={draft}
        settingErrors={settingsErrors}
        onDraftChange={(patch) => setDraft((current) => ({ ...current, ...patch }))}
        onSaveSetting={saveSettingField}
        onPickDownloadDirectory={isTauriDesktop() ? () => {
          void chooseDownloadDirectory().then((directory) => {
            if (directory !== null) {
              setDraft((current) => ({ ...current, savePath: directory }))
              saveSettingField('savePath', directory)
            }
          }).catch((error) => setNotice({ kind: 'error', text: error instanceof Error ? error.message : '选择目录失败。' }))
        } : undefined}
        accounts={accounts}
        accountAction={accountAction}
        activeAccountPlatform={activeAccountPlatform}
        onAccountPlatformChange={setActiveAccountPlatform}
        accountCookie={accountCookie}
        biliAuthFailed={biliAuthFailed}
        isSavingAccount={isSavingAccount}
        onAccountCookieChange={(value) => { accountRevisionRef.current++; setAccountCookie(value); setBiliAuthFailed(false) }}
        onClose={closeSettings}
        onSaveAccount={() => void saveBiliAccount()}
        onClearBiliCookie={clearBiliCookie}
        onVerifyAccount={(id) => void verifyBiliAccount(id)}
        cookieAccounts={cookieAccounts}
        onCookieChange={(platform, value) => { accountRevisionRef.current++; setCookieAccounts((current) => ({ ...current, [platform]: { ...current[platform], cookie: value, authFailed: false } })) }}
        onSaveCookie={(platform) => void saveCookieAccount(platform)}
        onClearCookie={(platform) => void clearCookieAccount(platform)}
      />
    </div></UpscaleEngineProvider>
  )
}

export default App
