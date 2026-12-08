import { useState } from 'react'
import { X } from 'lucide-react'
import type { LoginResult } from '../hooks/useAuth'

interface LoginModalProps {
  open: boolean
  onClose: () => void
  onSubmit: () => Promise<LoginResult>
}

/**
 * 登录入口。
 *
 * 登录链路已协议化（授权码 + PKCE）：**前端不收集凭据**——
 * 点击后跳转用户中心的授权端点，由登录门户（Station）收集手机号与口令。
 */
export function LoginModal({ open, onClose, onSubmit }: LoginModalProps) {
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  if (!open) return null

  const handleSubmit = async () => {
    if (loading) return

    setLoading(true)
    setError('')
    try {
      const result = await onSubmit()
      if (!result.ok) {
        setError(result.error)
        return
      }
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : '登录失败')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose} role="presentation">
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="login-title"
      >
        <button className="modal-close" onClick={onClose} aria-label="关闭">
          <X size={18} />
        </button>
        <h2 id="login-title">登录 灵医智能</h2>
        <p className="login-hint">
          登录将在统一登录门户完成（手机号 + 口令不经本应用提交）。
        </p>
        {error && <p className="login-error">{error}</p>}
        <button
          className="login-submit"
          onClick={handleSubmit}
          disabled={loading}
          type="button"
        >
          {loading ? '正在跳转…' : '前往登录'}
        </button>
      </div>
    </div>
  )
}
