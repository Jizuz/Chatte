import { useCallback, useEffect, useState } from 'react'
import { app } from '../config'
import type { User } from '../types'
import { login as apiLogin, logout as apiLogout, registerAuthFailureHandler } from '../api/auth'
import { loadRefreshToken, clearTokens } from '../api/tokenStore'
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

function isValidMobile(mobile: string) {
  return app.mobileRegex.test(mobile.trim())
}

function toUser(authUser: { uid: string | number; name: string; mobile: string }): User {
  const name = authUser.name || `用户${authUser.mobile.slice(-4)}`
  return {
    id: String(authUser.uid),
    name,
    mobile: authUser.mobile,
    avatar: name.slice(0, 1),
    status: 'online',
  }
}

function loadCachedUser(): User | null {
  try {
    const raw = localStorage.getItem(USER_CACHE_KEY)
    if (!raw) return null
    return JSON.parse(raw) as User
  } catch {
    return null
  }
}

export function useAuth() {
  const [user, setUser] = useState<User | null>(() => loadCachedUser())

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

  const login = useCallback(async (mobile: string, password: string): Promise<LoginResult> => {
    const trimmed = mobile.trim()
    if (!isValidMobile(trimmed)) {
      return { ok: false, error: '请输入 11 位手机号' }
    }
    if (password.length < app.minPasswordLength) {
      return { ok: false, error: `密码至少 ${app.minPasswordLength} 位` }
    }

    try {
      const pair = await apiLogin(trimmed, password)
      const next = toUser(pair.user)
      localStorage.setItem(USER_CACHE_KEY, JSON.stringify(next))
      setUser(next)
      markSessionReady(true)
      return { ok: true }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : '登录失败，请稍后重试'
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

