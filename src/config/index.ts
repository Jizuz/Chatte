/** API 服务根地址（DubheHub 统一网关），可通过 .env 中 VITE_API_BASE_URL 覆盖 */
export const API_BASE_URL =
  import.meta.env.VITE_API_BASE_URL ?? 'http://127.0.0.1:19080'

/**
 * RAG 知识管理后台服务根地址。
 *
 * 管理面已迁到 **HolaRAG 引擎**，且**一律经 DubheHub 网关进入**（生产路由 R26：`/rag/api/*`）：
 * 网关校验用户令牌后注入身份头（`X-User-Id` / `X-User-Scopes`）与共享凭证，
 * 引擎据此计算可见范围与写授权。
 *
 * 因此前端**必须携带用户令牌**（`authFetch` 注入 `Authorization: Bearer`）：
 * 直连引擎没有身份头会被 401 拒绝——这是相对旧实现（管理接口完全无鉴权）的破坏性变更。
 *
 * 开发环境默认空串 → 相对路径，由 Vite 代理（/rag → 网关）转发，规避浏览器跨域限制；
 * 生产环境走网关根地址。两种环境均可用 VITE_RAG_API_BASE_URL 显式覆盖。
 */
export const RAG_API_BASE_URL =
  import.meta.env.VITE_RAG_API_BASE_URL ??
  (import.meta.env.DEV ? '' : API_BASE_URL)

function joinApi(path: string): string {
  const base = API_BASE_URL.replace(/\/$/, '')
  const suffix = path.startsWith('/') ? path : `/${path}`
  return `${base}${suffix}`
}

function joinRagApi(path: string): string {
  const base = RAG_API_BASE_URL.replace(/\/$/, '')
  const suffix = path.startsWith('/') ? path : `/${path}`
  return `${base}${suffix}`
}

/** 接口地址 */
export const api = {
  /** OIDC 协议端点（标准格式，**不套**业务响应包装） */
  oidc: {
    authorize: joinApi('/oauth/authorize'),
    token: joinApi('/oauth/token'),
    revoke: joinApi('/oauth/revoke'),
    logout: joinApi('/oauth/logout'),
  },
  user: {
    /** 配额查询保留在 YiBot（业务面零改动） */
    quota: joinApi('/user/quota'),
  },
  chat: {
    agent: joinApi('/chat/agent'),
    llm: joinApi('/chat/llm'),
    sessionList: joinApi('/chat/session/list'),
    sessionHistory: joinApi('/chat/session/history'),
    sessionClose: joinApi('/chat/session/close'),
    messageSave: joinApi('/chat/message/save'),
  },
  rag: {
    /** 上传文档（multipart）——引擎按文件名推导标题 */
    upload: joinRagApi('/rag/api/v1/documents'),
    /** 网页抓取入库 */
    crawl: joinRagApi('/rag/api/v1/documents/crawl'),
    /** 粘贴文本入库 */
    text: joinRagApi('/rag/api/v1/documents/text'),
    /** 管理面基址：详情 / 编辑 / 删除 / 恢复 / 重建索引按 docId 拼接 */
    adminBase: joinRagApi('/rag/api/v1/admin/documents'),
    /** 文档分页列表 */
    docList: joinRagApi('/rag/api/v1/admin/documents/page'),
    /** 调用方可见的业务域与授权组 */
    aclContext: joinRagApi('/rag/api/v1/admin/acl-context'),
  },
} as const

/** 应用级配置 */
export const app = {
  authStorageKey: 'chatte-auth',
  minPasswordLength: 4,
  mobileRegex: /^1\d{10}$/,
  sessionListPageSize: 10,
  kbDocListPageSize: 10,
  /** 授权回调路径（与用户中心登记的 redirect_uri 一致） */
  callbackPath: '/callback',
} as const

/**
 * OIDC 客户端配置（spec: sso-client-login）。
 *
 * - client_id：与用户中心 `sys_client` 登记一致；
 * - 公共客户端：只凭 client_id + PKCE 认证，**前端不持有密钥**——
 *   密钥若进浏览器产物，任何人取到产物即可冒充客户端；
 * - scope：只申请 openid（实际授权范围由用户 RBAC 决定，客户端申请不参与签发）。
 */
export const oidc = {
  clientId: import.meta.env.VITE_OIDC_CLIENT_ID ?? 'chatte',
  scope: 'openid',
  /** 回调地址：当前站点根 + /callback */
  redirectUri:
    import.meta.env.VITE_OIDC_REDIRECT_URI ??
    (typeof window !== 'undefined' ? `${window.location.origin}${app.callbackPath}` : app.callbackPath),
} as const
