/**
 * 鉴权接口层（spec: sso-client-login）。
 *
 * 登录链路已协议化（授权码 + PKCE）：
 *
 * - **登录**：前端**不收集密码**——生成 code_verifier / code_challenge(S256) / state
 *   后跳转 `/oauth/authorize`，凭据由用户中心的登录门户提交；
 * - **续期**：`POST /oauth/token`（`grant_type=refresh_token`）——响应按 RFC 6749
 *   **标准格式**解析（不是业务包装）；
 * - **登出**：`POST /oauth/revoke` 吊销令牌（+ 可选 `/oauth/logout` 结束 AS 会话）。
 *
 * 错误分流：**令牌端点类**请求按标准协议错误结构（`{error, error_description}`）解析，
 * **业务接口类**请求按统一业务码（`{code, msg}`）解析——按 URL 前缀判定。
 */

import { api, app, oidc } from '../config'
import type { User } from '../types'
import { authFetch, httpDeps } from './http'
import {
  clearTokens,
  getAccessToken,
  loadRefreshToken,
  saveRefreshToken,
  setAccessToken,
} from './tokenStore'
import {
  buildAuthorizeUrl,
  generatePkce,
  randomState,
  type PendingLogin,
  type TokenResponse,
} from './oidc'

export interface AuthUser extends Pick<User, 'name' | 'mobile'> {
  uid: string | number
  role?: string
}

/** 业务接口的统一响应包装。 */
interface ApiEnvelope<T> {
  code: number
  msg: string
  data: T
  trace_id?: string
}

/** 协议端点（标准格式）与业务端点（业务包装）的错误分流键。 */
const PROTOCOL_PATH_MARK = '/oauth/'

/** 发起登录时暂存参数的会话存储键。 */
const PENDING_KEY = 'chatte-oidc-pending'

/** 是否协议端点类请求（按 URL 前缀判定）。 */
export function isProtocolEndpoint(url: string): boolean {
  return url.includes(PROTOCOL_PATH_MARK)
}

/** 协议错误（标准结构）→ 提示文案。 */
export function parseProtocolError(payload: unknown): string {
  const p = (payload ?? {}) as { error?: string; error_description?: string }
  if (p.error_description) return p.error_description
  if (p.error) return `授权失败（${p.error}）`
  return '授权失败'
}

/** 业务错误（业务码）→ 提示文案。 */
export function parseBusinessError(payload: unknown): string {
  const p = (payload ?? {}) as { code?: number; msg?: string }
  if (p.code !== undefined && p.code !== 0) return p.msg || `请求失败（${p.code}）`
  return '请求失败'
}

/** 按 URL 前缀分流解析错误。 */
export function parseErrorByUrl(url: string, payload: unknown): string {
  return isProtocolEndpoint(url)
    ? parseProtocolError(payload)
    : parseBusinessError(payload)
}

/** 随机字节源（浏览器 crypto；测试可注入）。 */
function randomBytes(length: number): Uint8Array {
  const buffer = new Uint8Array(length)
  const cryptoObj = (globalThis as { crypto?: Crypto }).crypto
  if (cryptoObj?.getRandomValues) {
    cryptoObj.getRandomValues(buffer)
    return buffer
  }
  for (let i = 0; i < length; i += 1) {
    buffer[i] = Math.floor(Math.random() * 256)
  }
  return buffer
}

/** 暂存发起登录的参数（PKCE + state）。 */
function savePending(pending: PendingLogin): void {
  const store = (globalThis as { sessionStorage?: Storage }).sessionStorage
  store?.setItem(PENDING_KEY, JSON.stringify(pending))
}

/** 取暂存的登录参数。 */
export function loadPending(): PendingLogin | null {
  try {
    const store = (globalThis as { sessionStorage?: Storage }).sessionStorage
    const raw = store?.getItem(PENDING_KEY)
    if (!raw) return null
    return JSON.parse(raw) as PendingLogin
  } catch {
    return null
  }
}

/** 清除暂存的登录参数。 */
export function clearPending(): void {
  try {
    const store = (globalThis as { sessionStorage?: Storage }).sessionStorage
    store?.removeItem(PENDING_KEY)
  } catch {
    /* 忽略：无会话存储环境 */
  }
}

/** 导航（注入以便测试）。 */
export interface AuthDeps {
  navigate: (url: string) => void
  randomBytes: (length: number) => Uint8Array
}

export const authDeps: AuthDeps = {
  navigate: (url) => {
    if (typeof window !== 'undefined') window.location.assign(url)
  },
  randomBytes,
}

/**
 * 发起登录：生成授权参数并跳转授权端点。
 *
 * **密码不经业务服务提交**——凭据由用户中心登录门户收集。
 */
export async function startLogin(): Promise<string> {
  const { codeVerifier, codeChallenge } = await generatePkce(authDeps.randomBytes)
  const state = randomState(authDeps.randomBytes)
  const redirectUri = oidc.redirectUri
  savePending({ state, codeVerifier, redirectUri })

  const url = buildAuthorizeUrl(api.oidc.authorize, {
    clientId: oidc.clientId,
    redirectUri,
    scope: oidc.scope,
    state,
    codeChallenge,
    codeChallengeMethod: 'S256',
  })
  authDeps.navigate(url)
  return url
}

/** 表单提交（协议端点：application/x-www-form-urlencoded）。 */
async function postForm<T>(
  url: string,
  body: Record<string, string>,
): Promise<{ ok: boolean; payload: T }> {
  const response = await httpDeps.fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
  })
  let payload: unknown = null
  try {
    payload = await response.json()
  } catch {
    payload = null
  }
  return { ok: response.ok, payload: payload as T }
}

/** 用授权码兑换令牌（标准格式响应）。 */
export async function exchangeCode(input: {
  code: string
  codeVerifier: string
  redirectUri: string
}): Promise<TokenResponse> {
  const { ok, payload } = await postForm<TokenResponse>(api.oidc.token, {
    grant_type: 'authorization_code',
    code: input.code,
    code_verifier: input.codeVerifier,
    redirect_uri: input.redirectUri,
    client_id: oidc.clientId,
  })
  if (!ok || payload?.error || !payload?.access_token) {
    throw new Error(parseProtocolError(payload))
  }
  return payload
}

/** 落地令牌（access 驻内存 / refresh 持久化）。 */
function applyTokens(tokens: TokenResponse): void {
  setAccessToken(tokens.access_token)
  if (tokens.refresh_token) saveRefreshToken(tokens.refresh_token)
}

/**
 * 续期：`POST /oauth/token`（`grant_type=refresh_token`）。
 *
 * 响应按 RFC 6749 标准格式解析；失败即清本地态（续期失败 → 引导重新登录）。
 */
export async function refreshTokens(): Promise<boolean> {
  const refreshToken = loadRefreshToken()
  if (!refreshToken) return false
  try {
    const { ok, payload } = await postForm<TokenResponse>(api.oidc.token, {
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: oidc.clientId,
    })
    if (!ok || payload?.error || !payload?.access_token) {
      clearTokens()
      return false
    }
    applyTokens(payload)
    return true
  } catch {
    clearTokens()
    return false
  }
}

/**
 * 登出：吊销令牌 + 清理本地态。
 *
 * - `POST /oauth/revoke`（RFC 7009）——吊销 access / refresh；
 * - 可选 `GET /oauth/logout`——结束 AS 会话（全局登出）。
 */
export async function logout(): Promise<void> {
  const accessToken = getAccessToken()
  const refreshToken = loadRefreshToken()
  try {
    if (accessToken) {
      await postForm(api.oidc.revoke, {
        token: accessToken,
        token_type_hint: 'access_token',
        client_id: oidc.clientId,
      })
    }
    if (refreshToken) {
      await postForm(api.oidc.revoke, {
        token: refreshToken,
        token_type_hint: 'refresh_token',
        client_id: oidc.clientId,
      })
    }
  } finally {
    clearTokens()
  }
}

/** GET /user/quota：当日用量查询（业务面零改动） */
export async function fetchQuota(): Promise<{
  date: string
  used: number
  quota: number
  remaining: number
}> {
  const response = await authFetch(api.user.quota, { method: 'GET' })
  if (!response.ok) throw new Error(`配额查询失败（${response.status}）`)
  const payload = (await response.json()) as ApiEnvelope<{
    date: string
    used: number
    quota: number
    remaining: number
  }>
  if (payload.code !== 0) throw new Error(payload.msg || '配额查询失败')
  return payload.data
}

// 生产装配：请求层的续期与失败回调指向本模块实现
httpDeps.refreshTokenFn = refreshTokens

/** 供组件在挂载时注册"鉴权失败 → 登出"回调 */
export function registerAuthFailureHandler(handler: () => void): void {
  httpDeps.onAuthFailure = handler
}

export { getAccessToken, app }
