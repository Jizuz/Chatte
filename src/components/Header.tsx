import { Database, HeartPulse, LogIn, LogOut } from 'lucide-react'
import { NavLink } from 'react-router-dom'
import type { User } from '../types'

interface HeaderProps {
  user: User | null
  onLoginClick: () => void
  onLogout: () => void
}

export function Header({ user, onLoginClick, onLogout }: HeaderProps) {
  return (
    <header className="app-header">
      <div className="brand">
        <span className="brand-mark" aria-hidden="true">
          <HeartPulse size={20} strokeWidth={2.2} />
        </span>
        <span className="brand-text">
          <span className="brand-name">灵医智能</span>
          <span className="brand-sub">多智能体医疗问诊 · RAG 知识增强</span>
        </span>
      </div>

      <div className="header-auth">
        <NavLink
          to="/knowledge-base"
          className={({ isActive }) => (isActive ? 'nav-link is-active' : 'nav-link')}
        >
          <Database size={16} />
          知识库后台
        </NavLink>

        {user ? (
          <>
            <div className="user-chip">
              <span className="avatar avatar-sm">{user.avatar}</span>
              <div className="user-meta">
                <span className="user-name">{user.name}</span>
                <span className="user-mobile">{user.mobile}</span>
              </div>
            </div>
            <button type="button" className="btn btn-ghost" onClick={onLogout}>
              <LogOut size={16} />
              登出
            </button>
          </>
        ) : (
          <button type="button" className="btn btn-primary" onClick={onLoginClick}>
            <LogIn size={16} />
            登录
          </button>
        )}
      </div>
    </header>
  )
}
