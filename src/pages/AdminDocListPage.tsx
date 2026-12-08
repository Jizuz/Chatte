import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Plus,
  RotateCcw,
  Search,
} from 'lucide-react'
import {
  deleteKbDoc,
  fetchAclContext,
  fetchKbDocList,
  kbDocDomainOptions,
  kbDocGroupName,
  reindexKbDoc,
  restoreKbDoc,
  updateKbDoc,
} from '../api/knowledge'
import type { AdminAclContext } from '../api/knowledge'
import { UploadDocModal } from '../components/UploadDocModal'
import { app } from '../config'
import { useSessionReady } from '../hooks/useAuth'
import type { KbDoc, KbDocStatus } from '../types'

/** 业务域徽标配色（按业务域代码） */
const GROUP_BADGE_STYLES: Record<string, { background: string; color: string }> = {
  cardio_health: { background: '#fde3e0', color: '#9b3b2e' },
  resp_health: { background: '#dceafd', color: '#2b5aa6' },
  ped_health: { background: '#ffefd6', color: '#9a6316' },
  endo_health: { background: '#e8e2f7', color: '#5b3f9e' },
  women_health: { background: '#fbe2ef', color: '#a03a76' },
  common_living: { background: '#d7efe8', color: '#0a4f44' },
}

/** 状态筛选（空 = 全部，引擎默认排除已删除） */
const STATUS_OPTIONS: Array<{ value: KbDocStatus | ''; label: string }> = [
  { value: '', label: '全部（不含已删除）' },
  { value: 'ACTIVE', label: '生效' },
  { value: 'PENDING', label: '待入库' },
  { value: 'PARSING', label: '解析中' },
  { value: 'PARSE_FAILED', label: '解析失败' },
  { value: 'DELETED', label: '已删除' },
]

/** 状态展示文案 */
const STATUS_LABELS: Record<KbDocStatus, string> = {
  ACTIVE: '生效',
  PENDING: '待入库',
  PARSING: '解析中',
  PARSE_FAILED: '解析失败',
  DELETED: '已删除',
}

/** UUID 缩略展示：8f3a…c21e */
function shortDocId(docId: string): string {
  if (!docId) return '-'
  if (docId.length <= 12) return docId
  return `${docId.slice(0, 4)}…${docId.slice(-4)}`
}

/** 逗号分隔的授权组输入 → 数组 */
function parseGroups(input: string): string[] {
  return input
    .split(/[,，\s]+/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
}

type Banner = { type: 'success' | 'error'; text: string } | null

interface DocActionTarget {
  doc: KbDoc
  action: 'delete' | 'restore'
}

/**
 * 知识库管理后台：
 * 权威源文档列表页 —— 全部变更的操作入口，页面只写权威源库，
 * 索引变更由 MQ 异步驱动。
 *
 * 接口为 **HolaRAG 引擎**的管理面（`/rag/api/v1/admin/documents/*`，经 DubheHub 网关）：
 * 列表与详情按可见范围收窄，写操作需 `kb:{业务域}:write` 授权，
 * 每次写操作都会留痕到审计表。
 */
export function AdminDocListPage() {
  const navigate = useNavigate()
  /**
   * 会话就绪前不取数：access 令牌只驻内存，页面刷新后要先用 refresh 静默恢复；
   * 提前取数必然 401，还会把一次性 refresh 令牌用废（续期失败 → 被登出）。
   */
  const sessionReady = useSessionReady()

  const [records, setRecords] = useState<KbDoc[]>([])
  /**
   * 调用方可见的业务域与授权组（来自引擎）。
   * 引擎的域是数据驱动的，本地词表只是兜底——取不到时回退，不阻塞列表。
   */
  const [aclContext, setAclContext] = useState<AdminAclContext | null>(null)
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [banner, setBanner] = useState<Banner>(null)

  const [keywordInput, setKeywordInput] = useState('')
  const [keyword, setKeyword] = useState('')
  const [bizDomain, setBizDomain] = useState('')
  const [status, setStatus] = useState<KbDocStatus | ''>('')

  const [uploadOpen, setUploadOpen] = useState(false)

  const [viewDoc, setViewDoc] = useState<KbDoc | null>(null)

  const [editing, setEditing] = useState<KbDoc | null>(null)
  const [editTitle, setEditTitle] = useState('')
  const [editDomain, setEditDomain] = useState('')
  const [editGroups, setEditGroups] = useState('')
  const [editSaving, setEditSaving] = useState(false)

  const [confirmTarget, setConfirmTarget] = useState<DocActionTarget | null>(null)
  const [confirmBusy, setConfirmBusy] = useState(false)

  const totalPages = Math.max(1, Math.ceil(total / app.kbDocListPageSize))

  /** 筛选用的业务域选项：引擎可见域 + 当前列表里出现过的域 + 本地兜底词表 */
  const domainOptions = kbDocDomainOptions(
    ...(aclContext?.bizDomains ?? []),
    ...records.map((doc) => doc.bizDomain),
  )

  /** 可用的授权组（引擎可见的授权组；取不到时为空 → 编辑弹窗退回自由输入） */
  const groupOptions = aclContext?.aclGroups ?? []

  const loadList = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const data = await fetchKbDocList({ page, keyword, bizDomain, status })
      setRecords(data.items)
      setTotal(data.total)
    } catch (err) {
      setRecords([])
      setTotal(0)
      setLoadError(err instanceof Error ? err.message : '文档列表请求失败')
    } finally {
      setLoading(false)
    }
  }, [page, keyword, bizDomain, status])

  useEffect(() => {
    if (!sessionReady) return
    void loadList()
  }, [sessionReady, loadList])

  /** 可见范围上下文：与列表并行加载，失败不阻塞（回退本地词表） */
  useEffect(() => {
    if (!sessionReady) return
    void fetchAclContext()
      .then(setAclContext)
      .catch(() => setAclContext(null))
  }, [sessionReady])

  /** 提示条自动消失 */
  useEffect(() => {
    if (!banner) return
    const timer = window.setTimeout(() => setBanner(null), 5000)
    return () => window.clearTimeout(timer)
  }, [banner])

  /** 变更筛选条件时重置回第一页 */
  const changeFilter = (apply: () => void) => {
    apply()
    setPage(1)
  }

  const openEdit = (doc: KbDoc) => {
    setEditing(doc)
    setEditTitle(doc.title)
    setEditDomain(doc.bizDomain)
    setEditGroups(doc.aclGroups.join(', '))
  }

  const handleSaveEdit = async () => {
    if (!editing) return
    if (!editTitle.trim()) {
      setBanner({ type: 'error', text: '文档标题不能为空' })
      return
    }
    if (!editDomain) {
      setBanner({ type: 'error', text: '请选择业务域' })
      return
    }
    const groups = parseGroups(editGroups)
    if (groups.length === 0) {
      setBanner({
        type: 'error',
        text: '授权组不能为空（清空授权组会让分片无法参与权限过滤，引擎会拒绝）',
      })
      return
    }
    setEditSaving(true)
    try {
      await updateKbDoc({
        docId: editing.docId,
        title: editTitle.trim(),
        bizDomain: editDomain,
        aclGroups: groups,
      })
      setBanner({
        type: 'success',
        text: `文档「${editTitle.trim()}」已更新（版本 +1），系统将重新入库并刷新索引`,
      })
      setEditing(null)
      await loadList()
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : '更新失败，请稍后重试',
      })
    } finally {
      setEditSaving(false)
    }
  }

  const handleConfirmAction = async () => {
    if (!confirmTarget) return
    setConfirmBusy(true)
    try {
      if (confirmTarget.action === 'delete') {
        await deleteKbDoc(confirmTarget.doc.docId)
        setBanner({
          type: 'success',
          text: `文档「${confirmTarget.doc.title}」已软删除，索引将异步清理，可在「已删除」状态下恢复`,
        })
      } else {
        await restoreKbDoc(confirmTarget.doc.docId)
        setBanner({
          type: 'success',
          text: `文档「${confirmTarget.doc.title}」已恢复，系统将重新入库并重建索引`,
        })
      }
      setConfirmTarget(null)
      await loadList()
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : '操作失败，请稍后重试',
      })
    } finally {
      setConfirmBusy(false)
    }
  }

  const handleReindex = async (doc: KbDoc) => {
    try {
      await reindexKbDoc(doc.docId)
      setBanner({
        type: 'success',
        text: `文档「${doc.title}」已提交重建索引，完成后分片数会刷新`,
      })
      await loadList()
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : '重建索引失败，请稍后重试',
      })
    }
  }

  const handleUploaded = (message: string) => {
    setBanner({ type: 'success', text: message })
    if (page === 1) {
      void loadList()
    } else {
      setPage(1)
    }
  }

  return (
    <div className="admin-page">
      <button type="button" className="back-btn admin-back" onClick={() => navigate(-1)}>
        <ArrowLeft size={18} />
      </button>

      <div className="admin-toolbar">
        <div className="admin-search">
          <Search size={15} />
          <input
            type="text"
            placeholder="搜索标题（回车搜索）"
            value={keywordInput}
            onChange={(e) => setKeywordInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                changeFilter(() => setKeyword(keywordInput.trim()))
              }
            }}
          />
        </div>
        <select
          className="admin-select"
          value={bizDomain}
          onChange={(e) => changeFilter(() => setBizDomain(e.target.value))}
        >
          <option value="">全部业务域</option>
          {domainOptions.map((group) => (
            <option key={group.code} value={group.code}>
              {group.name}
            </option>
          ))}
        </select>
        <select
          className="admin-select"
          value={status}
          onChange={(e) =>
            changeFilter(() =>
              setStatus(e.target.value === '' ? '' : (e.target.value as KbDocStatus)),
            )
          }
        >
          {STATUS_OPTIONS.map((option) => (
            <option key={String(option.value)} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <div className="admin-toolbar-spacer" />
        <button type="button" className="btn btn-primary" onClick={() => setUploadOpen(true)}>
          <Plus size={16} />
          上传文档
        </button>
      </div>

      <div className="admin-card">
        {banner && (
          <div className={`message ${banner.type === 'success' ? 'message-success' : 'message-error'}`}>
            {banner.text}
          </div>
        )}
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>文档 ID</th>
                <th>标题</th>
                <th>业务域</th>
                <th>分片数</th>
                <th>状态</th>
                <th>更新时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {!sessionReady ? (
                <tr>
                  <td colSpan={7} className="admin-skeleton-cell">
                    <span className="skeleton" style={{ height: 12, width: '52%' }} />
                  </td>
                </tr>
              ) : loading ? (
                <>
                  {[0, 1, 2, 3, 4].map((i) => (
                    <tr key={i}>
                      <td colSpan={7} className="admin-skeleton-cell">
                        <span className="skeleton" style={{ height: 12, width: `${82 - i * 9}%` }} />
                      </td>
                    </tr>
                  ))}
                </>
              ) : loadError ? (
                <tr>
                  <td colSpan={7} className="admin-empty">
                    {loadError}
                    <button type="button" className="table-action" onClick={() => void loadList()}>
                      重试
                    </button>
                  </td>
                </tr>
              ) : records.length === 0 ? (
                <tr>
                  <td colSpan={7} className="admin-empty">
                    暂无文档，点击右上角「上传文档」新增
                  </td>
                </tr>
              ) : (
                records.map((doc) => {
                  const badge =
                    GROUP_BADGE_STYLES[doc.bizDomain] ?? {
                      background: '#eef1ec',
                      color: 'var(--ink-muted)',
                    }
                  const statusClass =
                    doc.status === 'ACTIVE'
                      ? 'status-active'
                      : doc.status === 'DELETED'
                        ? 'status-deleted'
                        : 'status-pending'
                  return (
                    <tr key={doc.docId}>
                      <td className="doc-id-cell" title={doc.docId}>
                        {shortDocId(doc.docId)}
                      </td>
                      <td className="doc-title-cell" title={doc.title}>
                        {doc.title}
                      </td>
                      <td>
                        <span className="group-badge" style={badge}>
                          {kbDocGroupName(doc.bizDomain)}
                        </span>
                      </td>
                      <td>{doc.chunkCount}</td>
                      <td>
                        <span className={`status-badge ${statusClass}`}>
                          {STATUS_LABELS[doc.status]}
                        </span>
                      </td>
                      <td className="doc-time-cell">{doc.updatedAt || '-'}</td>
                      <td className="doc-action-cell">
                        <button type="button" className="table-action" onClick={() => setViewDoc(doc)}>
                          查看
                        </button>
                        {doc.status !== 'DELETED' ? (
                          <>
                            <button type="button" className="table-action" onClick={() => openEdit(doc)}>
                              编辑
                            </button>
                            <button
                              type="button"
                              className="table-action"
                              onClick={() => void handleReindex(doc)}
                            >
                              重建索引
                            </button>
                            <button
                              type="button"
                              className="table-action danger"
                              onClick={() => setConfirmTarget({ doc, action: 'delete' })}
                            >
                              删除
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="table-action"
                            onClick={() => setConfirmTarget({ doc, action: 'restore' })}
                          >
                            <RotateCcw size={12} />
                            恢复
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="admin-tip">
          操作提示：管理面已迁到 RAG 引擎（经统一网关），所有写操作需知识库写授权并留痕到审计表；
          列表与详情只返回调用方可见范围内的文档。编辑 / 删除 / 恢复 / 重建索引都是「版本 +1 +
          事务消息」，索引与向量由 MQ 异步刷新；删除为软删除，可在「已删除」状态下恢复。
        </div>

        <div className="admin-pagination">
          <span>
            共 {total} 条记录 · 第 {Math.min(page, totalPages)}/{totalPages} 页
          </span>
          <div className="admin-pagination-btns">
            <button
              type="button"
              className="admin-page-btn"
              disabled={page <= 1 || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              aria-label="上一页"
            >
              <ChevronLeft size={16} />
            </button>
            <button
              type="button"
              className="admin-page-btn"
              disabled={page >= totalPages || loading}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              aria-label="下一页"
            >
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
      </div>

      <UploadDocModal
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        onUploaded={handleUploaded}
        bizDomains={aclContext?.bizDomains ?? []}
        aclGroups={groupOptions}
      />

      {viewDoc && (
        <div className="modal-overlay" onClick={() => setViewDoc(null)}>
          <div className="modal-content doc-detail-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>文档详情</h3>
              <button className="modal-close" onClick={() => setViewDoc(null)}>×</button>
            </div>
            <div className="modal-body">
              <dl className="doc-detail-grid">
                <dt>文档 ID</dt>
                <dd title={viewDoc.docId}>{viewDoc.docId}</dd>
                <dt>标题</dt>
                <dd>{viewDoc.title}</dd>
                <dt>业务域</dt>
                <dd>
                  {kbDocGroupName(viewDoc.bizDomain)}（{viewDoc.bizDomain}）
                </dd>
                <dt>文档类型</dt>
                <dd>{viewDoc.docType || '-'}</dd>
                <dt>归属部门</dt>
                <dd>{viewDoc.ownerDept || '-'}</dd>
                <dt>权限标签</dt>
                <dd>{viewDoc.permissionTags.join('、') || '-'}</dd>
                <dt>授权组</dt>
                <dd>{viewDoc.aclGroups.join('、') || '-'}</dd>
                <dt>分片数</dt>
                <dd>{viewDoc.chunkCount}</dd>
                <dt>状态</dt>
                <dd>
                  {STATUS_LABELS[viewDoc.status]}
                  {viewDoc.statusReason ? `（${viewDoc.statusReason}）` : ''}
                </dd>
                <dt>版本</dt>
                <dd>{viewDoc.version}</dd>
                <dt>创建时间</dt>
                <dd>{viewDoc.createdAt || '-'}</dd>
                <dt>更新时间</dt>
                <dd>{viewDoc.updatedAt || '-'}</dd>
              </dl>
            </div>
          </div>
        </div>
      )}

      {editing && (
        <div className="modal-overlay" onClick={() => setEditing(null)}>
          <div className="modal-content edit-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>编辑文档</h3>
              <button className="modal-close" onClick={() => setEditing(null)}>×</button>
            </div>
            <div className="modal-body">
              <div className="edit-form">
                <div className="edit-field">
                  <label htmlFor="edit-title">文档标题</label>
                  <input
                    id="edit-title"
                    className="upload-input"
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                  />
                </div>
                <div className="edit-field">
                  <label htmlFor="edit-group">业务域</label>
                  <select
                    id="edit-group"
                    className="upload-select"
                    value={editDomain}
                    onChange={(e) => setEditDomain(e.target.value)}
                  >
                    {kbDocDomainOptions(editing.bizDomain, ...domainOptions.map((d) => d.code)).map((group) => (
                      <option key={group.code} value={group.code}>
                        {group.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="edit-field">
                  <label htmlFor="edit-groups">授权组（多个用逗号分隔）</label>
                  <input
                    id="edit-groups"
                    className="upload-input"
                    list="acl-group-options"
                    value={editGroups}
                    onChange={(e) => setEditGroups(e.target.value)}
                  />
                  <datalist id="acl-group-options">
                    {groupOptions.map((group) => (
                      <option key={group} value={group} />
                    ))}
                  </datalist>
                  <span className="field-hint">
                    可见授权组：
                    {groupOptions.length > 0 ? groupOptions.join('、') : '（未取到，请手动填写）'}
                    ；保存后推进版本并重新入库，正文内容需重新上传才能变更
                  </span>
                </div>
                <div className="confirm-actions">
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => setEditing(null)}
                    disabled={editSaving}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void handleSaveEdit()}
                    disabled={editSaving}
                  >
                    {editSaving ? '保存中…' : '保存修改'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {confirmTarget && (
        <div className="modal-overlay" onClick={() => !confirmBusy && setConfirmTarget(null)}>
          <div className="modal-content confirm-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>{confirmTarget.action === 'delete' ? '删除文档' : '恢复文档'}</h3>
              <button className="modal-close" onClick={() => setConfirmTarget(null)}>×</button>
            </div>
            <div className="modal-body">
              <p className="confirm-text">
                {confirmTarget.action === 'delete'
                  ? `确认删除文档「${confirmTarget.doc.title}」？删除为软删除，索引将异步清理，之后可在「已删除」状态下恢复。`
                  : `确认恢复文档「${confirmTarget.doc.title}」？恢复后系统将重新入库并重建索引。`}
              </p>
              <div className="confirm-actions">
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => setConfirmTarget(null)}
                  disabled={confirmBusy}
                >
                  取消
                </button>
                <button
                  type="button"
                  className={confirmTarget.action === 'delete' ? 'btn btn-danger' : 'btn btn-primary'}
                  onClick={() => void handleConfirmAction()}
                  disabled={confirmBusy}
                >
                  {confirmBusy
                    ? '处理中…'
                    : confirmTarget.action === 'delete'
                      ? '确认删除'
                      : '确认恢复'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
