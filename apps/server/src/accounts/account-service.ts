import { randomUUID } from 'node:crypto'
import { navSchema, type AccountSession, type AccountSummary, type CookieStatus, type ExtractorPlatform } from '@mediagrab/shared'
import { ApiError } from '../lib/errors.js'
import type { Logger } from '../lib/logger.js'
import { silentLogger } from '../lib/logger.js'
import type { BiliHttp } from '../bili/http.js'
import { AccountRepository, type AccountRecord } from '../store/repositories.js'
import { CredentialVault } from './credential-vault.js'
import { normalizePlatformCookie, platformCookieExpired, type CookiePlatform } from './douyin-cookie.js'

const BILI_NAV_URL = 'https://api.bilibili.com/x/web-interface/nav'
const COOKIE_NAMES = ['SESSDATA', 'bili_jct', 'DedeUserID', 'DedeUserID__ckMd5', 'sid'] as const
function cookieId(platform: CookiePlatform): string {
  return `platform:${platform}`
}

function parseBiliCookie(raw: string): string {
  const values = new Map<string, string>()
  for (const part of raw.split(';')) {
    const separator = part.indexOf('=')
    if (separator <= 0) continue
    const name = part.slice(0, separator).trim()
    const value = part.slice(separator + 1).trim()
    if (COOKIE_NAMES.includes(name as (typeof COOKIE_NAMES)[number]) && value !== '') values.set(name, value)
  }
  if (!values.has('SESSDATA')) throw new ApiError('INVALID_ACCOUNT_COOKIE', 'B站 Cookie 缺少 SESSDATA', 'invalid', 400)
  return COOKIE_NAMES.filter((name) => values.has(name)).map((name) => `${name}=${values.get(name)}`).join('; ')
}

function summary(account: AccountRecord): AccountSummary {
  return {
    id: account.id,
    platform: account.platform,
    label: account.label,
    displayName: account.displayName,
    loggedIn: account.loggedIn,
    vip: account.vip,
    status: account.status,
    active: account.active,
    lastVerifiedAt: account.lastVerifiedAt,
  }
}

export class AccountService {
  readonly #verifications = new Map<string, Promise<AccountSummary>>()
  readonly #repo: AccountRepository
  readonly #vault: CredentialVault
  readonly #http: BiliHttp
  readonly #deviceCookieProvider: () => string | undefined
  readonly #logger: Logger

  constructor(options: { repo: AccountRepository; vault?: CredentialVault | null; http: BiliHttp; deviceCookieProvider?: () => string | undefined; logger?: Logger }) {
    this.#repo = options.repo
    this.#vault = options.vault ?? new CredentialVault()
    this.#http = options.http
    this.#deviceCookieProvider = options.deviceCookieProvider ?? (() => undefined)
    this.#logger = options.logger ?? silentLogger
  }

  list(): AccountSummary[] {
    return this.#repo.list().map((account) => ({ ...summary(account), credentialPreview: account.status === 'active' ? this.#vault.preview(account.id) : null }))
  }

  activeBili(): AccountRecord | null {
    return this.#repo.list('bilibili').find((item) => item.active) ?? null
  }

  cookieHeader(): string | undefined {
    const active = this.activeBili()
    if (!active || active.status !== 'active') return undefined
    try {
      return this.#vault.get(active.id) ?? undefined
    } catch (error) {
      this.#logger.warn({ accountId: active.id, error: error instanceof Error ? error.message : String(error) }, '账号凭据读取失败')
      this.#repo.save({ ...active, status: 'invalid', loggedIn: false, vip: false, updatedAt: Date.now() })
      return undefined
    }
  }

  session(): AccountSession {
    const active = this.activeBili()
    return active && active.status === 'active'
      ? { loggedIn: active.loggedIn, vip: active.vip }
      : { loggedIn: false, vip: false }
  }

  cookieConfigured(platform: CookiePlatform): boolean {
    return this.cookie(platform) !== undefined
  }

  cookieStatus(platform: CookiePlatform): CookieStatus {
    const configured = this.cookieConfigured(platform)
    return { configured, credentialPreview: configured ? this.#vault.preview(cookieId(platform)) : null }
  }

  saveCookie(platform: CookiePlatform, rawCookie: string): void {
    const cookie = normalizePlatformCookie(platform, rawCookie)
    if (platformCookieExpired(platform, cookie)) {
      throw new ApiError('COOKIE_EXPIRED', 'Cookie 已过期，请重新登录平台并导入新的 Cookie', 'auth', 403)
    }
    this.#vault.set(cookieId(platform), cookie)
  }

  clearCookie(platform: CookiePlatform): void {
    this.#vault.delete(cookieId(platform))
  }

  cookie(platform: ExtractorPlatform): string | undefined {
    if (platform !== 'douyin' && platform !== 'xiaohongshu' && platform !== 'youtube') return undefined
    const cookie = this.#vault.get(cookieId(platform))
    if (cookie && platformCookieExpired(platform, cookie)) {
      this.clearCookie(platform)
      return undefined
    }
    return cookie ?? undefined
  }

  douyinCookieConfigured(): boolean {
    return this.cookieConfigured('douyin')
  }

  saveDouyinCookie(rawCookie: string): void {
    this.saveCookie('douyin', rawCookie)
  }

  clearDouyinCookie(): void {
    this.clearCookie('douyin')
  }

  douyinCookie(): string | undefined {
    return this.cookie('douyin')
  }

  xiaohongshuCookieConfigured(): boolean {
    return this.cookieConfigured('xiaohongshu')
  }

  saveXiaohongshuCookie(rawCookie: string): void {
    this.saveCookie('xiaohongshu', rawCookie)
  }

  clearXiaohongshuCookie(): void {
    this.clearCookie('xiaohongshu')
  }

  xiaohongshuCookie(): string | undefined {
    return this.cookie('xiaohongshu')
  }

  async importBili(label: string, rawCookie: string): Promise<AccountSummary> {
    const cookie = parseBiliCookie(rawCookie)
    const id = randomUUID()
    this.#vault.set(id, cookie)
    const now = Date.now()
    this.#repo.save({
      id, platform: 'bilibili', label, displayName: '', status: 'needs-login',
      loggedIn: false, vip: false, active: false, lastVerifiedAt: null, updatedAt: now,
    })
    try {
      const verified = await this.verify(id)
      this.#repo.setActive('bilibili', id)
      return { ...verified, active: true }
    } catch (error) {
      this.#logger.warn({ accountId: id, error: error instanceof Error ? error.message : String(error) }, 'B站账号验证失败')
      // This import created a new id. Never leave a failed, hidden replacement behind.
      this.#vault.delete(id)
      this.#repo.delete(id)
      throw error
    }
  }

  async activate(id: string): Promise<AccountSummary> {
    const account = this.#repo.get(id)
    if (!account || account.platform !== 'bilibili') throw new ApiError('ACCOUNT_NOT_FOUND', '账号不存在', 'notFound', 404)
    const verified = await this.verify(id)
    this.#repo.setActive('bilibili', id)
    return { ...verified, active: true }
  }

  verify(id: string): Promise<AccountSummary> {
    // Focus, the periodic settings refresh and a manual check can overlap.
    const pending = this.#verifications.get(id)
    if (pending) return pending
    const verification = this.#verify(id).finally(() => this.#verifications.delete(id))
    this.#verifications.set(id, verification)
    return verification
  }

  async #verify(id: string): Promise<AccountSummary> {
    const account = this.#repo.get(id)
    if (!account) throw new ApiError('ACCOUNT_NOT_FOUND', '账号不存在', 'notFound', 404)
    const cookie = this.#vault.get(id)
    if (!cookie) {
      this.#repo.save({ ...account, status: 'needs-login', loggedIn: false, vip: false, updatedAt: Date.now() })
      throw new ApiError('ACCOUNT_CREDENTIAL_MISSING', '账号凭据不存在，请重新导入', 'auth', 403)
    }
    const check = async () => {
      const response = await this.#http.json(navSchema, BILI_NAV_URL, {
        class: 'api',
        referer: 'https://www.bilibili.com/',
        acceptCodes: [0, -101],
        headers: { Cookie: [this.#deviceCookieProvider(), cookie].filter(Boolean).join('; '), 'Cache-Control': 'no-cache' },
        label: 'account:bili:verify',
      })
      const { code, data } = response.envelope
      if ((code === 0) !== data.isLogin) {
        throw new ApiError('ACCOUNT_VERIFICATION_INCONCLUSIVE', 'B站登录状态不一致，请稍后重新验证', 'network', 502)
      }
      return data
    }
    // A removal or account switch can happen while either request is in flight.
    const getCurrent = () => {
      const current = this.#repo.get(id)
      if (!current || this.#vault.get(id) !== cookie) {
        throw new ApiError('ACCOUNT_CREDENTIAL_MISSING', '账号凭据已清除，请重新导入', 'auth', 403)
      }
      return current
    }
    let data = await check()
    // Only confirm a previously verified session. Errors never count as logout.
    if (!data.isLogin && account.loggedIn) {
      getCurrent()
      data = await check()
    }
    const current = getCurrent()
    const loggedIn = data.isLogin
    const vip = loggedIn && (data.vipStatus ?? 0) > 0
    const next: AccountRecord = {
      ...current,
      displayName: data.uname ?? '',
      status: loggedIn ? 'active' : 'needs-login',
      loggedIn,
      vip,
      active: current.active,
      lastVerifiedAt: Date.now(),
      updatedAt: Date.now(),
    }
    this.#repo.save(next)
    if (!loggedIn) {
      this.#vault.delete(id)
      throw new ApiError('ACCOUNT_NOT_LOGGED_IN', 'B站 Cookie 已失效或未登录', 'auth', 403)
    }
    return { ...summary(next), credentialPreview: this.#vault.preview(id) }
  }

  remove(id: string): void {
    const account = this.#repo.get(id)
    if (!account) throw new ApiError('ACCOUNT_NOT_FOUND', '账号不存在', 'notFound', 404)
    this.#vault.delete(id)
    this.#repo.delete(id)
  }
}
