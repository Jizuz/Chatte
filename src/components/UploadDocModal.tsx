import { useRef, useState } from 'react'
import { FileText, Upload } from 'lucide-react'
import {
  KB_DOC_ALLOWED_EXTENSIONS,
  KB_DOC_DEFAULT_ACL_GROUP,
  KB_DOC_MAX_FILE_SIZE,
  kbDocDomainOptions,
  uploadFile,
  uploadUrl,
} from '../api/knowledge'

interface UploadDocModalProps {
  open: boolean
  onClose: () => void
  /** 上传成功后回调（用于刷新列表与提示） */
  onUploaded: (message: string) => void
  /** 调用方可见的业务域（来自引擎；为空则退回本地词表） */
  bizDomains?: string[]
  /** 调用方可见的授权组（来自引擎；为空则要求手工填写） */
  aclGroups?: string[]
}

function isAllowedFile(file: File): boolean {
  const lower = file.name.toLowerCase()
  return KB_DOC_ALLOWED_EXTENSIONS.some((ext) => lower.endsWith(ext))
}

function formatFileSize(size: number): string {
  if (size >= 1024 * 1024) {
    return `${(size / 1024 / 1024).toFixed(1)} MB`
  }
  return `${Math.max(1, Math.round(size / 1024))} KB`
}

/** 把逗号分隔的授权组输入拆成数组（去空白、去空项） */
function parseGroups(input: string): string[] {
  return input
    .split(/[,，\s]+/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
}

/**
 * 上传文档弹窗：
 * 业务域（决定检索过滤范围）与授权组（决定分片可见性）都是必填——
 * 引擎在入库时校验授权组，缺授权组的分片会被拒绝入库（表现为「上传成功但搜不到」）。
 * 文件上传的标题由服务端按文件名推导；网页链接的标题可显式指定。
 */
export function UploadDocModal({
  open,
  onClose,
  onUploaded,
  bizDomains = [],
  aclGroups = [],
}: UploadDocModalProps) {
  const [uploadType, setUploadType] = useState<'file' | 'url'>('file')
  const [file, setFile] = useState<File | null>(null)
  const [url, setUrl] = useState('')
  const [bizDomain, setBizDomain] = useState('')
  const [aclGroupText, setAclGroupText] = useState(KB_DOC_DEFAULT_ACL_GROUP)
  const [title, setTitle] = useState('')
  const [dragging, setDragging] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  if (!open) return null

  const takeFile = (next: File | undefined | null) => {
    if (!next) return
    if (!isAllowedFile(next)) {
      setError('仅支持 PDF / Word / TXT / Markdown 文件')
      return
    }
    if (next.size > KB_DOC_MAX_FILE_SIZE) {
      setError('文件大小不能超过 20MB')
      return
    }
    setError(null)
    setFile(next)
  }

  const reset = () => {
    setUploadType('file')
    setFile(null)
    setUrl('')
    setBizDomain('')
    setAclGroupText(KB_DOC_DEFAULT_ACL_GROUP)
    setTitle('')
    setDragging(false)
    setSubmitting(false)
    setError(null)
  }

  const handleClose = () => {
    reset()
    onClose()
  }

  const handleSubmit = async () => {
    if (!bizDomain) {
      setError('请选择业务域（必选，业务域决定检索过滤范围）')
      return
    }
    const groups = parseGroups(aclGroupText)
    if (groups.length === 0) {
      setError('请填写授权组（必选：缺授权组的分片会被引擎拒绝入库）')
      return
    }
    if (uploadType === 'file' && !file) {
      setError('请选择要上传的文件')
      return
    }
    if (uploadType === 'url' && !url.trim()) {
      setError('请输入网页链接')
      return
    }
    const finalTitle = title.trim()
    if (uploadType === 'url' && !finalTitle) {
      setError('请输入文档标题')
      return
    }

    setSubmitting(true)
    setError(null)
    try {
      if (uploadType === 'file' && file) {
        const formData = new FormData()
        formData.append('file', file)
        formData.append('bizDomain', bizDomain)
        // 授权组按重复字段提交（引擎按 List<String> 接收，逗号分隔会被当成一个整体）
        groups.forEach((group) => formData.append('aclGroups', group))
        await uploadFile(formData)
      } else {
        await uploadUrl(url.trim(), {
          bizDomain,
          title: finalTitle,
          aclGroups: groups,
        })
      }
      onUploaded('已受理：服务端异步解析与切分，完成后可在列表中看到生效分片数')
      handleClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : '上传失败，请稍后重试')
    } finally {
      setSubmitting(false)
    }
  }

  const uploadDisabled =
    submitting ||
    !bizDomain ||
    parseGroups(aclGroupText).length === 0 ||
    (uploadType === 'file' ? !file : !url.trim())

  return (
    <div className="modal-overlay" onClick={handleClose}>
      <div className="modal-content upload-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>上传文档</h3>
          <button className="modal-close" onClick={handleClose}>×</button>
        </div>

        <div className="modal-body">
          <div className="upload-tabs">
            <button
              type="button"
              className={uploadType === 'file' ? 'upload-tab active' : 'upload-tab'}
              onClick={() => {
                setUploadType('file')
                setError(null)
              }}
            >
              文件上传
            </button>
            <button
              type="button"
              className={uploadType === 'url' ? 'upload-tab active' : 'upload-tab'}
              onClick={() => {
                setUploadType('url')
                setError(null)
              }}
            >
              网页链接
            </button>
          </div>

          <div className="upload-section">
            <span className="upload-section-no">1</span>
            <div className="upload-section-body">
              {uploadType === 'file' ? (
                <>
                  <div
                    className={dragging ? 'upload-dropzone dragging' : 'upload-dropzone'}
                    onClick={() => fileInputRef.current?.click()}
                    onDragOver={(e) => {
                      e.preventDefault()
                      setDragging(true)
                    }}
                    onDragLeave={() => setDragging(false)}
                    onDrop={(e) => {
                      e.preventDefault()
                      setDragging(false)
                      takeFile(e.dataTransfer.files?.[0])
                    }}
                  >
                    <div className="upload-dropzone-main">
                      <Upload size={18} />
                      点击选择或拖拽文件
                    </div>
                    <div className="upload-dropzone-hint">
                      支持 PDF / Word / TXT / Markdown，单文件 ≤ 20MB
                    </div>
                  </div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept={KB_DOC_ALLOWED_EXTENSIONS.join(',')}
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      takeFile(e.target.files?.[0])
                      e.target.value = ''
                    }}
                  />
                  {file && (
                    <div className="upload-selected">
                      <FileText size={16} />
                      <span className="upload-selected-name">
                        {file.name}（{formatFileSize(file.size)}）
                      </span>
                      <button
                        type="button"
                        className="upload-selected-remove"
                        onClick={() => setFile(null)}
                        aria-label="移除文件"
                      >
                        ×
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <input
                  className="upload-input"
                  type="url"
                  placeholder="请输入网页链接"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                />
              )}
            </div>
          </div>

          <div className="upload-section">
            <span className="upload-section-no">2</span>
            <div className="upload-section-body">
              <span className="upload-section-label">选择业务域（必选）</span>
              <select
                className="upload-select"
                value={bizDomain}
                onChange={(e) => setBizDomain(e.target.value)}
              >
                <option value="">请选择业务域</option>
                {kbDocDomainOptions(...bizDomains).map((group) => (
                  <option key={group.code} value={group.code}>
                    {group.name}
                  </option>
                ))}
              </select>
              <span className="field-hint">业务域决定检索过滤范围，不可为空</span>
            </div>
          </div>

          <div className="upload-section">
            <span className="upload-section-no">3</span>
            <div className="upload-section-body">
              <span className="upload-section-label">授权组（必选，多个用逗号分隔）</span>
              <input
                className="upload-input"
                type="text"
                list="upload-acl-group-options"
                placeholder="如 g_cardio_admin"
                value={aclGroupText}
                onChange={(e) => setAclGroupText(e.target.value)}
              />
              <datalist id="upload-acl-group-options">
                {aclGroups.map((group) => (
                  <option key={group} value={group} />
                ))}
              </datalist>
              <span className="field-hint">
                授权组决定分片可见性；缺授权组的分片会被引擎拒绝入库（上传成功但搜不到）。
                可见授权组：
                {aclGroups.length > 0 ? aclGroups.join('、') : '（未取到，请手动填写）'}
              </span>
            </div>
          </div>

          <div className="upload-section">
            <span className="upload-section-no">4</span>
            <div className="upload-section-body">
              <span className="upload-section-label">文档标题</span>
              {uploadType === 'file' ? (
                <span className="field-hint">
                  文件上传的标题由服务端按文件名推导，无需填写
                </span>
              ) : (
                <input
                  className="upload-input"
                  type="text"
                  placeholder="请输入文档标题"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              )}
            </div>
          </div>

          <div className="upload-section">
            <span className="upload-section-no">5</span>
            <div className="upload-section-body">
              <span className="upload-section-label">自动处理</span>
              <ul className="upload-auto-list">
                <li>服务端生成 UUID 作为 doc_id</li>
                <li>长文档自动分块，解析与切分异步完成</li>
              </ul>
            </div>
          </div>

          {error && <div className="message message-error">{error}</div>}

          <div className="upload-footer">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={handleClose}
              disabled={submitting}
            >
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void handleSubmit()}
              disabled={uploadDisabled}
            >
              {submitting ? '上传中…' : '确认上传'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
