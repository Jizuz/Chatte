# Chatte — YiBot 医疗问诊前端（React 19）

> YiBot 多 Agent 医疗问诊平台的 Web 前端：登录鉴权（双令牌单飞续期）· 多会话问诊对话 ·
> 历史会话管理 · RAG 知识库管理后台 · 经 **DubheHub 统一网关**访问全部后端能力。

[![React](https://img.shields.io/badge/React-19-61dafb)]() [![Vite](https://img.shields.io/badge/Vite-8-646cff)]() [![TypeScript](https://img.shields.io/badge/TypeScript-6-3178c6)]() [![Router](https://img.shields.io/badge/React%20Router-7-ca4245)]() [![零UI框架](https://img.shields.io/badge/组件-自绘%20%2B%20lucide-lightgrey)]()

## 1. 在统一网关架构中的位置

```
Chatte :5173（本仓库）
 │ ①登录/续期   ②问诊对话（SSE 流式）   ③业务接口（会话/知识库）
 │ Authorization: Bearer {access}（**user-center** /oauth/token 签发，RS256·JWKS 可验签）
 ▼
DubheHub 统一网关 :19080（唯一入口）
 ├ /oauth/*、/.well-known/*、/portal/*       → 直通 user-center（IP 限流）
 ├ /agent/v1/chat/completions（sse）       → YiBot OpenAI 兼容端点（心跳/取消治理）
 ├ /user/*、/chat/*、/rag/*（auth）        → YiBot 业务路由（身份头注入）
 └ /agent/v1/mcp/yibot-tools（mcp）        → mcp-servers（YiBot 后端使用，前端不直接调）
 ▼
YiBot :8000（多 Agent 问诊编排）→ DubheHub → mcp-servers :8090（6 个 MCP 工具）
```

**切换网关**：`.env` 中 `VITE_API_BASE_URL=http://127.0.0.1:19080`（原直连 YiBot 8000 的地址不再使用；YiBot 自带 APISIX 已随统一网关上线删除）。

## 1.5 登录链路（授权码 + PKCE）

登录已协议化：**前端不收集凭据**——点击「前往登录」即跳转 `/oauth/authorize`
（生成 `code_verifier` / `code_challenge(S256)` / `state`），凭据由用户中心的
登录门户（Station）收集；回调 `/callback` 校验 `state`（不匹配即拒绝且不发起兑换），
匹配则 `POST /oauth/token` 兑换并解码 `id_token` 取用户信息。

续期走 `POST /oauth/token`（`grant_type=refresh_token`），响应按 RFC 6749 标准格式解析；
**令牌端点类**请求按标准协议错误结构（`{error}`）解析，**业务接口类**请求按统一业务码
（`{code,msg}`）解析——按 URL 前缀分流。

## 2. 核心特性

### 2.1 鉴权：双令牌 + 单飞续期（T11，与 YiBot access-auth 契约对齐）

| 特性 | 实现（`src/api/http.ts` · `tokenStore.ts` · `hooks/useAuth.ts`） |
|---|---|
| **access 仅驻内存** | XSS 面最小：令牌不落 localStorage，页面刷新丢失后由启动**静默续期**恢复 |
| **refresh 持久化** | localStorage 键 `chatte-refresh`；清理历史遗留键 `chatte-auth`（旧伪登录态防明文残留） |
| **401 单飞续期** | 并发请求同时 401 → **仅触发一次** refresh（in-flight Promise 共享）→ 重放原请求一次；续期失败抛 `UnauthorizedError` 并回调清理态跳登录 |
| **依赖注入可测** | `httpDeps` 注入 fetch/refresh/失败回调（生产 auth.ts 装配、测试 mock，零环境耦合） |
| 登出 | 调用 `/oauth/revoke`（RFC 7009，access + refresh 各吊销一次）+ 本地令牌清理 |

### 2.2 对话体验

- `ChatWindow` 问诊对话窗（多 Agent 回复渲染，`active_agent` / `need_emergency` 预警标识）；
- `ConversationList` 会话列表（分页/最后活跃排序/关闭会话）；`Header` 全局态；
- SSE 流式接入（网关 `/agent/v1/chat/completions`，OpenAI chunk 协议 + `[DONE]` 收尾；
  网关心跳为 `: keepalive` 注释帧——按 SSE 规范忽略，不影响渲染）。

### 2.3 知识库管理后台（对接 mcp-servers RAG）

- `KnowledgeBaseModal` / `UploadDocModal` / `AdminDocListPage`：文档上传（PDF/MD/TXT）、
  网页抓取、粘贴、六健康分组选择、软删/恢复、手动重建索引；
- RAG 服务地址独立配置 `VITE_RAG_API_BASE_URL`（开发走 Vite 代理 `/rag` → mcp-servers :8090 规避跨域）。

## 3. 项目结构

```text
src/
├── api/            # 请求层
│   ├── http.ts     # ★ authFetch：Bearer 注入 + 401 单飞续期 + 重放
│   ├── tokenStore.ts # access 内存 / refresh localStorage（含遗留键清理）
│   ├── auth.ts     # 授权跳转/续期/登出/配额（装配 httpDeps）
│   ├── oidc.ts     # OIDC 客户端核心：PKCE 生成 / 授权地址 / state 校验 / id_token 解码
│   ├── chat.ts / session.ts / message.ts / knowledge.ts   # 业务 API
├── hooks/useAuth.ts  # 启动静默续期恢复会话
├── components/       # ChatWindow · ConversationList · Header
│                     # LoginModal · KnowledgeBaseModal · UploadDocModal
├── pages/AdminDocListPage.tsx  # RAG 知识库管理后台
├── config/index.ts   # API_BASE_URL / RAG_API_BASE_URL（.env 可覆盖）
├── types.ts / data/ / assets/
```

技术栈：React 19 · Vite 8 · TypeScript 6 · React Router 7 · lucide-react（图标，零重量级 UI 框架）· oxlint。

## 4. 快速开始

```bash
npm install

# .env.local
VITE_API_BASE_URL=http://127.0.0.1:19080        # DubheHub 统一网关（唯一入口）
VITE_RAG_API_BASE_URL=                           # 开发留空走代理；生产填 mcp-servers 地址

npm run dev      # :5173
npm run build    # tsc -b && vite build
npm run lint     # oxlint
```

**后端依赖**：DubheHub 网关（`:19080`，见 DubheHub 仓库 README）→ YiBot（`:8000`）/ mcp-servers（`:8090`）。
单测：`npm test`（vitest **14/14**：授权跳转参数 / 回调 state 校验 / 续期端点与错误分流 / 业务面零改动）。
`test_history.js` / `test_logout.js` 为会话与登出的手工自测脚本。

## 5. 网关接入适配要点（unify-gateway）

| 事项 | 说明 |
|---|---|
| base_url 切换 | 仅改 `VITE_API_BASE_URL`；OIDC 端点路径不变（网关直通）。新增 `VITE_OIDC_CLIENT_ID` / `VITE_OIDC_REDIRECT_URI`（客户端登记信息；**公共客户端——前端不持有密钥**） |
| SSE 注释帧 | 网关心跳 `: keepalive` 按 SSE 规范忽略，EventSource/fetch-stream 均天然兼容 |
| 终止事件 | 取消/超时流以 `stream.terminated` 标准化事件收尾，按业务结束处理（非异常） |
| 限流语义 | 网关 429 响应含 `retry_after`，前端节流重试；登录 IP 限流 20 次/分 |
| 旧令牌过渡 | 切换时刻前签发的旧格式 access 30 分钟内自然过期，401 → 单飞续期自动换新（无感迁移） |
