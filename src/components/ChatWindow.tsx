import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { ArrowUp, HeartPulse } from 'lucide-react'
import type { Message, User } from '../types'

interface ChatWindowProps {
  peer: User | null
  messages: Message[]
  currentUserId?: string
  locked: boolean
  sending?: boolean
  loadingHistory?: boolean
  sessionClosed?: boolean
  onSend: (content: string) => void | Promise<void>
}

/** 输入框自适应高度上限 */
const MAX_INPUT_HEIGHT = 168

function formatMessageTime(iso: string) {
  return new Date(iso).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** 「对方正在回复」三点动画 */
function TypingIndicator() {
  return (
    <span className="typing-dots" role="status" aria-label="对方正在回复">
      <i />
      <i />
      <i />
    </span>
  )
}

export function ChatWindow({
  peer,
  messages,
  currentUserId,
  locked,
  sending = false,
  loadingHistory = false,
  sessionClosed = false,
  onSend,
}: ChatWindowProps) {
  const [draft, setDraft] = useState('')
  const bottomRef = useRef<HTMLDivElement>(null)
  const scrollerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  /** 用户是否贴在底部：贴底才自动滚动，避免打断回看历史 */
  const stickToBottomRef = useRef(true)

  const inputLocked = locked || sending || loadingHistory || sessionClosed

  // 输入框随内容自适应高度
  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, MAX_INPUT_HEIGHT)}px`
  }, [draft])

  useEffect(() => {
    if (!stickToBottomRef.current) return
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages, peer?.id, sending])

  const handleScroll = () => {
    const el = scrollerRef.current
    if (!el) return
    stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120
  }

  const send = async () => {
    const text = draft.trim()
    if (!text || inputLocked) return
    setDraft('')
    stickToBottomRef.current = true
    await onSend(text)
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    await send()
  }

  /** Enter 发送 · Shift+Enter 换行（中文输入法组词期间的 Enter 不触发发送） */
  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
    e.preventDefault()
    void send()
  }

  if (!peer) {
    return (
      <section className="chat-window empty">
        <div className="empty-state">
          <span className="empty-mark" aria-hidden="true">
            <HeartPulse size={26} strokeWidth={1.8} />
          </span>
          <p>{locked ? '请先登录后开始问诊' : '选择左侧会话开始问诊'}</p>
        </div>
      </section>
    )
  }

  return (
    <section className="chat-window">
      <div className="chat-toolbar">
        <span className="avatar">{peer.avatar}</span>
        <div>
          <h2>{peer.name}</h2>
          <p className="peer-status">
            {peer.status === 'online' ? '在线' : peer.status === 'away' ? '离开' : '离线'}
          </p>
        </div>
      </div>

      <div className="message-scroller" ref={scrollerRef} onScroll={handleScroll}>
        {messages.map((m) => {
          const mine = currentUserId != null && m.senderId === currentUserId
          // 流式回复尚未收到任何内容时，显示「正在回复」占位
          const isPendingReply = !mine && sending && !m.content
          return (
            <div key={m.id} className={`message ${mine ? 'is-mine' : 'is-theirs'}`}>
              <div className={`bubble ${isPendingReply ? 'is-typing' : ''}`}>
                {isPendingReply ? <TypingIndicator /> : <p>{m.content}</p>}
                <time>{formatMessageTime(m.timestamp)}</time>
              </div>
            </div>
          )
        })}
        {(() => {
          // 流式气泡（对方消息）已存在时不再重复显示底部占位
          const lastMessage = messages[messages.length - 1]
          const hasStreamingBubble =
            lastMessage != null && currentUserId != null && lastMessage.senderId !== currentUserId
          if (!sending || hasStreamingBubble) return null
          return (
            <div className="message is-theirs">
              <div className="bubble is-typing">
                <TypingIndicator />
              </div>
            </div>
          )
        })()}
        <div ref={bottomRef} />
      </div>

      <form className="composer" onSubmit={handleSubmit}>
        <textarea
          ref={inputRef}
          rows={1}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={
            locked
              ? '请先登录后再发送消息'
              : loadingHistory
                ? '正在加载历史消息…'
                : sessionClosed
                  ? '此会话已结束，无法发送消息'
                  : sending
                    ? '等待对方回复…'
                    : '描述你的症状或疑问，AI 将为你解答…'
          }
          disabled={inputLocked}
          aria-label="消息内容"
        />
        {inputLocked ? null : (
          <span className="composer-hint">
            <kbd>Enter</kbd> 发送 · <kbd>Shift</kbd>+<kbd>Enter</kbd> 换行
          </span>
        )}
        <button
          type="submit"
          className="btn btn-primary send-btn"
          disabled={inputLocked || !draft.trim()}
          aria-label="发送"
        >
          <ArrowUp size={19} strokeWidth={2.4} />
        </button>
      </form>
    </section>
  )
}
