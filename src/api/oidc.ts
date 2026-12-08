/**
 * OIDC 授权码 + PKCE 客户端逻辑（spec: sso-client-login）。
 *
 * 本模块是**纯逻辑**（不依赖 React / DOM / 网络），便于单测覆盖：
 *
 * - 生成 code_verifier / code_challenge(S256) / state；
 * - 拼装授权跳转地址（跳 `/oauth/authorize`，**密码不经业务服务提交**）；
 * - 回调校验 state（不匹配即拒绝，**不发兑换请求**）；
 * - 兑换授权码并解码 id_token 取用户信息。
 *
 * 安全边界：id_token 仅用于**展示用户信息**，前端不做签名校验——
 * 真正的信任锚点是 access token 的服务端校验（网关 / 用户中心）。
 */

/** PKCE 挑战方法：只支持 S256（AS 侧强制）。 */
export const PKCE_METHOD = 'S256'

/** 授权参数（发起登录时生成，回调时校验）。 */
export interface AuthorizeParams {
  clientId: string
  redirectUri: string
  scope: string
  state: string
  codeChallenge: string
  codeChallengeMethod: typeof PKCE_METHOD
}

/** 发起登录时暂存的一次性参数。 */
export interface PendingLogin {
  state: string
  codeVerifier: string
  redirectUri: string
}

/** 令牌端点返回（RFC 6749 标准格式，**非**业务包装）。 */
export interface TokenResponse {
  access_token: string
  refresh_token?: string
  id_token?: string
  token_type?: string
  expires_in?: number
  error?: string
  error_description?: string
}

/** 解码出的 id_token 载荷（前端只读展示字段）。 */
export interface IdTokenPayload {
  sub?: string
  uid?: string
  name?: string
  preferred_username?: string
  role?: string
  [key: string]: unknown
}

/** 随机源（测试可注入固定实现）。 */
export type RandomBytes = (length: number) => Uint8Array

/** base64url 编码（无 padding）。 */
export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = ''
  bytes.forEach((b) => {
    binary += String.fromCharCode(b)
  })
  const base64 = btoa(binary)
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** base64url 解码 → UTF-8 字符串。 */
export function base64UrlDecode(value: string): string {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/')
  const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return new TextDecoder().decode(bytes)
}

/** SHA-256（WebCrypto 优先，回退 node:crypto）。 */
export async function sha256(message: string): Promise<Uint8Array> {
  const bytes = new TextEncoder().encode(message)
  const subtle = (globalThis as { crypto?: Crypto }).crypto?.subtle
  if (!subtle) {
    throw new Error('当前环境不支持 WebCrypto（SHA-256 不可用）')
  }
  const digest = await subtle.digest('SHA-256', bytes)
  return new Uint8Array(digest)
}

/** 生成 PKCE 参数对（S256）。 */
export async function generatePkce(random: RandomBytes): Promise<{
  codeVerifier: string
  codeChallenge: string
}> {
  const codeVerifier = base64UrlEncode(random(32))
  const digest = await sha256(codeVerifier)
  return { codeVerifier, codeChallenge: base64UrlEncode(digest) }
}

/** 生成防伪 state。 */
export function randomState(random: RandomBytes): string {
  return base64UrlEncode(random(16))
}

/** 拼装授权跳转地址。 */
export function buildAuthorizeUrl(
  endpoint: string,
  params: AuthorizeParams,
): string {
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    scope: params.scope,
    state: params.state,
    code_challenge: params.codeChallenge,
    code_challenge_method: params.codeChallengeMethod,
  })
  return `${endpoint}?${query.toString()}`
}

/** 解码 id_token 载荷（不校验签名——仅用于展示）。 */
export function decodeIdToken(idToken: string): IdTokenPayload {
  const parts = idToken.split('.')
  if (parts.length < 2) throw new Error('id_token 格式非法')
  return JSON.parse(base64UrlDecode(parts[1])) as IdTokenPayload
}

/** 回调参数（URL 查询串）。 */
export type CallbackParams = Record<string, string | undefined>

/** 回调处理依赖（测试可注入）。 */
export interface CallbackDeps {
  /** 取发起登录时暂存的参数。 */
  loadPending: () => PendingLogin | null
  /** 清除暂存参数。 */
  clearPending: () => void
  /** 兑换授权码（返回标准令牌响应）。 */
  exchangeCode: (input: {
    code: string
    codeVerifier: string
    redirectUri: string
  }) => Promise<TokenResponse>
}

/** 回调处理结果。 */
export type CallbackResult =
  | { ok: true; payload: IdTokenPayload; tokens: TokenResponse }
  | { ok: false; error: string }

/**
 * 处理授权回调。
 *
 * - state 不匹配 → **拒绝且不发起兑换**；
 * - 授权端点返回 error → 拒绝并提示；
 * - 匹配 → 兑换授权码并解码 id_token。
 */
export async function handleCallback(
  params: CallbackParams,
  deps: CallbackDeps,
): Promise<CallbackResult> {
  const error = params.error
  if (error) {
    deps.clearPending()
    return {
      ok: false,
      error: params.error_description || `授权失败（${error}）`,
    }
  }

  const pending = deps.loadPending()
  if (!pending) {
    return { ok: false, error: '登录会话已失效，请重新发起登录' }
  }
  if (!params.state || params.state !== pending.state) {
    // 防伪校验不通过：拒绝，**且不发起令牌兑换**
    deps.clearPending()
    return { ok: false, error: '登录校验失败（state 不匹配）' }
  }

  const code = params.code
  if (!code) {
    deps.clearPending()
    return { ok: false, error: '授权码缺失' }
  }

  let tokens: TokenResponse
  try {
    tokens = await deps.exchangeCode({
      code,
      codeVerifier: pending.codeVerifier,
      redirectUri: pending.redirectUri,
    })
  } catch (err) {
    deps.clearPending()
    return {
      ok: false,
      error: err instanceof Error ? err.message : '令牌兑换失败',
    }
  }
  deps.clearPending()
  if (!tokens.id_token) {
    return { ok: false, error: '响应缺少 id_token' }
  }
  try {
    return { ok: true, payload: decodeIdToken(tokens.id_token), tokens }
  } catch {
    return { ok: false, error: 'id_token 解析失败' }
  }
}
