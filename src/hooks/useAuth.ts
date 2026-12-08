import { useCallback, useEffect, useState } from 'react'
import { app } from '../config'
import type { User } from '../types'
import {
  logout as apiLogout,
  registerAuthFailureHandler,
  startLogin,
  exchangeCode,
  loadPending,
  clearPending,
} from '../api/auth'
import { handleCallback } from '../api/oidc'
import { loadRefreshToken, clearTokens, setAccessToken, saveRefreshToken } from '../api/tokenStore'
import { refreshTokens } from '../api/auth'

/**
 * 会话就绪（access 已在内存中）。
 *
 * access 令牌只驻内存，页面刷新后必须先用 refresh 静默恢复；
 * 恢复完成前发起的鉴权请求必然 401，并可能引发续期风暴
 * （refresh 是一次性令牌，第二次使用即失效 → 续期失败 → 被登出）。
 * 因此需要鉴权的页面必须等就绪后再取数。
 */
let sessionReady = false
const readyListeners = new Set<(ready: boolean) => void>()

function markSessionReady(ready: boolean): void {
  sessionReady = ready
  readyListeners.forEach((listener) => listener(ready))
}

/** 订阅会话就绪状态（无副作用：不会重复触发静默恢复） */
export function useSessionReady(): boolean {
  const [ready, setReady] = useState(sessionReady)
  useEffect(() => {
    readyListeners.add(setReady)
    setReady(sessionReady)
    return () => {
      readyListeners.delete(setReady)
    }
  }, [])
  return ready
}

export type LoginResult =
  | { ok: true }
  | { ok: false; error: string }

const USER_CACHE_KEY = 'chatte-user'

/**
 * 静默恢复：全局只跑一次（refresh 是一次性令牌，第二次使用即失效）。
 *
 * React StrictMode 会双调用 effect，若用「已发起」标记直接 return，
 * 第二次挂载就拿不到结果；因此这里用**模块级 promise**复用同一次恢复，
 * 由每个挂载方各自订阅结果。
 */
let recoveryPromise: Promise<boolean> | null = null

function startSessionRecovery(): Promise<boolean> {
  if (!recoveryPromise) {
    recoveryPromise = (async () => {
      if (!loadRefreshToken()) {
        // 无 refresh 但残留旧伪登录键：清理（含明文密码残留，spec 兼容与灰度规则）
        clearTokens()
        localStorage.removeItem(USER_CACHE_KEY)
        return false
      }
      const ok = await refreshTokens()
      if (!ok) localStorage.removeItem(USER_CACHE_KEY)
      return ok
    })()
  }
  return recoveryPromise
}

/** id_token 载荷 → 前端用户模型。 */
export function toUser(payload: {
  uid?: string
  sub?: string
  name?: string
  preferred_username?: string
}): User {
  const uid = payload.uid ?? payload.sub ?? ''
  const mobile = payload.preferred_username ?? ''
  const name = payload.name || (mobile ? `用户${mobile.slice(-4)}` : '用户')
  return {
    id: String(uid),
    name,
    mobile,
    avatar: name.slice(0, 1),
    status: 'online',
  }
}

/** 读当前地址的回调参数。 */
function readCallbackParams(): Record<string, string | undefined> {
  const search = typeof window !== 'undefined' ? window.location.search : ''
  const params = new URLSearchParams(search)
  const out: Record<string, string | undefined> = {}
  params.forEach((value, key) => {
    out[key] = value
  })
  return out
}

/**
 * 完成授权回调：校验 state → 兑换令牌 → 落地登录态。
 *
 * **state 不匹配即拒绝，且不发起令牌兑换**（spec: 回调校验防伪状态）。
 */
export async function completeLogin(): Promise<LoginResult> {
  const result = await handleCallback(readCallbackParams(), {
    loadPending,
    clearPending,
    exchangeCode,
  })
  if (!result.ok) {
    return { ok: false, error: result.error }
  }
  const { tokens, payload } = result
  setAccessToken(tokens.access_token)
  if (tokens.refresh_token) saveRefreshToken(tokens.refresh_token)
  const user = toUser(payload)
  localStorage.setItem(USER_CACHE_KEY, JSON.stringify(user))
  markSessionReady(true)
  return { ok: true }
}

export function useAuth() {
  const [user, setUser] = useState<User | null>(() => {
    try {
      const raw = localStorage.getItem(USER_CACHE_KEY)
      return raw ? (JSON.parse(raw) as User) : null
    } catch {
      return null
    }
  })

  // 全局鉴权失败（续期失败）→ 清理 UI 登录态
  useEffect(() => {
    registerAuthFailureHandler(() => {
      localStorage.removeItem(USER_CACHE_KEY)
      setUser(null)
    })
  }, [])

  // 启动静默恢复：access 驻内存已丢失，凭持久化 refresh 续期恢复会话。
  useEffect(() => {
    let cancelled = false
    void startSessionRecovery().then((ok) => {
      // 就绪是全局状态：即便本次挂载已被卸载也要置位，否则页面永远停在「会话恢复中」
      markSessionReady(true)
      if (cancelled) return
      if (!ok) setUser(null)
    })
    return () => {
      cancelled = true
    }
  }, [])

  /**
   * 发起登录：跳转授权端点（**密码不经业务服务提交**）。
   */
  const login = useCallback(async (): Promise<LoginResult> => {
    try {
      await startLogin()
      // 页面即将跳走；成功与否由回调页判定
      return { ok: true }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : '登录跳转失败，请稍后重试'
      return { ok: false, error: message }
    }
  }, [])

  const logout = useCallback(() => {
    void apiLogout().finally(() => {
      localStorage.removeItem(USER_CACHE_KEY)
      setUser(null)
      markSessionReady(true)
    })
  }, [])

  return { user, isAuthenticated: Boolean(user), login, logout }
}

export { app }
