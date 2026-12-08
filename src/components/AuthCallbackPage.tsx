import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { completeLogin } from '../hooks/useAuth'

/**
 * 授权回调页（`/callback`）。
 *
 * 职责：校验 state → 兑换授权码 → 落地登录态 → 回到应用首页。
 * state 不匹配时**拒绝且不发起兑换**（由 completeLogin 保证）。
 */
export function AuthCallbackPage() {
  const navigate = useNavigate()
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    void completeLogin().then((result) => {
      if (cancelled) return
      if (!result.ok) {
        setError(result.error)
        return
      }
      navigate('/', { replace: true })
    })
    return () => {
      cancelled = true
    }
  }, [navigate])

  if (error) {
    return (
      <div className="callback-page">
        <p className="login-error">登录失败：{error}</p>
        <button type="button" onClick={() => navigate('/', { replace: true })}>
          返回首页
        </button>
      </div>
    )
  }

  return (
    <div className="callback-page">
      <p>正在完成登录…</p>
    </div>
  )
}
