export interface User {
  id: string
  name: string
  mobile: string
  avatar?: string
  status?: 'online' | 'away' | 'offline'
}

export interface Message {
  id: string
  conversationId: string | null
  senderId: string
  content: string
  timestamp: string
}

export interface Conversation {
  id: string
  participantIds: string[]
  lastMessageId: string | null
  unread: number
}

export interface Session {
  sessionId: string
  status: string
  createTime: string
  lastActiveTime: string
  closeTime: string | null
  abstract: string
}

export interface SessionListData {
  total: number
  page: number
  pageSize: number
  records: Session[]
}

export interface SessionHistoryMessage {
  userContent: string | null
  agentContent: string | null
  createTime: string
}

export interface SessionHistoryData {
  sessionInfo: {
    sessionId: string
    status: string
    createTime: string
  }
  messageList: SessionHistoryMessage[]
}

/**
 * 文档状态（引擎权威源 `doc_info.status`）：
 * PENDING 待入库 / PARSING 解析中 / ACTIVE 生效 / DELETED 已软删 / PARSE_FAILED 解析失败。
 */
export type KbDocStatus =
  | 'PENDING'
  | 'PARSING'
  | 'ACTIVE'
  | 'DELETED'
  | 'PARSE_FAILED'

/** 知识库文档（引擎 `doc_info` 记录 + 生效分片数） */
export interface KbDoc {
  /** 全局唯一文档 ID（UUID），上传时由服务端生成、永久不变 */
  docId: string
  /** 文档标题 */
  title: string
  /** 文档类型（pdf / md / txt …） */
  docType: string
  /** 业务域，如 cardio_health */
  bizDomain: string
  /** 归属部门 */
  ownerDept?: string
  /** 权限标签（任一命中即可见） */
  permissionTags: string[]
  /** 授权组（组间 OR、组内 AND） */
  aclGroups: string[]
  /** 文档状态 */
  status: KbDocStatus
  /** 状态原因（如解析失败原因） */
  statusReason?: string
  /** 版本号（每次写操作 +1） */
  version: number
  /** 生效分片数 */
  chunkCount: number
  createdAt: string
  updatedAt: string
}

/** 知识库文档分页列表（GET /rag/api/v1/admin/documents/page 响应） */
export interface KbDocListData {
  total: number
  page: number
  size: number
  /** 文档记录列表 */
  items: KbDoc[]
}

/** 写操作受理结果（引擎统一返回 {docId, status, version}） */
export interface KbDocActionResult {
  docId: string
  status: string
  version: number
}
