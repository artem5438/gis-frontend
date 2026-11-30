import { useEffect, useState } from 'react'
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import { downloadReport, openReport, reportDraft, saveReport, type ReportDocument } from '../auth/api'
import { useAuth } from '../auth/AuthContext'
import ReportSheet, { reportBlockLabel, reportBlockOrder, reportOrder, type ChartKind, type ReportBlock } from '../reports/ReportSheet'
import { useBlockNav } from '../reports/navGuard'

const chartKinds: { id: ChartKind; label: string }[] = [
  { id: 'bar', label: 'Столбцы' },
  { id: 'horizontal', label: 'Горизонтальные столбцы' },
  { id: 'pie', label: 'Круг' },
  { id: 'donut', label: 'Кольцо' },
]

function kindsOf(doc: ReportDocument): Record<string, ChartKind> {
  const kinds: Record<string, ChartKind> = {}
  for (const chart of doc.charts ?? []) {
    const kind = chart.kind
    kinds[chart.title] = kind === 'bar' || kind === 'horizontal' || kind === 'pie' || kind === 'donut' ? kind : 'bar'
  }
  return kinds
}

export default function ReportPage() {
  const auth = useAuth()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const parcel = params.get('parcel') ?? ''
  const number = params.get('number') ?? ''
  const report = params.get('report') ?? ''
  const [parcelId, setParcelId] = useState(0)
  const [reportId, setReportId] = useState(0)
  const [doc, setDoc] = useState<ReportDocument | null>(null)
  const [error, setError] = useState('')
  const [format, setFormat] = useState<'pdf' | 'docx'>('pdf')
  const [score, setScore] = useState(true)
  const [quarter, setQuarter] = useState(true)
  const [charts, setCharts] = useState(false)
  const [kinds, setKinds] = useState<Record<string, ChartKind>>({})
  const [order, setOrder] = useState<ReportBlock[]>([...reportBlockOrder])
  const [title, setTitle] = useState('')
  const [noteOn, setNoteOn] = useState(false)
  const [noteText, setNoteText] = useState('')
  const [savedId, setSavedId] = useState<number | null>(null)
  const [pending, setPending] = useState(false)
  const [leaveAsk, setLeaveAsk] = useState(false)
  const [leaveGo, setLeaveGo] = useState<(() => void) | null>(null)

  useBlockNav(Boolean(auth.account) && savedId === null && doc !== null, (go) => {
    setLeaveGo(() => go)
    setLeaveAsk(true)
  })

  useEffect(() => {
    if (!auth.account) return
    let alive = true
    const load = report
      ? openReport(Number(report)).then((saved) => {
          if (!alive || !saved.body) return
          setReportId(saved.id)
          setDoc(saved.body)
          setFormat(saved.format)
          setScore(saved.score)
          setQuarter(saved.quarter)
          setCharts(saved.charts)
          setKinds(kindsOf(saved.body))
          setOrder(reportOrder(saved.body.order))
          setTitle(saved.body.title ?? '')
          setNoteOn(Boolean(saved.body.show_note))
          setNoteText(saved.body.note ?? '')
          setSavedId(saved.id)
        })
      : reportDraft(parcel ? { parcel } : { number }).then((draft) => {
          if (!alive) return
          setParcelId(draft.parcel_id)
          setDoc(draft.body)
          setKinds(kindsOf(draft.body))
          setOrder(reportOrder(draft.body.order))
          setTitle(draft.body.title ?? '')
          setNoteOn(false)
          setNoteText('')
        })
    load.catch((err: unknown) => {
      if (alive) setError(err instanceof Error ? err.message : 'Отчёт не собрался')
    })
    return () => {
      alive = false
    }
  }, [auth.account, parcel, number, report])

  if (!auth.ready) return <main className="report-page" />
  if (!auth.account) return <Navigate to="/login" replace />

  const dirty = () => setSavedId(null)

  const save = async () => {
    if (!doc) return
    setError('')
    setPending(true)
    try {
      const saved = await saveReport({
        id: reportId || undefined,
        parcel_id: parcelId,
        format,
        score,
        quarter,
        charts: quarter && charts,
        chart_kinds: kinds,
        order,
        title: title.trim(),
        note: noteOn ? noteText : '',
        show_note: noteOn,
      })
      setReportId(saved.id)
      setSavedId(saved.id)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Отчёт не сохранился')
    } finally {
      setPending(false)
    }
  }

  const download = async () => {
    if (savedId === null || !doc) return
    setError('')
    try {
      await downloadReport(savedId, `otchet-${doc.number.replaceAll(':', '-')}.${format}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Файл не скачался')
    }
  }

  const leave = () => {
    if (savedId === null) {
      setLeaveGo(null)
      setLeaveAsk(true)
      return
    }
    navigate(-1)
  }

  const confirmLeave = () => {
    const go = leaveGo
    setLeaveAsk(false)
    setLeaveGo(null)
    if (go) go()
    else navigate(-1)
  }

  const rows = order.filter((id) => id !== 'charts' || quarter)

  const moveBlock = (id: ReportBlock, step: -1 | 1) => {
    const index = rows.indexOf(id)
    const next = index + step
    if (index < 0 || next < 0 || next >= rows.length) return
    const copy = [...order]
    const from = copy.indexOf(id)
    const to = copy.indexOf(rows[next])
    copy[from] = rows[next]
    copy[to] = id
    dirty()
    setOrder(copy)
  }

  const blockOn = (id: ReportBlock) => {
    if (id === 'header' || id === 'passport') return true
    if (id === 'score') return score
    if (id === 'quarter') return quarter
    if (id === 'note') return noteOn
    return quarter && charts
  }

  const preview: ReportDocument = doc
    ? { ...doc, title: title.trim() || doc.title, note: noteOn ? noteText : '', show_note: noteOn, order }
    : doc!

  const chartList = (doc?.charts ?? []).filter((chart) => chart.slices.length > 0)

  return (
    <main className="report-page">
      <header className="report-page-head">
        <div>
          <h1>Редактор отчёта</h1>
          <p>{doc ? doc.number : 'Собираем отчёт…'}</p>
        </div>
        <button type="button" className="report-leave" onClick={leave}>Выйти</button>
      </header>
      {error ? <p className="report-error">{error}</p> : null}
      {doc ? (
        <div className="report-editor">
          <aside className="report-menu-side">
            <p>Формат</p>
            <div className="report-format" role="group" aria-label="Формат отчёта">
              <button type="button" className={format === 'pdf' ? 'active' : ''} onClick={() => { dirty(); setFormat('pdf') }}>PDF</button>
              <button type="button" className={format === 'docx' ? 'active' : ''} onClick={() => { dirty(); setFormat('docx') }}>DOCX</button>
            </div>
            <label className="report-title-field">
              Название
              <input
                value={title}
                placeholder="Оценка инвестиционного потенциала участка"
                onChange={(event) => { dirty(); setTitle(event.target.value) }}
              />
            </label>
            <p>В отчёте</p>
            {rows.map((id, index) => (
              <div key={id}>
                <div className="report-order-row">
                  <label>
                    <input
                      type="checkbox"
                      checked={blockOn(id)}
                      disabled={id === 'header' || id === 'passport'}
                      onChange={(event) => {
                        dirty()
                        if (id === 'score') setScore(event.target.checked)
                        if (id === 'quarter') {
                          setQuarter(event.target.checked)
                          if (!event.target.checked) setCharts(false)
                        }
                        if (id === 'charts') setCharts(event.target.checked)
                        if (id === 'note') setNoteOn(event.target.checked)
                      }}
                    />
                    {reportBlockLabel[id]}
                  </label>
                  <span>
                    <button type="button" aria-label="Выше" disabled={index === 0} onClick={() => moveBlock(id, -1)}>↑</button>
                    <button type="button" aria-label="Ниже" disabled={index === rows.length - 1} onClick={() => moveBlock(id, 1)}>↓</button>
                  </span>
                </div>
                {id === 'note' ? (
                  <div className={noteOn ? 'report-note-wrap report-note-wrap--open' : 'report-note-wrap'}>
                    <div>
                      <textarea
                        value={noteText}
                        placeholder="Текст заметки"
                        onChange={(event) => { dirty(); setNoteText(event.target.value) }}
                      />
                    </div>
                  </div>
                ) : null}
                {id === 'charts' && quarter && charts
                  ? chartList.map((chart) => (
                      <label className="report-kind" key={chart.title}>
                        {chart.title}
                        <select
                          value={kinds[chart.title] ?? 'bar'}
                          onChange={(event) => {
                            dirty()
                            setKinds((current) => ({ ...current, [chart.title]: event.target.value as ChartKind }))
                          }}
                        >
                          {chartKinds.map((item) => (
                            <option key={item.id} value={item.id}>{item.label}</option>
                          ))}
                        </select>
                      </label>
                    ))
                  : null}
              </div>
            ))}
          </aside>
          <div className="report-preview">
            <ReportSheet doc={preview} score={score} quarter={quarter} charts={quarter && charts} kinds={kinds} order={order} />
          </div>
        </div>
      ) : null}
      <footer className="report-actions">
        <button type="button" disabled={!doc || pending || (reportId === 0 && parcelId === 0)} onClick={() => void save()}>
          Сохранить
        </button>
        <button type="button" disabled={savedId === null} onClick={() => void download()}>
          Скачать
        </button>
      </footer>
      {leaveAsk ? (
        <div className="place-overlay">
          <section className="report-leave-card" role="dialog" aria-modal="true" aria-labelledby="report-leave-title">
            <h2 id="report-leave-title">Отчёт не сохранён</h2>
            <p>Если выйти сейчас, выбранные разделы и формат не запишутся.</p>
            <div>
              <button type="button" onClick={() => { setLeaveAsk(false); setLeaveGo(null) }}>Остаться</button>
              <button type="button" onClick={confirmLeave}>Выйти</button>
            </div>
          </section>
        </div>
      ) : null}
    </main>
  )
}
