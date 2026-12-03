/**
 * 知识库管理面 API 层。
 *
 * **接口已从 mcp-servers 迁到 HolaRAG 引擎**（旧 `/rag/admin/doc/*` 一律废弃），
 * 且**一律经 DubheHub 网关进入**（生产路由 R26：`/rag/api/*` → 引擎 `/api/*`）。
 *
 * 三条硬约束（与后端一致，前端不得绕过）：
 * 1. 每个请求都带用户令牌（`authFetch` 注入 `Authorization: Bearer`）——
 *    网关据此注入身份头，缺身份引擎一律 401；
 * 2. 写操作还要有 `kb:{业务域}:write` 授权，否则引擎 403；
 * 3. 分片必须带授权组（`acl_group`），否则引擎入库时拒绝该分片（文档搜不到）。
 */

import { api, app } from '../config'
import { authFetch } from './http'
import type {
  KbDoc,
  KbDocActionResult,
  KbDocListData,
  KbDocStatus,
} from '../types'

/** 业务域枚举（与引擎 `doc_info.biz_domain` 对齐；引擎侧为数据驱动，词表可被实际值补全） */
export const KB_DOC_GROUPS: ReadonlyArray<{ code: string; name: string }> = [
  { code: 'cardio_health', name: '心血管' },
  { code: 'resp_health', name: '呼吸' },
  { code: 'ped_health', name: '儿童健康' },
  { code: 'endo_health', name: '内分泌' },
  { code: 'women_health', name: '女性健康' },
  { code: 'common_living', name: '通用居家健康' },
] as const

/** 上传单文件大小上限：20MB */
export const KB_DOC_MAX_FILE_SIZE = 20 * 1024 * 1024

/** 允许上传的文件扩展名 */
export const KB_DOC_ALLOWED_EXTENSIONS = ['.pdf', '.doc', '.docx', '.txt', '.md']

/**
 * 默认授权组（`acl_group`）。
 *
 * 分片缺少授权组会被引擎拒绝入库（表现为「上传成功但搜不到」），
 * 因此默认取环境变量 `VITE_RAG_DEFAULT_ACL_GROUP`，可在上传弹窗里改。
 */
export const KB_DOC_DEFAULT_ACL_GROUP =
  import.meta.env.VITE_RAG_DEFAULT_ACL_GROUP ?? ''

/** 按分组代码取分组名称，未知分组原样返回 */
export function kbDocGroupName(code: string): string {
  return KB_DOC_GROUPS.find((group) => group.code === code)?.name ?? code
}

/**
 * 业务域选项 = 已知词表 + 传入的实际业务域。
 *
 * 引擎的 `biz_domain` 是**数据驱动**的（不再硬编码词表），前端词表可能与引擎不一致；
 * 若下拉里没有文档当前所在的域，浏览器会回退显示第一项——**保存时会把业务域悄悄改掉**。
 * 因此凡是与已有文档相关的地方，都要把该文档的域补进选项。
 */
export function kbDocDomainOptions(...current: string[]): Array<{ code: string; name: string }> {
  const options = KB_DOC_GROUPS.map((group) => ({ ...group }))
  for (const code of current) {
    if (code && !options.some((option) => option.code === code)) {
      options.push({ code, name: code })
    }
  }
  return options
}

/** 引擎错误响应体 */
interface EngineErrorBody {
  code?: string
  message?: string
}

/** 各状态码的默认文案（引擎返回 message 时以引擎为准） */
const STATUS_MESSAGES: Record<number, string> = {
  400: '请求参数不合法',
  401: '登录已过期，请重新登录',
  403: '无权访问该范围的知识库',
  404: '文档不存在或不可见',
  409: '文档状态已变化，操作未执行',
  413: '文件超过大小上限',
  415: '不支持的文件类型',
  429: '请求过于频繁，请稍后重试',
}

/**
 * 把引擎的错误响应翻译成可读错误。
 *
 * 引擎的错误语义各归其位（401 身份缺失 / 403 越权 / 404 不存在或不可见 /
 * 409 状态冲突 / 400 参数非法），后台要能据此区分不同的问题。
 */
async function readEngineError(response: Response, fallback: string): Promise<Error> {
  let body: EngineErrorBody = {}
  try {
    body = (await response.json()) as EngineErrorBody
  } catch {
    body = {}
  }
  return new Error(body.message || STATUS_MESSAGES[response.status] || fallback)
}

/** 管理面端点地址：按 docId 拼接 */
function adminUrl(docId: string, suffix = ''): string {
  return `${api.rag.adminBase}/${encodeURIComponent(docId)}${suffix}`
}

/**
 * 把后端时间字段格式化为展示文本（YYYY-MM-DD HH:mm:ss）。
 * 兼容毫秒/秒时间戳、ISO 字符串（如 2026-10-01T23:12:53）与已有格式化文本。
 */
function formatDateTime(value: unknown): string {
  if (value == null || value === '') return ''
  const n = Number(value)
  const date =
    Number.isFinite(n) && n > 0 && String(value).trim() === String(n)
      ? new Date(n < 1e12 ? n * 1000 : n)
      : new Date(String(value))
  if (!Number.isNaN(date.getTime())) {
    const pad = (part: number) => String(part).padStart(2, '0')
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  }
  return String(value)
}

function toStringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item))
  return []
}

function toStatus(value: unknown): KbDocStatus {
  const raw = String(value ?? '').toUpperCase()
  switch (raw) {
    case 'ACTIVE':
    case 'DELETED':
    case 'PENDING':
    case 'PARSING':
    case 'PARSE_FAILED':
      return raw
    default:
      return 'PENDING'
  }
}

function normalizeKbDoc(record: Record<string, unknown>): KbDoc {
  return {
    docId: String(record.docId ?? ''),
    title: String(record.title ?? ''),
    docType: String(record.docType ?? ''),
    bizDomain: String(record.bizDomain ?? ''),
    ownerDept: record.ownerDept ? String(record.ownerDept) : undefined,
    permissionTags: toStringArray(record.permissionTags),
    aclGroups: toStringArray(record.aclGroups),
    status: toStatus(record.status),
    statusReason: record.statusReason ? String(record.statusReason) : undefined,
    version: Number(record.version ?? 0),
    chunkCount: Number(record.chunkCount ?? 0),
    createdAt: formatDateTime(record.createdAt),
    updatedAt: formatDateTime(record.updatedAt),
  }
}

/* ==================== 入库（上传 / 抓取 / 文本） ==================== */

/**
 * 文件上传：multipart 表单，字段 `file` / `bizDomain` / `aclGroups`。
 *
 * 标题由服务端按文件名推导（引擎不接受标题字段）。
 */
export async function uploadFile(
  formData: FormData,
): Promise<KbDocActionResult> {
  const response = await authFetch(api.rag.upload, {
    method: 'POST',
    body: formData,
  })
  if (!response.ok) {
    throw await readEngineError(response, '文件上传失败')
  }
  return (await response.json()) as KbDocActionResult
}

export interface UploadUrlOptions {
  /** 业务域（必选） */
  bizDomain: string
  /** 文档标题（可空；为空时引擎取网页标题，再为空取 URL） */
  title?: string
  /** 归属部门 */
  ownerDept?: string
  /** 权限标签 */
  permissionTags?: string[]
  /** 授权组（不可为空：分片缺授权组会被拒绝入库） */
  aclGroups?: string[]
}

/** 网页链接入库 */
export async function uploadUrl(
  url: string,
  options: UploadUrlOptions,
): Promise<KbDocActionResult> {
  const response = await authFetch(api.rag.crawl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      url,
      bizDomain: options.bizDomain,
      title: options.title ?? null,
      ownerDept: options.ownerDept ?? null,
      permissionTags: options.permissionTags ?? [],
      aclGroups: options.aclGroups ?? [],
    }),
  })
  if (!response.ok) {
    throw await readEngineError(response, '网页链接入库失败')
  }
  return (await response.json()) as KbDocActionResult
}

export interface UploadTextOptions {
  /** 文档标题（必填） */
  title: string
  /** 正文（必填） */
  content: string
  /** 业务域（必选） */
  bizDomain: string
  /** 归属部门 */
  ownerDept?: string
  /** 权限标签 */
  permissionTags?: string[]
  /** 授权组（不可为空） */
  aclGroups?: string[]
}

/** 粘贴文本入库 */
export async function uploadText(
  options: UploadTextOptions,
): Promise<KbDocActionResult> {
  const response = await authFetch(api.rag.text, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: options.title,
      content: options.content,
      bizDomain: options.bizDomain,
      ownerDept: options.ownerDept ?? null,
      permissionTags: options.permissionTags ?? [],
      aclGroups: options.aclGroups ?? [],
    }),
  })
  if (!response.ok) {
    throw await readEngineError(response, '文本入库失败')
  }
  return (await response.json()) as KbDocActionResult
}

/** 管理面可见范围上下文（业务域 / 授权组 / 租户 / 权限标签） */
export interface AdminAclContext {
  tenantId: string | null
  bizDomains: string[]
  aclGroups: string[]
  permissionTags: string[]
}

/**
 * GET /rag/api/v1/admin/acl-context —— 调用方可见的业务域与授权组。
 *
 * 引擎的 `biz_domain` 是**数据驱动**的（由授权映射推导），前端自带词表会对不上：
 * 选出的域可能不在可见范围内（上传 403），编辑时甚至会把业务域悄悄改掉。
 * 因此下拉一律以本端点为准，失败时才回退到本地词表。
 */
export async function fetchAclContext(): Promise<AdminAclContext> {
  const response = await authFetch(api.rag.aclContext, { method: 'GET' })
  if (!response.ok) {
    throw await readEngineError(response, '读取可见范围失败')
  }
  const payload = (await response.json()) as {
    tenantId?: string | null
    bizDomains?: unknown
    aclGroups?: unknown
    permissionTags?: unknown
  }
  return {
    tenantId: payload.tenantId ?? null,
    bizDomains: toStringArray(payload.bizDomains),
    aclGroups: toStringArray(payload.aclGroups),
    permissionTags: toStringArray(payload.permissionTags),
  }
}

/* ==================== 管理面（列表 / 详情 / 写操作） ==================== */

export interface FetchKbDocListParams {
  page?: number
  pageSize?: number
  /** 标题关键字 */
  keyword?: string
  /** 业务域，空串表示全部 */
  bizDomain?: string
  /** 状态筛选，空表示全部（引擎默认排除已删除） */
  status?: KbDocStatus | ''
}

/** GET /rag/api/v1/admin/documents/page —— 文档分页列表 */
export async function fetchKbDocList(
  params: FetchKbDocListParams = {},
): Promise<KbDocListData> {
  const page = params.page ?? 1
  const pageSize = params.pageSize ?? app.kbDocListPageSize

  // 兼容相对路径（dev 走 Vite 代理）与完整 URL（prod 直连网关）两种形态
  const url = new URL(api.rag.docList, window.location.origin)
  url.searchParams.set('page', String(page))
  url.searchParams.set('size', String(pageSize))
  if (params.keyword) {
    url.searchParams.set('keyword', params.keyword)
  }
  if (params.bizDomain) {
    url.searchParams.set('bizDomain', params.bizDomain)
  }
  if (params.status) {
    url.searchParams.set('status', params.status)
  }

  const response = await authFetch(url.toString(), { method: 'GET' })
  if (!response.ok) {
    throw await readEngineError(response, '文档列表请求失败')
  }

  const payload = (await response.json()) as {
    total?: number
    page?: number
    size?: number
    items?: unknown[]
  }
  const items = (Array.isArray(payload.items) ? payload.items : []).map((item) =>
    normalizeKbDoc(item as Record<string, unknown>),
  )

  return {
    total: Number(payload.total ?? items.length),
    page: Number(payload.page ?? page),
    size: Number(payload.size ?? pageSize),
    items,
  }
}

/** GET /rag/api/v1/admin/documents/{docId} —— 文档详情（元数据 + 生效分片数） */
export async function fetchKbDocDetail(docId: string): Promise<KbDoc> {
  const response = await authFetch(adminUrl(docId), { method: 'GET' })
  if (!response.ok) {
    throw await readEngineError(response, '文档详情请求失败')
  }
  const payload = (await response.json()) as Record<string, unknown>
  return normalizeKbDoc(payload)
}

export interface UpdateKbDocParams {
  docId: string
  title: string
  bizDomain: string
  /** 归属部门（不传表示不修改） */
  ownerDept?: string
  /** 权限标签（不传表示不修改；传空数组表示清空） */
  permissionTags?: string[]
  /** 授权组（不传表示不修改；传空数组会被引擎拒绝——清空后分片无法参与权限过滤） */
  aclGroups?: string[]
}

/** PUT /rag/api/v1/admin/documents/{docId} —— 编辑文档元数据（推进版本并重新入库） */
export async function updateKbDoc(
  params: UpdateKbDocParams,
): Promise<KbDocActionResult> {
  const response = await authFetch(adminUrl(params.docId), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: params.title,
      bizDomain: params.bizDomain,
      ownerDept: params.ownerDept ?? null,
      permissionTags: params.permissionTags ?? null,
      aclGroups: params.aclGroups ?? null,
    }),
  })
  if (!response.ok) {
    throw await readEngineError(response, '文档更新失败')
  }
  return (await response.json()) as KbDocActionResult
}

/** DELETE /rag/api/v1/admin/documents/{docId} —— 软删文档 */
export async function deleteKbDoc(docId: string): Promise<KbDocActionResult> {
  const response = await authFetch(adminUrl(docId), { method: 'DELETE' })
  if (!response.ok) {
    throw await readEngineError(response, '文档删除失败')
  }
  return (await response.json()) as KbDocActionResult
}

/** POST /rag/api/v1/admin/documents/{docId}/restore —— 恢复已删除文档 */
export async function restoreKbDoc(docId: string): Promise<KbDocActionResult> {
  const response = await authFetch(adminUrl(docId, '/restore'), {
    method: 'POST',
  })
  if (!response.ok) {
    throw await readEngineError(response, '文档恢复失败')
  }
  return (await response.json()) as KbDocActionResult
}

/** POST /rag/api/v1/admin/documents/{docId}/reindex —— 重建索引（单文档粒度） */
export async function reindexKbDoc(docId: string): Promise<KbDocActionResult> {
  const response = await authFetch(adminUrl(docId, '/reindex'), {
    method: 'POST',
  })
  if (!response.ok) {
    throw await readEngineError(response, '重建索引失败')
  }
  return (await response.json()) as KbDocActionResult
}
