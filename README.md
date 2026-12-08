# Chatte — YiBot 医疗问诊前端（React 19）

> YiBot 多 Agent 医疗问诊平台的 Web 前端：登录鉴权（双令牌单飞续期）· 多会话问诊对话 ·
> 历史会话管理 · RAG 知识库管理后台 · 经 **DubheHub 统一网关**访问全部后端能力。

[![React](https://img.shields.io/badge/React-19-61dafb)]() [![Vite](https://img.shields.io/badge/Vite-8-646cff)]() [![TypeScript](https://img.shields.io/badge/TypeScript-6-3178c8)]() [![Router](https://img.shields.io/badge/React%20Router-7-ca4245)]() [![零UI框架](https://img.shields.io/badge/组件-自绘%20%2B%20lucide-lightgrey)]()

| 维度 | 值 |
|---|---|
| 栈 | React 19 · Vite 8 · TypeScript 6 · React Router 7 · lucide-react |
| 端口 | `5173`（开发期 `/rag` 由 Vite 代理转发到 mcp-servers，规避跨域） |
| 认证 | **公共客户端**（`client_id=chatte`）+ PKCE(S256) 授权码流，**前端不持有密钥** |
| 唯一入口 | DubheHub 网关 `:19080`（原直连 YiBot `:8000` 的地址不再使用） |

## 1. 架构设计

### 1.1 在统一网关架构中的位置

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

**前端只认网关一个地址**：切换网关 / 换后端不改业务代码（`VITE_API_BASE_URL` 一处切换）。
**前端不直连 MCP**：工具调用是 YiBot 后端的行为，前端不碰 `agent-token` / OBO。

### 1.2 一次请求穿过的前端分层

```
组件（ChatWindow / ConversationList …）
  └─ hooks/useAuth.ts          启动静默续期恢复会话（无感）
      └─ api/http.ts (authFetch)  ★ Bearer 注入 · 401 单飞续期 · 原请求重放一次
          └─ api/*.ts            业务接口（chat / session / message / knowledge）
              └─ fetch          → DubheHub 网关
```

`authFetch` 是**唯一**出网口：令牌注入、续期、重放、错误分流都收在这一个函数里，
业务代码不感知鉴权细节。

![Chatte 访客视图](docs/screenshots/guest.png)

![Chatte 登录弹窗](docs/screenshots/login-modal.png)

### 1.3 登录链路（授权码 + PKCE）

登录已协议化：**前端不收集凭据**——点击「前往登录」即跳转 `/oauth/authorize`
（生成 `code_verifier` / `code_challenge(S256)` / `state`），凭据由用户中心的
登录门户（Station 或 AS 内置表单）收集；回调 `/callback` 校验 `state`（不匹配即拒绝且不发起兑换），
匹配则 `POST /oauth/token` 兑换并解码 `id_token` 取用户信息。

续期走 `POST /oauth/token`（`grant_type=refresh_token`），响应按 RFC 6749 标准格式解析；
**令牌端点类**请求按标准协议错误结构（`{error}`）解析，**业务接口类**请求按统一业务码
（`{code,msg}`）解析——按 URL 前缀分流。

## 2. 关键设计思路

| # | 决策 | 为什么 | 取舍 / 影响 |
|---|---|---|---|
| 1 | **前端不收集凭据**（跳 AS 授权端点） | 口令不经业务前端；统一门户可承载 MFA / 风控 / 强制改密 | 多一次跳转；AS 未配置门户 UI 时落到内置表单 |
| 2 | **双令牌**：access 仅驻内存 + refresh 持久化 | access 短命（刷新丢失），XSS 面最小；refresh 跨刷新恢复会话 | 刷新页面先静默续期，期间接口需等会话就绪 |
| 3 | **401 单飞续期 + 原请求重放一次** | 并发请求同时 401 只能换一次令牌，否则续期风暴打爆 AS | 单飞 Promise 共享；续期失败抛 `UnauthorizedError` 清态跳登录 |
| 4 | **公共客户端**（无 `client_secret`） | 密钥进浏览器产物即等于公开；PKCE(S256) 已足够 | 放弃客户端密钥这道防线 |
| 5 | **协议错误与业务错误按 URL 前缀分流** | 令牌端点是 RFC 6749 标准结构，业务端点是统一包装——两套解析混用会误判 | 新增端点须落在正确前缀下 |
| 6 | **访客可浏览**（未登录看界面、不能发消息） | 降低首次使用门槛；发送前再要求登录 | 登录前后 UI 状态需双态渲染 |
| 7 | **业务面零改动迁移**（只换 base_url） | 切换网关不应牵动对话/会话/知识库逻辑 | 需容忍网关新增的 SSE 注释帧与标准化终止事件 |
| 8 | **依赖注入可测**（`httpDeps`） | fetch / 续期 / 失败回调可 mock，单测零环境耦合 | 生产装配与测试 mock 分离，接口需小心维护 |

## 3. 启动流程

### 3.1 前置依赖

| 依赖 | 地址 | 必需 | 说明 |
|---|---|---|---|
| Node.js | ≥ 20（开发用 v24） | ✅ | Vite 8 / React 19 |
| DubheHub 网关 | `http://127.0.0.1:19080` | ✅ | 唯一入口；`/oauth` `/portal` `/agent/v1` `/user` `/chat` `/rag` 路由必须已注册 |
| user-center | `http://127.0.0.1:18090` | ✅ | AS（签发 / 验签） |
| YiBot | `http://127.0.0.1:8000` | 问诊功能必需 | 多 Agent 编排后端 |
| mcp-servers | `http://127.0.0.1:8090` | 知识库功能必需 | 6 个 MCP 工具 + RAG 检索 |

### 3.2 启本系统

```bash
npm install

# .env.local
VITE_API_BASE_URL=http://127.0.0.1:19080        # DubheHub 统一网关（唯一入口）
VITE_RAG_API_BASE_URL=                           # 开发留空走代理；生产填 mcp-servers 地址
VITE_OIDC_CLIENT_ID=chatte                       # 须与 user-center sys_client 登记一致
VITE_OIDC_REDIRECT_URI=http://localhost:5173/callback

npm run dev      # :5173
npm run build    # tsc -b && vite build
npm run lint     # oxlint
npm test         # vitest 14/14
```

> **公共客户端无需 `VITE_OIDC_CLIENT_SECRET`**（2026-12 技改后移除）。

### 3.3 全系统启动顺序（自底向上）

```
1. MySQL :13306（开发库）+ Redis :6379
2. DubheHub 网关 :19080（docker compose）+ 控制面 :18081
3. user-center :18090（AS / 管理面；本地可关 Nacos discovery）
4. YiBot :8000 · HolaRAG :8080 · mcp-servers :8090
5. Chatte :5173 · Station :5174（前端）
```

### 3.4 验证

```bash
curl -s http://127.0.0.1:19080/.well-known/openid-configuration | head -c 120  # 网关可达
# 浏览器 http://localhost:5173 → 访客视图 → 点「立即登录」→「前往登录」→ 在统一门户登录 → 回到首页
npm test
```

`test_history.js` / `test_logout.js` 为会话与登出的手工自测脚本。

## 4. 对接方法

### 4.1 接口契约（前端 → 网关）

| 前端调用 | 网关路由 | 鉴权 | 响应结构 |
|---|---|---|---|
| `GET /oauth/authorize` | `/oauth/**` 直通（限流） | AS 会话 Cookie | 302 → `redirect_uri?code=...&state=...` |
| `POST /oauth/token` | `/oauth/**` 直通（限流） | `client_id` + PKCE | RFC 6749 标准格式；失败 `{error,error_description}` |
| `POST /oauth/revoke` | `/oauth/**` 直通（限流） | `client_id` | 200 空体 |
| `POST /agent/v1/chat/completions` | `/agent/v1/**` sse | `Authorization: Bearer` | OpenAI chunk 协议 + `[DONE]`；心跳 `: keepalive` 注释帧 |
| `GET /user/quota`、`/chat/agent`、`/chat/llm`、`/chat/session/*`、`/chat/message/save` | `/user/*` `/chat/*` auth | `Authorization: Bearer` | `{code,msg,data,trace_id}` |
| `/rag/api/**` | `/rag/*` auth | `Authorization: Bearer` + 共享凭证（网关注入） | 引擎原生结构 |

**业务码**：`0` 成功 ｜ `40101–40105` 鉴权（未登录 / 过期 / 无效 / 吊销 / 凭据错误）｜ `42901` 配额 ｜ `50000` 系统。

### 4.2 调用示例

```bash
# ① 换令牌（公共客户端：只带 client_id + PKCE）
curl -X POST http://127.0.0.1:19080/oauth/token \
  -H 'Content-Type: application/x-www-form-urlencoded' \
  --data-urlencode 'grant_type=authorization_code' --data-urlencode 'code=CODE' \
  --data-urlencode 'code_verifier=VERIFIER' \
  --data-urlencode 'redirect_uri=http://localhost:5173/callback' \
  --data-urlencode 'client_id=chatte'

# ② 业务接口（Bearer）
curl -s http://127.0.0.1:19080/chat/session/list -H "Authorization: Bearer $ACCESS_TOKEN"

# ③ 流式对话（SSE）
curl -N http://127.0.0.1:19080/agent/v1/chat/completions \
  -H "Authorization: Bearer $ACCESS_TOKEN" -H 'Content-Type: application/json' \
  -d '{"model":"agent","messages":[{"role":"user","content":"我头痛三天了"}],"stream":true}'
```

### 4.3 网关接入适配要点（unify-gateway）

| 事项 | 说明 |
|---|---|
| base_url 切换 | 仅改 `VITE_API_BASE_URL`；OIDC 端点路径不变（网关直通）。新增 `VITE_OIDC_CLIENT_ID` / `VITE_OIDC_REDIRECT_URI`（客户端登记信息；**公共客户端——前端不持有密钥**） |
| SSE 注释帧 | 网关心跳 `: keepalive` 按 SSE 规范忽略，EventSource/fetch-stream 均天然兼容 |
| 终止事件 | 取消/超时流以 `stream.terminated` 标准化事件收尾，按业务结束处理（非异常） |
| 限流语义 | 网关 429 响应含 `retry_after`，前端节流重试；登录 IP 限流 20 次/分 |
| 旧令牌过渡 | 切换时刻前签发的旧格式 access 30 分钟内自然过期，401 → 单飞续期自动换新（无感迁移） |

### 4.4 接入新客户端（本仓为参照实现）

1. user-center `sys_client` 登记：`client_id` / `redirect_uris` / `require_pkce=1` / `client_secret` **留空**；
2. 前端复用 `api/oidc.ts` + `api/tokenStore.ts` + `api/auth.ts` 三件套；
3. 回跳地址须进 `redirect_uris` 白名单（精确匹配，不支持通配）。

## 5. 核心特性

### 5.1 鉴权：双令牌 + 单飞续期（T11，与 YiBot access-auth 契约对齐）

| 特性 | 实现（`src/api/http.ts` · `tokenStore.ts` · `hooks/useAuth.ts`） |
|---|---|
| **access 仅驻内存** | XSS 面最小：令牌不落 localStorage，页面刷新丢失后由启动**静默续期**恢复 |
| **refresh 持久化** | localStorage 键 `chatte-refresh`；清理历史遗留键 `chatte-auth`（旧伪登录态防明文残留） |
| **401 单飞续期** | 并发请求同时 401 → **仅触发一次** refresh（in-flight Promise 共享）→ 重放原请求一次；续期失败抛 `UnauthorizedError` 并回调清理态跳登录 |
| **依赖注入可测** | `httpDeps` 注入 fetch/refresh/失败回调（生产 auth.ts 装配、测试 mock，零环境耦合） |
| 登出 | 调用 `/oauth/revoke`（RFC 7009，access + refresh 各吊销一次）+ 本地令牌清理 |

### 5.2 对话体验

- `ChatWindow` 问诊对话窗（多 Agent 回复渲染，`active_agent` / `need_emergency` 预警标识）；
- `ConversationList` 会话列表（分页/最后活跃排序/关闭会话）；`Header` 全局态；
- SSE 流式接入（网关 `/agent/v1/chat/completions`，OpenAI chunk 协议 + `[DONE]` 收尾）。

### 5.3 知识库管理后台（对接 mcp-servers RAG）

- `KnowledgeBaseModal` / `UploadDocModal` / `AdminDocListPage`：文档上传（PDF/MD/TXT）、
  网页抓取、粘贴、六健康分组选择、软删/恢复、手动重建索引；
- RAG 服务地址独立配置 `VITE_RAG_API_BASE_URL`（开发走 Vite 代理 `/rag` → mcp-servers :8090 规避跨域）。

## 6. 项目结构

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
