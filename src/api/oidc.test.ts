/**
 * OIDC 授权码 + PKCE 客户端逻辑测试（task 12.1 / 12.3 / 12.4）。
 *
 * 覆盖：授权跳转参数（code_challenge S256 / state）、回调 state 校验
 * （不匹配即拒绝且不兑换）、id_token 解码。
 */
import { describe, expect, it, vi } from 'vitest'
import {
  base64UrlEncode,
  buildAuthorizeUrl,
  decodeIdToken,
  generatePkce,
  handleCallback,
  randomState,
  type PendingLogin,
} from './oidc'

/** 固定随机源（确定性测试用）。 */
function fixedRandom(fill: number): (length: number) => Uint8Array {
  return (length: number) => new Uint8Array(length).fill(fill)
}

describe('授权跳转', () => {
  it('生成 code_verifier / code_challenge(S256) / state 并跳转 /oauth/authorize', async () => {
    const { codeVerifier, codeChallenge } = await generatePkce(fixedRandom(7))
    const state = randomState(fixedRandom(9))

    expect(codeVerifier.length).toBeGreaterThan(20)
    expect(codeChallenge.length).toBeGreaterThan(20)
    expect(codeChallenge).not.toBe(codeVerifier)
    expect(state.length).toBeGreaterThan(10)

    const url = buildAuthorizeUrl('http://127.0.0.1:19080/oauth/authorize', {
      clientId: 'chatte',
      redirectUri: 'http://localhost:5173/callback',
      scope: 'openid',
      state,
      codeChallenge,
      codeChallengeMethod: 'S256',
    })

    const parsed = new URL(url)
    expect(parsed.pathname).toBe('/oauth/authorize')
    expect(parsed.searchParams.get('response_type')).toBe('code')
    expect(parsed.searchParams.get('client_id')).toBe('chatte')
    expect(parsed.searchParams.get('redirect_uri')).toBe('http://localhost:5173/callback')
    expect(parsed.searchParams.get('scope')).toBe('openid')
    expect(parsed.searchParams.get('state')).toBe(state)
    expect(parsed.searchParams.get('code_challenge')).toBe(codeChallenge)
    expect(parsed.searchParams.get('code_challenge_method')).toBe('S256')
    // 密码不经业务服务提交：授权请求里不得出现任何凭据
    expect(url).not.toContain('password')
  })
})

describe('回调校验', () => {
  const pending: PendingLogin = {
    state: 'state-expected',
    codeVerifier: 'verifier-1',
    redirectUri: 'http://localhost:5173/callback',
  }

  it('state 不匹配：拒绝且不发起兑换', async () => {
    const exchangeCode = vi.fn()
    const clearPending = vi.fn()

    const result = await handleCallback(
      { code: 'code-1', state: 'state-other' },
      {
        loadPending: () => pending,
        clearPending,
        exchangeCode,
      },
    )

    expect(result.ok).toBe(false)
    expect(exchangeCode).not.toHaveBeenCalled()
    expect(clearPending).toHaveBeenCalled()
  })

  it('state 匹配：兑换授权码并解码 id_token', async () => {
    const idToken = `${base64UrlEncode(new TextEncoder().encode('{"alg":"RS256"}'))}.${base64UrlEncode(
      new TextEncoder().encode(
        JSON.stringify({ sub: '42', uid: '42', name: '张三', mobile: '13800000000' }),
      ),
    )}.sig`
    const exchangeCode = vi.fn().mockResolvedValue({
      access_token: 'at-1',
      refresh_token: 'rt-1',
      id_token: idToken,
    })

    const result = await handleCallback(
      { code: 'code-1', state: 'state-expected' },
      {
        loadPending: () => pending,
        clearPending: vi.fn(),
        exchangeCode,
      },
    )

    expect(exchangeCode).toHaveBeenCalledWith({
      code: 'code-1',
      codeVerifier: 'verifier-1',
      redirectUri: 'http://localhost:5173/callback',
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.payload.sub).toBe('42')
      expect(result.payload.name).toBe('张三')
    }
  })

  it('授权端点返回 error：拒绝并提示', async () => {
    const exchangeCode = vi.fn()
    const result = await handleCallback(
      { error: 'access_denied', error_description: '用户拒绝授权' },
      { loadPending: () => pending, clearPending: vi.fn(), exchangeCode },
    )

    expect(result.ok).toBe(false)
    expect(exchangeCode).not.toHaveBeenCalled()
    if (!result.ok) expect(result.error).toContain('用户拒绝授权')
  })

  it('id_token 解析失败：拒绝', () => {
    expect(() => decodeIdToken('not-a-jwt')).toThrow()
  })
})
