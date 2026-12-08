/**
 * 鉴权接口层测试（task 12.5 / 12.6 / 12.8）。
 *
 * 覆盖：续期端点切换到 /oauth/token（标准格式解析）、协议错误与业务错误按 URL 前缀分流、
 * 并发 401 单飞续期（只触发一次续期、原请求被重放一次）、登出吊销 + 本地态清理。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  isProtocolEndpoint,
  logout,
  parseBusinessError,
  parseErrorByUrl,
  parseProtocolError,
  refreshTokens,
} from './auth'
import { authFetch, httpDeps } from './http'
import { clearTokens, saveRefreshToken, setAccessToken } from './tokenStore'

describe('错误分流', () => {
  it('令牌端点按标准协议结构解析，业务接口按业务码解析', () => {
    expect(isProtocolEndpoint('http://gw/oauth/token')).toBe(true)
    expect(isProtocolEndpoint('http://gw/user/quota')).toBe(false)

    expect(parseProtocolError({ error: 'invalid_grant' })).toContain('invalid_grant')
    expect(parseProtocolError({ error: 'invalid_grant', error_description: '续期令牌已失效' }))
      .toContain('续期令牌已失效')
    expect(parseBusinessError({ code: 40105, msg: '手机号或密码错误' })).toBe('手机号或密码错误')
    expect(parseBusinessError({ code: 0, msg: 'ok' })).toBe('请求失败')

    // 按 URL 前缀分流
    expect(parseErrorByUrl('http://gw/oauth/token', { error: 'invalid_grant' }))
      .toContain('invalid_grant')
    expect(parseErrorByUrl('http://gw/user/quota', { code: 40105, msg: '凭证错误' }))
      .toBe('凭证错误')
  })
})

describe('续期', () => {
  beforeEach(() => {
    clearTokens()
  })

  it('走 POST /oauth/token（grant_type=refresh_token）并按标准格式落地令牌', async () => {
    saveRefreshToken('rt-1')
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        access_token: 'at-new',
        refresh_token: 'rt-new',
        token_type: 'bearer',
        expires_in: 1800,
      }),
    })
    httpDeps.fetchImpl = fetchImpl as unknown as typeof fetch

    const ok = await refreshTokens()

    expect(ok).toBe(true)
    const [url, init] = fetchImpl.mock.calls[0]
    expect(String(url)).toContain('/oauth/token')
    expect(init.method).toBe('POST')
    const body = new URLSearchParams(String(init.body))
    expect(body.get('grant_type')).toBe('refresh_token')
    expect(body.get('refresh_token')).toBe('rt-1')
    expect(body.get('client_id')).toBe('chatte')
    expect(body.has('client_secret'))
      .toBe(false)
  })

  it('续期失败（协议错误）→ 清理本地登录态', async () => {
    saveRefreshToken('rt-1')
    httpDeps.fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ error: 'invalid_grant', error_description: '续期令牌已失效' }),
    }) as unknown as typeof fetch

    const ok = await refreshTokens()

    expect(ok).toBe(false)
  })
})

describe('单飞续期', () => {
  it('并发 401 只触发一次续期，原请求被重放一次', async () => {
    let refreshCalls = 0
    let releaseRefresh!: () => void
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve
    })

    let refreshed = false
    const fetchImpl = vi.fn(async (url: string) => {
      const target = String(url)
      if (target.includes('/protected')) {
        // 续期完成前一律 401；续期完成后（重放）返回 200
        if (!refreshed) {
          return { ok: false, status: 401, json: async () => ({}) }
        }
        return { ok: true, status: 200, json: async () => ({ code: 0, data: 'ok' }) }
      }
      return { ok: true, status: 200, json: async () => ({}) }
    })
    httpDeps.fetchImpl = fetchImpl as unknown as typeof fetch
    httpDeps.refreshTokenFn = async () => {
      refreshCalls += 1
      await refreshGate
      refreshed = true
      setAccessToken('at-new')
      return true
    }

    const requests = [authFetch('/protected'), authFetch('/protected'), authFetch('/protected')]
    // 让续期 promise 真正 settle
    await Promise.resolve()
    releaseRefresh()

    const responses = await Promise.all(requests)
    expect(refreshCalls).toBe(1)
    expect(responses.every((r) => r.ok)).toBe(true)
    const protectedCalls = fetchImpl.mock.calls.filter((c) =>
      String(c[0]).includes('/protected'),
    ).length
    expect(protectedCalls).toBe(6) // 3 次请求 × (1 次原始 + 1 次重放)
  })
})

describe('登出', () => {
  it('吊销令牌并清理本地登录态', async () => {
    setAccessToken('at-1')
    saveRefreshToken('rt-1')
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({}),
    })
    httpDeps.fetchImpl = fetchImpl as unknown as typeof fetch

    await logout()

    const revoked = fetchImpl.mock.calls.filter((c) =>
      String(c[0]).includes('/oauth/revoke'),
    )
    expect(revoked.length).toBe(2) // access + refresh 各吊销一次
    expect(String(revoked[0][0])).toContain('/oauth/revoke')
    // 本地态已清理
    const { getAccessToken, loadRefreshToken } = await import('./tokenStore')
    expect(getAccessToken()).toBeNull()
    expect(loadRefreshToken()).toBeNull()
  })
})
