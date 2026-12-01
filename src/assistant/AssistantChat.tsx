import { createContext, useContext, useEffect, useRef, useState, type FormEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { askAssistant, type Account, type AssistantSource } from '../auth/api'
import DocumentPreview from './DocumentPreview'
import ReportLaunch from '../reports/ReportLaunch'
import { useAuth } from '../auth/AuthContext'

type ChatLine = {
  id: string
  role: 'user' | 'assistant'
  text: string
  sources?: AssistantSource[]
  plot?: { number: string; lat: number; lng: number } | null
}

export type ParcelFocus = { number: string; lat: number; lng: number; token: number }

type ChatValue = {
  lines: ChatLine[]
  pending: boolean
  focus: ParcelFocus | null
  send: (text: string) => Promise<void>
  showOnMap: (plot: { number: string; lat: number; lng: number }) => void
}

const ChatContext = createContext<ChatValue | null>(null)

function useChat(): ChatValue {
  const value = useContext(ChatContext)
  if (!value) throw new Error('диалог ассистента не подключён')
  return value
}

export function useParcelFocus(): ParcelFocus | null {
  return useContext(ChatContext)?.focus ?? null
}

const chatLimit = 40

function chatStorageKey(accountId: number | undefined): string {
  return accountId ? `norilsk-assistant-chat:${accountId}` : 'norilsk-assistant-chat:guest'
}

function readChatLines(key: string): ChatLine[] {
  try {
    const raw = sessionStorage.getItem(key)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap(readChatLine).slice(-chatLimit)
  } catch {
    return []
  }
}

function readChatLine(value: unknown): ChatLine[] {
  if (!value || typeof value !== 'object') return []
  const row = value as { id?: unknown; role?: unknown; text?: unknown; sources?: unknown; plot?: unknown }
  if (typeof row.id !== 'string' || (row.role !== 'user' && row.role !== 'assistant') || typeof row.text !== 'string') return []
  const line: ChatLine = { id: row.id, role: row.role, text: row.text }
  const sources = readStoredSources(row.sources)
  if (sources.length > 0) line.sources = sources
  const plot = readStoredPlot(row.plot)
  if (plot) line.plot = plot
  return [line]
}

function readStoredSources(value: unknown): AssistantSource[] {
  if (!Array.isArray(value)) return []
  const sources: AssistantSource[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const row = item as { id?: unknown; title?: unknown; kind?: unknown }
    if (typeof row.id !== 'number' || typeof row.title !== 'string' || row.title.trim() === '') continue
    sources.push({ id: row.id, title: row.title, kind: typeof row.kind === 'string' ? row.kind : '' })
  }
  return sources
}

function readStoredPlot(value: unknown): ChatLine['plot'] {
  if (!value || typeof value !== 'object') return undefined
  const row = value as { number?: unknown; lat?: unknown; lng?: unknown }
  if (typeof row.number !== 'string' || row.number === '') return undefined
  if (typeof row.lat !== 'number' || typeof row.lng !== 'number') return undefined
  if (!Number.isFinite(row.lat) || !Number.isFinite(row.lng)) return undefined
  return { number: row.number, lat: row.lat, lng: row.lng }
}

function writeChatLines(key: string, lines: ChatLine[]) {
  try {
    sessionStorage.setItem(key, JSON.stringify(lines.slice(-chatLimit)))
  } catch {
    // Вкладка не приняла запись. Диалог всё равно остаётся на экране.
  }
}

export function AssistantProvider({ children }: { children: ReactNode }) {
  const auth = useAuth()
  const linesKey = useRef('')
  const [lines, setLines] = useState<ChatLine[]>([])
  const [pending, setPending] = useState(false)
  const [focus, setFocus] = useState<ParcelFocus | null>(null)

  useEffect(() => {
    if (!auth.ready) return
    const key = chatStorageKey(auth.account?.id)
    linesKey.current = key
    setLines(readChatLines(key))
    setPending(false)
  }, [auth.ready, auth.account?.id])

  const remember = (next: ChatLine[] | ((current: ChatLine[]) => ChatLine[])) => {
    setLines((current) => {
      const resolved = typeof next === 'function' ? next(current) : next
      const trimmed = resolved.slice(-chatLimit)
      if (linesKey.current) writeChatLines(linesKey.current, trimmed)
      return trimmed
    })
  }

  const send = async (text: string) => {
    const message = text.trim()
    if (!message || pending) return
    remember((current) => [...current, { id: crypto.randomUUID(), role: 'user', text: message }])
    setPending(true)
    try {
      const reply = await askAssistant(message)
      remember((current) => [...current, { id: crypto.randomUUID(), role: 'assistant', text: reply.answer, sources: reply.sources, plot: reply.plot }])
    } catch (error) {
      const note = error instanceof Error ? error.message : 'Модель не ответила'
      remember((current) => [...current, { id: crypto.randomUUID(), role: 'assistant', text: note }])
    } finally {
      setPending(false)
    }
  }

  const showOnMap = (plot: { number: string; lat: number; lng: number }) => {
    setFocus({ ...plot, token: Date.now() })
  }

  return <ChatContext.Provider value={{ lines, pending, focus, send, showOnMap }}>{children}</ChatContext.Provider>
}

function greeting(account: Account | null): string {
  const name = account?.full_name?.trim()
  if (account?.role) {
    if (name) return `Здравствуйте, ${name}. Чем могу помочь?`
    return 'Здравствуйте. Чем могу помочь?'
  }
  if (name) return `Здравствуйте, ${name}. Пока роль не назначена, я могу коротко рассказать о сайте и подсказать, как оставить заявку.`
  return 'Здравствуйте. Я могу коротко рассказать о сайте. Чтобы открыть участки, войдите и оставьте заявку на роль.'
}

export function AssistantDialog({ tall, onDragStart, onClose, onReveal }: { tall?: boolean; onDragStart?: (event: ReactPointerEvent) => void; onClose?: () => void; onReveal?: () => void }) {
  const auth = useAuth()
  const chat = useChat()
  const navigate = useNavigate()
  const [draft, setDraft] = useState('')
  const [preview, setPreview] = useState<AssistantSource | null>(null)
  const threadRef = useRef<HTMLDivElement>(null)
  const welcome = greeting(auth.account)
  const thread = [{ id: 'welcome', role: 'assistant' as const, text: welcome }, ...chat.lines]

  useEffect(() => {
    const node = threadRef.current
    if (!node) return
    node.scrollTop = node.scrollHeight
  }, [thread.length, chat.pending])

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const message = draft
    setDraft('')
    void chat.send(message)
  }

  return (
    <section className={tall ? 'assistant-dialog assistant-dialog--tall' : 'assistant-dialog'} aria-label="Диалог с ассистентом">
      <header
        className={onDragStart ? 'assistant-dialog-head assistant-dialog-head--drag' : 'assistant-dialog-head'}
        onPointerDown={onDragStart}
      >
        <span className="assistant-presence" aria-hidden="true" />
        <strong>Ассистент</strong>
        <span className="assistant-online">в сети</span>
        {onClose ? (
          <button type="button" className="assistant-close" aria-label="Закрыть" onPointerDown={(event) => event.stopPropagation()} onClick={onClose}>
            ×
          </button>
        ) : null}
      </header>
      <div className="assistant-thread" ref={threadRef}>
        {thread.map((line) =>
          line.role === 'user' ? (
            <p key={line.id} className="assistant-bubble assistant-bubble--user">
              {line.text}
            </p>
          ) : (
            <div key={line.id} className="assistant-turn">
              <p className="assistant-bubble">{line.text}</p>
              {line.sources && line.sources.length > 0 ? (
                <p className="assistant-source">
                  {line.sources.map((source, index) => (
                    <span key={`${source.id}-${index}`}>
                      {index > 0 ? ' · ' : null}
                      <button type="button" className="assistant-source-link" onClick={() => setPreview(source)}>
                        {source.title}
                      </button>
                    </span>
                  ))}
                </p>
              ) : null}
              {line.plot ? (
                <div className="assistant-actions">
                  <button
                    type="button"
                    className="assistant-map"
                    onClick={() => {
                      chat.showOnMap(line.plot!)
                      onReveal?.()
                      navigate('/map')
                    }}
                  >
                    Показать на карте
                  </button>
                  <ReportLaunch label="Сформировать отчёт" number={line.plot.number} />
                </div>
              ) : null}
            </div>
          ),
        )}
        {chat.pending ? <p className="assistant-bubble assistant-bubble--wait">Думаю над ответом.</p> : null}
      </div>
      <form className="assistant-compose" onSubmit={submit}>
        <input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="Введите сообщение"
          aria-label="Сообщение ассистенту"
          disabled={chat.pending}
        />
        <button type="submit" disabled={chat.pending || draft.trim() === ''} aria-label="Отправить">
          ↑
        </button>
      </form>
      {preview ? <DocumentPreview target={preview} onClose={() => setPreview(null)} /> : null}
    </section>
  )
}

type FloatBox = { x: number; y: number; w: number; h: number }

function cornerBox(): FloatBox {
  const w = 360
  const h = 460
  return {
    x: Math.max(12, window.innerWidth - w - 28),
    y: Math.max(76, window.innerHeight - h - 28),
    w,
    h,
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

export function AssistantDock() {
  const [open, setOpen] = useState(false)
  const [box, setBox] = useState<FloatBox>(cornerBox)
  const drag = useRef<{ kind: 'move' | 'resize'; x: number; y: number; box: FloatBox } | null>(null)

  useEffect(() => {
    const move = (event: PointerEvent) => {
      const active = drag.current
      if (!active) return
      const dx = event.clientX - active.x
      const dy = event.clientY - active.y
      if (active.kind === 'move') {
        setBox({
          ...active.box,
          x: clamp(active.box.x + dx, 8, window.innerWidth - 120),
          y: clamp(active.box.y + dy, 8, window.innerHeight - 64),
        })
        return
      }
      setBox({
        ...active.box,
        w: clamp(active.box.w + dx, 280, window.innerWidth - active.box.x - 8),
        h: clamp(active.box.h + dy, 320, window.innerHeight - active.box.y - 8),
      })
    }
    const stop = () => {
      drag.current = null
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
    }
  }, [])

  const startDrag = (kind: 'move' | 'resize') => (event: ReactPointerEvent) => {
    if (event.button !== 0) return
    event.preventDefault()
    drag.current = { kind, x: event.clientX, y: event.clientY, box }
  }

  return (
    <>
      {open ? (
        <div className="assistant-float" style={{ left: box.x, top: box.y, width: box.w, height: box.h }}>
          <AssistantDialog onDragStart={startDrag('move')} onClose={() => setOpen(false)} onReveal={() => setOpen(false)} />
          <button type="button" className="assistant-resize" aria-label="Изменить размер" onPointerDown={startDrag('resize')} />
        </div>
      ) : null}
      <div className="assistant-dock">
        <button type="button" className="assistant-dock-toggle" onClick={() => setOpen((current) => !current)}>
          {open ? 'Закрыть' : 'Ассистент'}
        </button>
      </div>
    </>
  )
}
