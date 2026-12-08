/**
 * 业务面零改动回归测试（task 12.7 / 12.8）。
 *
 * 登录链路协议化**不得**改变业务接口的请求形态与响应解析：
 * - 请求仍以 `Authorization: Bearer` 携带访问令牌；
 * - 响应仍按统一业务结构 `{code, msg, data, trace_id}` 解析。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchQuota } from './auth'
import { authFetch, httpDeps } from './http'
import { clearTokens, setAccessToken } from './tokenStore'

describe('业务接口调用形态不变', () => {
  beforeEach(() => {
    clearTokens()
  })

  it('业务请求携带 Bearer 令牌，并按统一业务结构解析', async () => {
    setAccessToken('at-1')
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        code: 0,
        msg: 'ok',
        data: { date: '2026-12-06', used: 30, quota: 100, remaining: 70 },
        trace_id: 't-quota',
      }),
    })
    httpDeps.fetchImpl = fetchImpl as unknown as typeof fetch

    const quota = await fetchQuota()

    expect(quota).toEqual({
      date: '2026-12-06',
      used: 30,
      quota: 100,
      remaining: 70,
    })
    const [url, init] = fetchImpl.mock.calls[0]
    expect(String(url)).toContain('/user/quota')
    const headers = init.headers as Headers
    expect(headers.get('Authorization')).toBe('Bearer at-1')
  })

  it('业务码非 0 时按业务码抛错（不混入协议错误解析）', async () => {
    setAccessToken('at-1')
    httpDeps.fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ code: 40105, msg: '手机号或密码错误', data: null }),
    }) as unknown as typeof fetch

    await expect(fetchQuota()).rejects.toThrow('手机号或密码错误')
  })

  it('令牌过期时仍走单飞续期并重放一次（业务请求形态不变）', async () => {
    setAccessToken('at-1')
    let refreshed = false
    const fetchImpl = vi.fn(async (url: string) => {
      if (String(url).includes('/user/quota')) {
        if (!refreshed) {
          return { ok: false, status: 401, json: async () => ({}) }
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            code: 0,
            msg: 'ok',
            data: { date: '2026-12-06', used: 1, quota: 100, remaining: 99 },
          }),
        }
      }
      return { ok: true, status: 200, json: async () => ({}) }
    })
    httpDeps.fetchImpl = fetchImpl as unknown as typeof fetch
    let refreshCalls = 0
    httpDeps.refreshTokenFn = async () => {
      refreshCalls += 1
      refreshed = true
      setAccessToken('at-2')
      return true
    }

    const quota = await fetchQuota()

    expect(quota.remaining).toBe(99)
    expect(refreshCalls).toBe(1)
    const quotaCalls = fetchImpl.mock.calls.filter((c) =>
      String(c[0]).includes('/user/quota'),
    ).length
    expect(quotaCalls).toBe(2) // 原始 401 + 重放
  })

  it('业务响应仍是统一业务结构（trace_id 透传不影响解析）', async () => {
    setAccessToken('at-1')
    httpDeps.fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        code: 0,
        msg: 'ok',
        data: { ok: true },
        trace_id: 't-x',
      }),
    }) as unknown as typeof fetch

    const response = await authFetch('http://gw/user/quota', { method: 'GET' })
    const payload = await response.json()

    expect(payload.code).toBe(0)
    expect(payload.data).toEqual({ ok: true })
    expect(payload.trace_id).toBe('t-x')
  })
})
