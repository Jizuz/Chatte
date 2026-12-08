/**
 * 令牌存储（T11，design: access 内存 + refresh 持久化）。
 *
 * - access 仅驻内存（页面刷新丢失，由 useAuth 启动静默续期恢复）；
 * - refresh 持久化于 localStorage 键 `chatte-refresh`；
 * - clearTokens 同步清理历史遗留键 `chatte-auth`（旧伪登录态可能含明文密码，
 *   spec: access-auth 兼容与灰度规则）。
 */

const REFRESH_KEY = 'chatte-refresh'
const LEGACY_AUTH_KEY = 'chatte-auth'

let accessToken: string | null = null

type StorageLike = {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

/**
 * 非浏览器环境（测试 / SSR）的兜底存储。
 *
 * 必须是**模块级单例**——每次调用新建 Map 会让写入与读取落在不同实例上，
 * refresh 令牌写完即丢（静默恢复随之失效）。
 */
const fallbackStore = new Map<string, string>()

function storage(): StorageLike {
  const candidate = (globalThis as { localStorage?: StorageLike }).localStorage
  if (candidate) return candidate
  return {
    getItem: (key) => fallbackStore.get(key) ?? null,
    setItem: (key, value) => {
      fallbackStore.set(key, value)
    },
    removeItem: (key) => {
      fallbackStore.delete(key)
    },
  }
}

export function getAccessToken(): string | null {
  return accessToken
}

export function setAccessToken(token: string | null): void {
  accessToken = token
}

export function saveRefreshToken(token: string): void {
  storage().setItem(REFRESH_KEY, token)
}

export function loadRefreshToken(): string | null {
  return storage().getItem(REFRESH_KEY)
}

export function clearTokens(): void {
  accessToken = null
  const store = storage()
  store.removeItem(REFRESH_KEY)
  store.removeItem(LEGACY_AUTH_KEY)
}
