import type { ReportDocument, ReportLine, ReportSlice } from '../auth/api'

export type ChartKind = 'bar' | 'horizontal' | 'pie' | 'donut'

export const reportBlockOrder = ['header', 'passport', 'score', 'quarter', 'charts', 'note'] as const
export type ReportBlock = (typeof reportBlockOrder)[number]

export const reportBlockLabel: Record<ReportBlock, string> = {
  header: 'Шапка',
  passport: 'Паспорт',
  score: 'Балл',
  quarter: 'Квартал',
  charts: 'Графики квартала',
  note: 'Заметка',
}

export function reportOrder(order?: string[]): ReportBlock[] {
  const allowed = new Set<string>(reportBlockOrder)
  const next: ReportBlock[] = []
  for (const id of order ?? []) {
    if (allowed.has(id) && !next.includes(id as ReportBlock)) next.push(id as ReportBlock)
  }
  for (const id of reportBlockOrder) {
    if (!next.includes(id)) next.push(id)
  }
  return next
}

function field(line: ReportLine) {
  return (
    <div className="report-field" key={line.label}>
      <span>{line.label}</span>
      <strong>{line.value}</strong>
      {line.hint ? <small>{line.hint}</small> : null}
    </div>
  )
}

function pieStyle(slices: ReportSlice[]): string {
  const total = slices.reduce((sum, slice) => sum + Math.max(slice.value, 0), 0) || 1
  let angle = 0
  const stops = slices.map((slice) => {
    const start = angle
    angle += (Math.max(slice.value, 0) / total) * 360
    return `${slice.color} ${start}deg ${angle}deg`
  })
  return `conic-gradient(${stops.join(', ')})`
}

function ChartView({ title, kind, slices }: { title: string; kind: ChartKind; slices: ReportSlice[] }) {
  const max = Math.max(...slices.map((slice) => slice.value), 1)
  return (
    <figure className="report-chart">
      <figcaption>{title}</figcaption>
      {kind === 'pie' || kind === 'donut' ? (
        <div className="report-pie-row">
          <div className={kind === 'donut' ? 'report-pie report-pie--donut' : 'report-pie'} style={{ background: pieStyle(slices) }} />
          <ul>
            {slices.map((slice) => (
              <li key={slice.name}>
                <i style={{ background: slice.color }} />
                <span>{slice.name}</span>
                <b>{slice.value.toLocaleString('ru-RU', { maximumFractionDigits: 2 })}</b>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {kind === 'bar' ? (
        <div className="report-columns">
          {slices.map((slice) => (
            <div key={slice.name}>
              <b>{slice.value.toLocaleString('ru-RU', { maximumFractionDigits: 2 })}</b>
              <i style={{ height: `${Math.max(8, (slice.value / max) * 120)}px`, background: slice.color }} />
              <span>{slice.name}</span>
            </div>
          ))}
        </div>
      ) : null}
      {kind === 'horizontal' ? (
        <div className="report-rows">
          {slices.map((slice) => (
            <div key={slice.name}>
              <span>{slice.name}</span>
              <div>
                <i style={{ width: `${Math.max(2, (slice.value / max) * 100)}%`, background: slice.color }} />
              </div>
              <b>{slice.value.toLocaleString('ru-RU', { maximumFractionDigits: 2 })}</b>
            </div>
          ))}
        </div>
      ) : null}
    </figure>
  )
}

export default function ReportSheet({
  doc,
  score,
  quarter,
  charts,
  kinds,
  order,
}: {
  doc: ReportDocument
  score: boolean
  quarter: boolean
  charts: boolean
  kinds: Record<string, ChartKind>
  order?: string[]
}) {
  const chartViews = (doc.charts ?? [])
    .filter((chart) => chart.slices.length > 0)
    .map((chart) => (
      <ChartView key={chart.title} title={chart.title} kind={kinds[chart.title] ?? (chart.kind as ChartKind) ?? 'bar'} slices={chart.slices} />
    ))
  const block = (id: ReportBlock) => {
    if (id === 'header') {
      return (
        <header className="report-sheet-head" key={id}>
          <h2>{doc.title}</h2>
          <p className="report-sheet-number">{doc.number}</p>
          <p>Дата: {doc.formed_on}</p>
          <p>Сформировал: {doc.author.trim() || 'не указан'}</p>
        </header>
      )
    }
    if (id === 'passport') {
      return (
        <section key={id}>
          <h3>Паспорт</h3>
          {doc.passport.map(field)}
        </section>
      )
    }
    if (id === 'score' && score && doc.score) {
      return (
        <section key={id}>
          <h3>{doc.score.title}</h3>
          {doc.score.note ? <p className="report-sheet-note">{doc.score.note}</p> : null}
          {(doc.score.lines ?? []).map(field)}
        </section>
      )
    }
    if (id === 'quarter' && quarter && doc.quarter) {
      return (
        <section key={id}>
          <h3>{doc.quarter.title}</h3>
          {doc.quarter.note ? <p className="report-sheet-note">{doc.quarter.note}</p> : null}
          {(doc.quarter.lines ?? []).map(field)}
        </section>
      )
    }
    if (id === 'charts' && charts && quarter && chartViews.length > 0) {
      return (
        <section key={id}>
          <h3>Графики квартала</h3>
          {chartViews}
        </section>
      )
    }
    if (id === 'note' && doc.show_note) {
      return (
        <section key={id}>
          <h3>Заметка</h3>
          {doc.note?.trim() ? <p className="report-sheet-text">{doc.note}</p> : null}
        </section>
      )
    }
    return null
  }
  return <article className="report-sheet">{reportOrder(order ?? doc.order).map(block)}</article>
}
