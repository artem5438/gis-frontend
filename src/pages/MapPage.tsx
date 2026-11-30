import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { createPortal } from 'react-dom'
import type { Map as LeafletMap } from 'leaflet'
import { Circle, CircleMarker, GeoJSON, MapContainer, Polygon, Polyline, TileLayer, Tooltip, useMap, useMapEvents } from 'react-leaflet'
import type { LatLngBoundsExpression, PathOptions } from 'leaflet'
import { catalogWalk, parcelAtPoint, parcelLayer, parcelOutline, parcelQuarter, parcelStoredAtPoint, searchAddresses, startCatalogWalk, type AddressHit, type ParcelCard, type ParcelLayer, type ParcelQuarter, type WalkStatus } from '../auth/api'
import AnalyticsChart, { type ChartKind } from '../components/AnalyticsChart'
import { AssistantDock, useParcelFocus } from '../assistant/AssistantChat'
import { useAuth } from '../auth/AuthContext'
import { districts, type District } from '../data/districts'
import { categoryPaint, categoryTitle, landLegend } from '../map/categories'
import { formatArea, formatDegrees, formatMeters, metersBetween, pathLength, ringArea, type LatLng } from '../map/measure'
import { reachQuery, readDrawReach, type DrawReach } from '../map/reach'
import 'leaflet/dist/leaflet.css'

const bounds = districts.map((district) => [district.lat, district.lon]) as LatLngBoundsExpression
const citySouth = 69.05
const cityNorth = 69.79
const cityWest = 86.93
const cityEast = 88.84
const cityBounds = [
  [citySouth, cityWest],
  [cityNorth, cityEast],
] as LatLngBoundsExpression
const minCityZoom = 10
const viewStorageKey = 'norilsk-map-view'

type MapView = { lat: number; lng: number; zoom: number }

function readMapView(): MapView | null {
  try {
    const raw = sessionStorage.getItem(viewStorageKey)
    if (!raw) return null
    const view = JSON.parse(raw) as Partial<MapView>
    if (typeof view.lat !== 'number' || typeof view.lng !== 'number' || typeof view.zoom !== 'number') return null
    if (!Number.isFinite(view.lat) || !Number.isFinite(view.lng) || !Number.isFinite(view.zoom)) return null
    if (view.lat < citySouth || view.lat > cityNorth || view.lng < cityWest || view.lng > cityEast) return null
    if (view.zoom < minCityZoom || view.zoom > 18) return null
    return { lat: view.lat, lng: view.lng, zoom: view.zoom }
  } catch {
    return null
  }
}

function writeMapView(map: LeafletMap) {
  try {
    const center = map.getCenter()
    const view: MapView = { lat: center.lat, lng: center.lng, zoom: map.getZoom() }
    sessionStorage.setItem(viewStorageKey, JSON.stringify(view))
  } catch {
    // Вкладка не приняла запись. Карта всё равно остаётся на месте.
  }
}

const bases = {
  streets: {
    label: 'Улицы',
    url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
  },
  satellite: {
    label: 'Спутник',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
  },
} as const

type BaseName = keyof typeof bases
type Tool = 'none' | 'parcel' | 'coords' | 'line' | 'circle' | 'polygon'

const toolHint: Record<Tool, string> = {
  none: 'Инструмент выключен. Щелчок по карте ничего не измеряет.',
  parcel: 'Щелчок ищет участок на публичной карте.',
  coords: 'Щелчок показывает координаты точки. Повторное нажатие кнопки выключает режим.',
  line: 'Щелчки ставят точки. Двойной щелчок заканчивает линию.',
  circle: 'Первый щелчок — центр, второй заканчивает круг.',
  polygon: 'Щелчки ставят углы. «Замкнуть» заканчивает полигон.',
}

function restingTool(verified: boolean): Tool {
  return verified ? 'parcel' : 'none'
}

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      {children}
    </svg>
  )
}

const iconProps = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }

function FitDistricts() {
  const map = useMap()

  useEffect(() => {
    map.fitBounds(bounds, { padding: [48, 48], maxZoom: 12 })
    writeMapView(map)
  }, [map])

  return null
}

function RememberView() {
  const map = useMap()

  useEffect(() => {
    const save = () => writeMapView(map)
    map.on('moveend', save)
    return () => {
      save()
      map.off('moveend', save)
    }
  }, [map])

  return null
}

function ResizeMap({ full }: { full: boolean }) {
  const map = useMap()

  useEffect(() => {
    map.invalidateSize()
  }, [map, full])

  return null
}

function FlyTo({
  district,
  focusToken,
  jump,
  onArrive,
}: {
  district: District | null
  focusToken: number
  jump: { lat: number; lng: number; token: number } | null
  onArrive?: (token: number) => void
}) {
  const map = useMap()
  const onArriveRef = useRef(onArrive)
  onArriveRef.current = onArrive

  useEffect(() => {
    if (!district) return
    map.flyTo([district.lat, district.lon], 13)
  }, [map, district, focusToken])

  useEffect(() => {
    if (!jump) return
    let alive = true
    let done = false
    const finish = () => {
      if (!alive || done) return
      const center = map.getCenter()
      const close = Math.abs(center.lat - jump.lat) < 0.002 && Math.abs(center.lng - jump.lng) < 0.002 && map.getZoom() >= 16
      if (!close) return
      done = true
      map.off('moveend', finish)
      onArriveRef.current?.(jump.token)
    }
    map.on('moveend', finish)
    map.flyTo([jump.lat, jump.lng], 17)
    finish()
    return () => {
      alive = false
      map.off('moveend', finish)
    }
  }, [map, jump])

  return null
}

function BindMap({ mapRef }: { mapRef: { current: LeafletMap | null } }) {
  const map = useMap()
  mapRef.current = map
  return null
}

function MapClicks({
  onClick,
  onMove,
  onDouble,
}: {
  onClick: (lat: number, lng: number) => void
  onMove: (lat: number, lng: number) => void
  onDouble: () => void
}) {
  useMapEvents({
    click(event) {
      onClick(event.latlng.lat, event.latlng.lng)
    },
    dblclick() {
      onDouble()
    },
    mousemove(event) {
      onMove(event.latlng.lat, event.latlng.lng)
    },
  })
  return null
}

function MeasureZoom({ active }: { active: boolean }) {
  const map = useMap()

  useEffect(() => {
    if (active) map.doubleClickZoom.disable()
    else map.doubleClickZoom.enable()
    return () => {
      map.doubleClickZoom.enable()
    }
  }, [map, active])

  return null
}

type CardState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'empty' }
  | { kind: 'error'; message: string }
  | { kind: 'parcel'; parcel: ParcelCard }

function field(value: string): string {
  return value.trim() ? value : 'не указано'
}

function squareMeters(value: number | null): string {
  if (value == null) return 'не указано'
  const whole = Math.abs(value - Math.round(value)) < 0.05
  return `${value.toLocaleString('ru-RU', { maximumFractionDigits: whole ? 0 : 2 })} кв. м`
}

function money(value: number | null, unit: string): string {
  if (value == null) return 'не указано'
  return `${value.toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${unit}`
}

function positions(points: LatLng[]): [number, number][] {
  return points.map((point) => [point.lat, point.lng])
}

function points(value: number): string {
  return value.toLocaleString('ru-RU', { maximumFractionDigits: 1 })
}

function hectares(value: number): string {
  return `${value.toLocaleString('ru-RU', { maximumFractionDigits: 2 })} га`
}

type FieldRow = { label: string; value: string; hint?: string }

function Hint({ text }: { text: string }) {
  const mark = useRef<HTMLButtonElement>(null)
  const [place, setPlace] = useState<{ top: number; left: number; above: boolean } | null>(null)

  function show() {
    const rect = mark.current?.getBoundingClientRect()
    if (!rect) return
    const width = 220
    const left = Math.min(Math.max(rect.left, 8), window.innerWidth - width - 8)
    const above = rect.bottom + 96 > window.innerHeight
    setPlace({ top: above ? rect.top - 6 : rect.bottom + 6, left, above })
  }

  return (
    <>
      <button
        ref={mark}
        type="button"
        className="map-card-hint"
        aria-label="Пояснение"
        onMouseEnter={show}
        onMouseLeave={() => setPlace(null)}
        onFocus={show}
        onBlur={() => setPlace(null)}
      >
        ?
      </button>
      {place
        ? createPortal(
            <span className={place.above ? 'map-card-hint-pop above' : 'map-card-hint-pop'} style={{ top: place.top, left: place.left }} role="tooltip">
              {text}
            </span>,
            document.body,
          )
        : null}
    </>
  )
}

function FieldList({ rows }: { rows: FieldRow[] }) {
  return (
    <dl className="map-card-fields">
      {rows.map((row) => (
        <div key={row.label}>
          <dt>
            {row.label}
            {row.hint ? <Hint text={row.hint} /> : null}
          </dt>
          <dd>{row.value}</dd>
        </div>
      ))}
    </dl>
  )
}

type FloatBox = { x: number; y: number; w: number; h: number }

const quarterChartKinds: ChartKind[] = ['bar', 'horizontal', 'pie', 'donut']
const useColors = ['#141414', '#7a5a3a', '#4d78b0', '#5d8a48', '#a85b55', '#8d6a96', '#8c7a22', '#6b7280']

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

function clampMove(box: FloatBox, frameW: number, frameH: number): FloatBox {
  return {
    ...box,
    x: clamp(box.x, 8, Math.max(8, frameW - 120)),
    y: clamp(box.y, 8, Math.max(8, frameH - 64)),
  }
}

function clampResize(box: FloatBox, frameW: number, frameH: number): FloatBox {
  return {
    ...box,
    w: clamp(box.w, 280, Math.max(280, frameW - box.x - 8)),
    h: clamp(box.h, 220, Math.max(220, frameH - box.y - 8)),
  }
}

function clampCard(box: FloatBox, frameW: number, frameH: number): FloatBox {
  return clampResize(clampMove(box, frameW, frameH), frameW, frameH)
}

function growCard(box: FloatBox, frameW: number, frameH: number): FloatBox {
  const next = {
    ...box,
    w: box.w < 520 ? Math.min(560, Math.max(box.w, frameW - 16)) : box.w,
    h: box.h < 560 ? Math.min(720, Math.max(box.h, frameH - 16)) : box.h,
  }
  if (next.x + next.w > frameW - 8) next.x = Math.max(8, frameW - next.w - 8)
  if (next.y + next.h > frameH - 8) next.y = Math.max(8, frameH - next.h - 8)
  return clampCard(next, frameW, frameH)
}

function keepClick(event: ReactPointerEvent) {
  event.stopPropagation()
}

function rubPerMeter(value: number): string {
  return `${value.toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} руб./кв. м`
}

function countLabel(value: number): string {
  return Math.round(value).toLocaleString('ru-RU')
}

function pairSlices(subject: number, median: number): { name: string; value: number; color: string }[] {
  return [
    { name: 'Этот участок', value: subject, color: '#141414' },
    { name: 'Медиана соседей', value: median, color: '#7a5a3a' },
  ]
}

function QuarterBody({
  quarter,
  error,
  graphs,
  onToggle,
}: {
  quarter: ParcelQuarter | null
  error: string
  graphs: boolean
  onToggle: () => void
}) {
  if (error) return <p className="map-card-note">{error}</p>
  if (!quarter) return <p className="map-card-note">Собираем квартал…</p>
  if (!quarter.ready) return <p className="map-card-note">{quarter.reason || 'Сравнить не с чем.'}</p>

  const ofNeighbors = (value: number) => `${value.toLocaleString('ru-RU')} из ${quarter.neighbor_count.toLocaleString('ru-RU')}`
  const categories = (quarter.categories ?? []).map((row) => ({
    name: row.name,
    value: row.count,
    color: categoryPaint(row.name).stroke,
  }))
  const uses = (quarter.uses ?? []).map((row, index) => ({
    name: row.name,
    value: row.count,
    color: useColors[index % useColors.length],
  }))

  return (
    <div className="map-card-quarter">
      <p className="map-card-note">{quarter.note}</p>
      <p className="map-card-note">Сравнение по текущему состоянию соседей.</p>
      <FieldList
        rows={[
          { label: 'Соседей', value: quarter.neighbor_count.toLocaleString('ru-RU') },
          { label: 'Площадь', value: quarter.area_ha == null ? 'не указано' : hectares(quarter.area_ha), hint: 'Площадь этой карточки.' },
          { label: 'Медиана площади', value: quarter.area_median_ha == null ? 'не указано' : hectares(quarter.area_median_ha), hint: 'Середина площадей соседних участков.' },
          { label: 'Удельный показатель', value: quarter.cost_index == null ? 'не указано' : rubPerMeter(quarter.cost_index), hint: 'Кадастровая стоимость на квадратный метр у этой карточки.' },
          { label: 'Медиана показателя', value: quarter.cost_median == null ? 'не указано' : rubPerMeter(quarter.cost_median), hint: 'Середина удельных показателей соседних участков.' },
          { label: 'Та же категория', value: ofNeighbors(quarter.same_category), hint: 'Сколько соседей в той же категории земель.' },
          { label: 'То же использование', value: ofNeighbors(quarter.same_use), hint: 'Сколько соседей с тем же видом разрешённого использования.' },
          { label: 'Оценка', value: quarter.score == null ? 'не указано' : points(quarter.score), hint: 'Балл этой карточки, тот же, что на вкладке «Оценка».' },
          { label: 'Медиана оценки', value: quarter.score_median == null ? 'не указано' : points(quarter.score_median), hint: 'Середина баллов соседних участков.' },
        ]}
      />
      <button type="button" className="map-card-chart-toggle" onClick={onToggle}>
        {graphs ? 'Скрыть графики' : 'Отобразить графически'}
      </button>
      {graphs ? (
        <div className="map-card-charts">
          <AnalyticsChart title="Соседи по категориям" slices={categories} format={countLabel} initial="donut" kinds={quarterChartKinds} />
          <AnalyticsChart title="Соседи по виду использования" slices={uses} format={countLabel} initial="horizontal" kinds={quarterChartKinds} />
          {quarter.area_ha != null && quarter.area_median_ha != null ? (
            <AnalyticsChart title="Площадь" slices={pairSlices(quarter.area_ha, quarter.area_median_ha)} format={hectares} initial="bar" kinds={quarterChartKinds} />
          ) : null}
          {quarter.cost_index != null && quarter.cost_median != null ? (
            <AnalyticsChart title="Удельный показатель" slices={pairSlices(quarter.cost_index, quarter.cost_median)} format={rubPerMeter} initial="bar" kinds={quarterChartKinds} />
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function ParcelCardView({
  card,
  onClose,
  onDragStart,
  onShowCharts,
  onQuarter,
}: {
  card: CardState
  onClose: () => void
  onDragStart: (event: ReactPointerEvent) => void
  onShowCharts: () => void
  onQuarter: (active: boolean, numbers: string[]) => void
}) {
  const navigate = useNavigate()
  const parcelId = card.kind === 'parcel' ? card.parcel.id : 0
  const [tab, setTab] = useState<'plot' | 'score' | 'quarter'>('plot')
  const [graphs, setGraphs] = useState(false)
  const [quarter, setQuarter] = useState<ParcelQuarter | null>(null)
  const [quarterError, setQuarterError] = useState('')
  const [trackedId, setTrackedId] = useState(parcelId)
  const onQuarterRef = useRef(onQuarter)
  onQuarterRef.current = onQuarter
  if (trackedId !== parcelId) {
    setTrackedId(parcelId)
    setTab('plot')
    setGraphs(false)
    setQuarter(null)
    setQuarterError('')
  }

  useEffect(() => {
    if (tab !== 'quarter' || parcelId === 0 || quarter || quarterError) return
    let alive = true
    parcelQuarter(parcelId)
      .then((data) => {
        if (alive) setQuarter(data)
      })
      .catch((err: unknown) => {
        if (alive) setQuarterError(err instanceof Error ? err.message : 'Квартал не собрался')
      })
    return () => {
      alive = false
    }
  }, [tab, parcelId, quarter, quarterError])

  useEffect(() => {
    if (tab !== 'quarter') {
      onQuarterRef.current(false, [])
      return
    }
    onQuarterRef.current(true, quarter?.neighbor_numbers ?? [])
    return () => onQuarterRef.current(false, [])
  }, [tab, quarter])

  const toggleGraphs = () => {
    if (!graphs) onShowCharts()
    setGraphs((open) => !open)
  }

  let body: ReactNode
  if (card.kind === 'idle') {
    body = <p className="map-card-note">Щёлкните по участку на карте.</p>
  } else if (card.kind === 'loading') {
    body = <p className="map-card-note">Ищем участок…</p>
  } else if (card.kind === 'empty') {
    body = <p className="map-card-note">В этой точке участка нет.</p>
  } else if (card.kind === 'error') {
    body = <p className="map-card-note">{card.message}</p>
  } else if (tab === 'score') {
    const score = card.parcel.score
    body = score?.ready ? (
      <FieldList
        rows={[
          { label: 'Категория земель', value: score.category || 'не указано' },
          { label: 'Район', value: score.district || 'не указано' },
          { label: 'Оценка', value: points(score.total), hint: 'Общий балл участка от 0 до 100. Чем выше, тем удачнее место и размер.' },
          { label: 'Местоположение', value: `${points(score.location_points)} из ${points(score.location_max)}`, hint: 'Баллы за место. Чем ближе участок к центру своего района, тем их больше. Максимум 75.' },
          { label: 'До центра района', value: formatMeters(score.distance_m), hint: 'Как далеко участок от центра своего района.' },
          { label: 'Площадь', value: `${points(score.area_points)} из ${points(score.area_max)}`, hint: 'Баллы за размер. Обычный для этого района размер получает больше. Максимум 25.' },
          { label: 'Медиана площади', value: hectares(score.median_ha), hint: 'Обычный размер таких же участков в этом районе.' },
        ]}
      />
    ) : (
      <p className="map-card-note">{score?.reason || 'Оценка не собралась.'}</p>
    )
  } else if (tab === 'quarter') {
    body = <QuarterBody quarter={quarter} error={quarterError} graphs={graphs} onToggle={toggleGraphs} />
  } else {
    const parcel = card.parcel
    body = (
      <FieldList
        rows={[
          { label: 'Вид объекта недвижимости', value: field(parcel.object_kind) },
          { label: 'Вид земельного участка', value: field(parcel.parcel_kind) },
          { label: 'Дата присвоения', value: field(parcel.assigned_on) },
          { label: 'Кадастровый номер', value: parcel.cadastral_number },
          { label: 'Кадастровый квартал', value: field(parcel.cadastral_quarter) },
          { label: 'Адрес', value: field(parcel.address) },
          { label: parcel.area_name ? `Площадь ${parcel.area_name}` : 'Площадь', value: squareMeters(parcel.area_m2) },
          { label: 'Статус', value: field(parcel.status) },
          { label: 'Категория земель', value: field(parcel.land_category) },
          { label: 'Вид разрешённого использования', value: field(parcel.permitted_use) },
          { label: 'Форма собственности', value: field(parcel.ownership_form) },
          { label: 'Кадастровая стоимость', value: money(parcel.cadastral_cost, 'руб.') },
          { label: 'Удельный показатель кадастровой стоимости', value: money(parcel.cost_index, 'руб./кв. м') },
        ]}
      />
    )
  }

  return (
    <>
      <div className="map-card-head map-card-head--drag" onPointerDown={onDragStart}>
        <div className="map-card-tabs" role="tablist">
          {card.kind === 'parcel' ? (
            <>
              <button type="button" role="tab" aria-selected={tab === 'plot'} className={tab === 'plot' ? 'active' : ''} onPointerDown={keepClick} onClick={() => setTab('plot')}>
                Участок
              </button>
              <button type="button" role="tab" aria-selected={tab === 'score'} className={tab === 'score' ? 'active' : ''} onPointerDown={keepClick} onClick={() => setTab('score')}>
                Оценка
              </button>
              <button type="button" role="tab" aria-selected={tab === 'quarter'} className={tab === 'quarter' ? 'active' : ''} onPointerDown={keepClick} onClick={() => setTab('quarter')}>
                Квартал
              </button>
              <button type="button" onPointerDown={keepClick} onClick={() => navigate(`/report?parcel=${parcelId}`)}>
                Отчёт
              </button>
            </>
          ) : (
            <h2>Участок</h2>
          )}
          <button type="button" className="map-card-collapse" onPointerDown={keepClick} onClick={onClose}>
            Свернуть
          </button>
        </div>
      </div>
      <div className="map-card-body">{body}</div>
    </>
  )
}

function ParcelWindow({
  reach,
  enabled,
  reloadToken,
  onLayer,
  onError,
}: {
  reach: DrawReach
  enabled: boolean
  reloadToken: number
  onLayer: (layer: ParcelLayer) => void
  onError: (message: string) => void
}) {
  const map = useMap()
  const onLayerRef = useRef(onLayer)
  const onErrorRef = useRef(onError)
  onLayerRef.current = onLayer
  onErrorRef.current = onError

  useEffect(() => {
    if (!enabled) return
    let alive = true
    let request = 0
    let timer = 0
    const load = () => {
      window.clearTimeout(timer)
      const wait = reach === 'city' ? 0 : 250
      timer = window.setTimeout(() => {
        const id = ++request
        parcelLayer(reachQuery(map, reach))
          .then((next) => {
            if (!alive || id !== request) return
            onLayerRef.current(next)
          })
          .catch((err: unknown) => {
            if (!alive || id !== request) return
            onErrorRef.current(err instanceof Error ? err.message : 'Не удалось открыть слой участков')
          })
      }, wait)
    }
    load()
    if (reach === 'city') {
      return () => {
        alive = false
        window.clearTimeout(timer)
      }
    }
    map.on('moveend', load)
    return () => {
      alive = false
      window.clearTimeout(timer)
      map.off('moveend', load)
    }
  }, [map, reach, enabled, reloadToken])

  return null
}

function parcelStyle(feature: GeoJSON.Feature | undefined, selected: string, neighbors: ReadonlySet<string>): PathOptions {
  const category = typeof feature?.properties?.land_category === 'string' ? feature.properties.land_category : ''
  const paint = categoryPaint(category)
  const number = typeof feature?.properties?.cadastral_number === 'string' ? feature.properties.cadastral_number : ''
  if (selected && number === selected) {
    return { color: '#1d4e9e', weight: 1.5, fillColor: '#2f6fed', fillOpacity: 0.82 }
  }
  if (number && neighbors.has(number)) {
    return { color: '#3d6cb5', weight: 1.5, fillColor: '#9ec2f8', fillOpacity: 0.72 }
  }
  return { color: paint.stroke, weight: 2, fillColor: paint.fill, fillOpacity: 0.55 }
}

export default function MapPage() {
  const auth = useAuth()
  const focusRequest = useParcelFocus()
  const [glow, setGlow] = useState('')
  const [quarterOn, setQuarterOn] = useState(false)
  const [neighborGlow, setNeighborGlow] = useState<string[]>([])
  const [savedView] = useState(readMapView)
  const verified = auth.account?.verification_status === 'verified'
  const fromDatabase = auth.account?.from_database !== false
  const moderator = auth.account?.role?.code === 'moderator' && !fromDatabase
  const [full, setFull] = useState(false)

  useLayoutEffect(() => {
    document.body.classList.toggle('map-is-full', full)
    return () => document.body.classList.remove('map-is-full')
  }, [full])
  const mapRef = useRef<LeafletMap | null>(null)
  const [focus, setFocus] = useState<District | null>(null)
  const [focusToken, setFocusToken] = useState(0)
  const [jump, setJump] = useState<{ lat: number; lng: number; token: number } | null>(null)
  const [layer, setLayer] = useState<ParcelLayer | null>(null)
  const [layerKey, setLayerKey] = useState(0)
  const [layerError, setLayerError] = useState('')
  const [card, setCard] = useState<CardState>({ kind: 'idle' })
  const [base, setBase] = useState<BaseName>('streets')
  const [tool, setTool] = useState<Tool>(restingTool(verified))
  const [lineDone, setLineDone] = useState(false)
  const [legendOpen, setLegendOpen] = useState(false)
  const [openPanel, setOpenPanel] = useState<'base' | 'search' | 'districts' | 'measure' | 'filter' | 'catalog' | null>(null)
  const [hiddenCategories, setHiddenCategories] = useState<string[]>([])
  const [walk, setWalk] = useState<WalkStatus | null>(null)
  const [walkError, setWalkError] = useState('')
  const [cardOpen, setCardOpen] = useState(false)
  const frameRef = useRef<HTMLDivElement>(null)
  const [cardBox, setCardBox] = useState<FloatBox>({ x: 12, y: 12, w: 340, h: 480 })
  const cardDrag = useRef<{ kind: 'move' | 'resize'; x: number; y: number; box: FloatBox } | null>(null)
  const cardPlaced = useRef(false)
  const [addressQuery, setAddressQuery] = useState('')
  const [addressHits, setAddressHits] = useState<AddressHit[]>([])
  const [searchError, setSearchError] = useState('')
  const [outline, setOutline] = useState<GeoJSON.Geometry | null>(null)
  const pendingFocus = useRef<{ number: string; lat: number; lng: number; token: number } | null>(null)
  const revealGen = useRef(0)
  const [mark, setMark] = useState<LatLng | null>(null)
  const [line, setLine] = useState<LatLng[]>([])
  const [cursor, setCursor] = useState<LatLng | null>(null)
  const [circleCenter, setCircleCenter] = useState<LatLng | null>(null)
  const [circleEdge, setCircleEdge] = useState<LatLng | null>(null)
  const [circleFixed, setCircleFixed] = useState(false)
  const [poly, setPoly] = useState<LatLng[]>([])
  const [polyFixed, setPolyFixed] = useState(false)
  const [reach] = useState<DrawReach>(readDrawReach)
  const [reloadToken, setReloadToken] = useState(0)

  useEffect(() => {
    const node = frameRef.current
    if (!node) return
    const fit = () => {
      const rect = node.getBoundingClientRect()
      setCardBox((current) => {
        if (!cardPlaced.current) {
          const height = Math.max(220, Math.min(640, rect.height - 24))
          return clampCard({ x: 12, y: 12, w: 340, h: height }, rect.width, rect.height)
        }
        return clampCard(current, rect.width, rect.height)
      })
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(node)
    return () => observer.disconnect()
  }, [full])

  useEffect(() => {
    const move = (event: PointerEvent) => {
      const active = cardDrag.current
      const node = frameRef.current
      if (!active || !node) return
      const rect = node.getBoundingClientRect()
      const dx = event.clientX - active.x
      const dy = event.clientY - active.y
      if (active.kind === 'move') {
        setCardBox(clampMove({ ...active.box, x: active.box.x + dx, y: active.box.y + dy }, rect.width, rect.height))
        return
      }
      setCardBox(clampResize({ ...active.box, w: active.box.w + dx, h: active.box.h + dy }, rect.width, rect.height))
    }
    const stop = () => {
      cardDrag.current = null
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
    }
  }, [])

  const beginCardDrag = (kind: 'move' | 'resize', event: ReactPointerEvent) => {
    if (event.button !== 0) return
    event.preventDefault()
    cardPlaced.current = true
    cardDrag.current = { kind, x: event.clientX, y: event.clientY, box: cardBox }
  }

  const growCardForCharts = () => {
    const node = frameRef.current
    if (!node) return
    cardPlaced.current = true
    const rect = node.getBoundingClientRect()
    setCardBox((current) => growCard(current, rect.width, rect.height))
  }

  const revealParcel = (token: number) => {
    const focus = pendingFocus.current
    if (!focus || focus.token !== token) return
    const gen = ++revealGen.current
    setCard({ kind: 'loading' })
    setCardOpen(true)
    parcelOutline(focus.number)
      .then((spot) => {
        if (revealGen.current !== gen) return
        setOutline(spot.geojson)
        setGlow(spot.parcel.cadastral_number)
        setCard({ kind: 'parcel', parcel: spot.parcel })
      })
      .catch((err: unknown) => {
        if (revealGen.current !== gen) return
        setCard({ kind: 'error', message: err instanceof Error ? err.message : 'Карточка не открылась' })
      })
  }

  const aimParcel = useCallback((target: { number: string; lat: number; lng: number }) => {
    const token = Date.now()
    pendingFocus.current = { ...target, token }
    revealGen.current += 1
    setOutline(null)
    setGlow('')
    setCardOpen(false)
    setJump({ lat: target.lat, lng: target.lng, token })
  }, [])

  useEffect(() => {
    if (!focusRequest || !verified) return
    aimParcel(focusRequest)
  }, [focusRequest, verified, aimParcel])

  useEffect(() => {
    if (!verified) {
      setCard({ kind: 'idle' })
      setTool((current) => (current === 'parcel' ? 'none' : current))
      return
    }
    setTool((current) => (current === 'none' ? 'parcel' : current))
  }, [verified])

  useEffect(() => {
    if (card.kind !== 'idle') setCardOpen(true)
  }, [card])

  useEffect(() => {
    if (!auth.ready || !verified) {
      setLayer(null)
      setLayerError('')
    }
  }, [auth.ready, verified])

  useEffect(() => {
    if (!auth.ready || !moderator) return
    let alive = true
    catalogWalk()
      .then((next) => {
        if (alive) setWalk(next)
      })
      .catch((err: unknown) => {
        if (alive) setWalkError(err instanceof Error ? err.message : 'Не удалось прочитать обход')
      })
    return () => {
      alive = false
    }
  }, [auth.ready, moderator])

  useEffect(() => {
    if (!moderator || walk?.state !== 'running') return
    let alive = true
    const timer = window.setInterval(() => {
      catalogWalk()
        .then(async (next) => {
          if (!alive) return
          setReloadToken((current) => current + 1)
          setWalk(next)
          setWalkError('')
        })
        .catch((err: unknown) => {
          if (!alive) return
          setWalkError(err instanceof Error ? err.message : 'Не удалось прочитать обход')
        })
    }, 3000)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [moderator, walk?.state])

  function pickParcel(lat: number, lng: number) {
    setGlow('')
    setOutline(null)
    if (card.kind === 'loading') return
    setCard({ kind: 'loading' })
    const lookup = fromDatabase ? parcelStoredAtPoint : parcelAtPoint
    lookup(lat, lng)
      .then(async (parcel) => {
        if (!parcel) {
          setCard({ kind: 'empty' })
          return
        }
        setCard({ kind: 'parcel', parcel })
        if (fromDatabase) return
        setReloadToken((current) => current + 1)
      })
      .catch((err: unknown) => {
        setCard({
          kind: 'error',
          message: err instanceof Error ? err.message : 'Свежие данные не пришли',
        })
      })
  }

  function freezeMeasure() {
    setLineDone(true)
    setCircleFixed(true)
    setCursor(null)
    if (poly.length >= 3) setPolyFixed(true)
  }

  function clearFigures() {
    setLine([])
    setLineDone(false)
    setCursor(null)
    setCircleCenter(null)
    setCircleEdge(null)
    setCircleFixed(false)
    setPoly([])
    setPolyFixed(false)
    setMark(null)
  }

  function chooseTool(next: Tool) {
    if (next !== 'line' && next !== 'circle' && next !== 'polygon') setOpenPanel(null)
    if (tool === next) {
      freezeMeasure()
      setTool(restingTool(verified))
      return
    }
    clearFigures()
    setTool(next)
  }

  function togglePanel(name: 'base' | 'search' | 'districts' | 'measure' | 'filter' | 'catalog') {
    setOpenPanel((current) => (current === name ? null : name))
  }

  function toggleCategory(title: string) {
    setHiddenCategories((current) => (current.includes(title) ? current.filter((item) => item !== title) : [...current, title]))
  }

  function beginWalk() {
    setWalkError('')
    startCatalogWalk()
      .then((next) => setWalk({ ...next, state: 'running' }))
      .catch((err: unknown) => {
        setWalkError(err instanceof Error ? err.message : 'Не удалось запустить обход')
      })
  }

  function finishMeasure() {
    freezeMeasure()
    setTool(restingTool(verified))
  }

  function onMapClick(lat: number, lng: number) {
    const point = { lat, lng }
    if (tool === 'parcel') {
      if (verified) pickParcel(lat, lng)
      return
    }
    if (tool === 'coords') {
      setMark(point)
      return
    }
    if (tool === 'line') {
      if (lineDone) return
      setLine((current) => [...current, point])
      return
    }
    if (tool === 'circle') {
      if (!circleCenter) {
        setCircleCenter(point)
        setCircleEdge(point)
        setCircleFixed(false)
        return
      }
      setCircleEdge(point)
      setCircleFixed(true)
      setCursor(null)
      setTool(restingTool(verified))
      return
    }
    if (tool !== 'polygon' || polyFixed) return
    setPoly((current) => [...current, point])
  }

  function onMapDouble() {
    if (tool === 'line') {
      setLine((current) => {
        if (current.length >= 2 && metersBetween(current[current.length - 1], current[current.length - 2]) < 3) {
          const next = current.slice(0, -1)
          return next.length >= 2 ? next : []
        }
        return current.length >= 2 ? current : []
      })
      setLineDone(true)
      setCursor(null)
      setTool(restingTool(verified))
      return
    }
    if (tool !== 'polygon') return
    const duplicate = poly.length >= 2 && metersBetween(poly[poly.length - 1], poly[poly.length - 2]) < 3
    const count = poly.length - (duplicate ? 1 : 0)
    if (count < 3) return
    if (duplicate) setPoly((current) => current.slice(0, -1))
    setPolyFixed(true)
    setCursor(null)
    setTool(restingTool(verified))
  }

  function onMapMove(lat: number, lng: number) {
    if (tool === 'line' && lineDone) return
    if (tool === 'circle' && (circleFixed || !circleCenter)) return
    if (tool === 'polygon' && polyFixed) return
    if (tool !== 'line' && tool !== 'circle' && tool !== 'polygon') return
    const point = { lat, lng }
    setCursor(point)
    if (tool === 'circle') setCircleEdge(point)
  }

  function clearMeasure() {
    clearFigures()
    setTool(restingTool(verified))
  }

  const findAddress = async () => {
    const query = addressQuery.trim()
    if (query === '') {
      setSearchError('Введите адрес, например Кирова 29.')
      setAddressHits([])
      return
    }
    setSearchError('')
    try {
      const hits = await searchAddresses(query)
      setAddressHits(hits)
      if (hits.length === 0) setSearchError('Такого адреса нет.')
    } catch (err) {
      setAddressHits([])
      setSearchError(err instanceof Error ? err.message : 'Адрес не найден')
    }
  }

  const drawingLine = tool === 'line' && !lineDone
  const linePoints = drawingLine && cursor && !line.some((point) => point.lat === cursor.lat && point.lng === cursor.lng)
    ? [...line, cursor]
    : line
  const lineTotal = pathLength(line, false)
  const lineCurrent = drawingLine && line.length > 0 && cursor ? metersBetween(line[line.length - 1], cursor) : 0
  const radius = circleCenter && circleEdge ? metersBetween(circleCenter, circleEdge) : 0
  const polyPoints = tool === 'polygon' && cursor && !polyFixed ? [...poly, cursor] : poly
  const polyArea = ringArea(polyFixed ? poly : polyPoints)
  const polyPerimeter = pathLength(polyFixed ? poly : polyPoints, polyFixed || polyPoints.length > 2)

  let measureText = ''
  if (mark && (tool === 'coords' || tool === 'parcel')) measureText = formatDegrees(mark.lat, mark.lng)
  if (line.length > 1) {
    measureText = `Общая дистанция: ${formatMeters(lineTotal)}.`
    if (drawingLine && cursor) measureText += ` Текущая: ${formatMeters(lineCurrent)}.`
  }
  if (circleCenter && radius > 0) {
    measureText = `Площадь: ${formatArea(Math.PI * radius * radius)}. Длина окружности: ${formatMeters(2 * Math.PI * radius)}. Радиус: ${formatMeters(radius)}.`
  }
  if (poly.length > 0) {
    measureText = `Площадь: ${formatArea(polyArea)}. Периметр: ${formatMeters(polyPerimeter)}.`
  }

  const selectedNumber = quarterOn && card.kind === 'parcel' ? card.parcel.cadastral_number : glow
  const neighborSet = new Set(neighborGlow)
  const visibleLayer =
    layer == null
      ? null
      : {
          ...layer,
          features: layer.features.filter((feature) => !hiddenCategories.includes(categoryTitle(feature.properties.land_category))),
        }
  const walkText = walkError || (walk?.state === 'running'
    ? `Идёт обход. Записано ${walk.saved}. Осталось прямоугольников ${walk.left}.`
    : walk?.state === 'done'
      ? walk.message || `Обход закончен. Записано ${walk.saved}.`
      : 'Обход ещё не запускали.')

  const baseLayer = bases[base]

  return (
    <main className={full ? 'map-page map-page--full' : 'map-page'}>
      <div className="map-layout">
        <div className="map-frame" ref={frameRef}>
          <MapContainer
            center={savedView ? [savedView.lat, savedView.lng] : [69.38, 88.07]}
            zoom={savedView ? savedView.zoom : 11}
            zoomControl={false}
            minZoom={minCityZoom}
            maxZoom={18}
            maxBounds={cityBounds}
            maxBoundsViscosity={1}
            scrollWheelZoom
            attributionControl={false}
            className={tool === 'parcel' ? 'map-canvas map-canvas--pick' : tool === 'none' ? 'map-canvas' : 'map-canvas map-canvas--measure'}
          >
            <TileLayer key={base} attribution="" url={baseLayer.url} />
            <BindMap mapRef={mapRef} />
            {savedView ? null : <FitDistricts />}
            <RememberView />
            <ResizeMap full={full} />
            <FlyTo district={focus} focusToken={focusToken} jump={jump} onArrive={revealParcel} />
            <MeasureZoom active={tool === 'line' || tool === 'polygon'} />
            <MapClicks onClick={onMapClick} onMove={onMapMove} onDouble={onMapDouble} />
            <ParcelWindow
              reach={reach}
              enabled={auth.ready && verified}
              reloadToken={reloadToken}
              onLayer={(next) => {
                setLayer(next)
                setLayerKey((current) => current + 1)
                setLayerError('')
              }}
              onError={(message) => {
                setLayer(null)
                setLayerError(message)
              }}
            />
            {visibleLayer && visibleLayer.features.length > 0 ? (
              <GeoJSON key={`${layerKey}:${hiddenCategories.join('|')}:${selectedNumber}:${neighborGlow.join(',')}`} data={visibleLayer} style={(feature) => parcelStyle(feature, selectedNumber, neighborSet)} />
            ) : null}
            {outline ? (
              <GeoJSON
                key={`outline:${glow}`}
                data={{ type: 'Feature', geometry: outline, properties: {} } as GeoJSON.Feature}
                style={{ color: '#1d4e9e', weight: 3, fillColor: '#2f6fed', fillOpacity: 0.82 }}
              />
            ) : null}
            {districts.map((district) => (
              <CircleMarker
                key={district.id}
                center={[district.lat, district.lon]}
                radius={10}
                pathOptions={{ color: '#14315c', fillColor: '#1f8a62', fillOpacity: 0.95, weight: 2 }}
              >
                <Tooltip permanent direction="top" offset={[0, -8]}>
                  {district.name}
                </Tooltip>
              </CircleMarker>
            ))}
            {mark ? (
              <CircleMarker center={[mark.lat, mark.lng]} radius={7} pathOptions={{ color: '#14315c', fillColor: '#f4c542', fillOpacity: 1, weight: 2 }} />
            ) : null}
            {linePoints.length > 1 ? (
              <Polyline positions={positions(linePoints)} pathOptions={{ color: '#14315c', weight: 3, dashArray: drawingLine ? '6 6' : undefined }} />
            ) : null}
            {circleCenter && radius > 0 ? (
              <Circle center={[circleCenter.lat, circleCenter.lng]} radius={radius} pathOptions={{ color: '#14315c', weight: 2, fillColor: '#8eb4e8', fillOpacity: 0.35 }} />
            ) : null}
            {polyPoints.length > 2 ? (
              <Polygon positions={positions(polyPoints)} pathOptions={{ color: '#5b2d86', weight: 2, fillColor: '#c9a6e0', fillOpacity: 0.35 }} />
            ) : null}
            {polyPoints.length > 1 && polyPoints.length < 3 ? (
              <Polyline positions={positions(polyPoints)} pathOptions={{ color: '#5b2d86', weight: 2, dashArray: '6 6' }} />
            ) : null}
          </MapContainer>
          <div className="map-dock">
            <button
              type="button"
              className="map-icon"
              data-label={full ? 'Свернуть' : 'На весь экран'}
              aria-label={full ? 'Свернуть' : 'На весь экран'}
              onClick={() => setFull((current) => !current)}
            >
              <Icon>
                {full ? (
                  <path {...iconProps} d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />
                ) : (
                  <path {...iconProps} d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
                )}
              </Icon>
            </button>
            <div className="map-dock-item">
              <button type="button" className={openPanel === 'base' ? 'map-icon active' : 'map-icon'} data-label="Подложка" aria-label="Подложка" onClick={() => togglePanel('base')}>
                <Icon>
                  <path {...iconProps} d="M12 3 3 8l9 5 9-5-9-5Z" />
                  <path {...iconProps} d="m3 12 9 5 9-5" />
                  <path {...iconProps} d="m3 16 9 5 9-5" />
                </Icon>
              </button>
              {openPanel === 'base' ? (
                <div className="map-pop">
                  {(Object.keys(bases) as BaseName[]).map((name) => (
                    <button key={name} type="button" className={base === name ? 'active' : undefined} onClick={() => setBase(name)}>
                      {bases[name].label}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
            <div className="map-dock-item">
              <button type="button" className={openPanel === 'search' ? 'map-icon active' : 'map-icon'} data-label="Поиск по адресу" aria-label="Поиск по адресу" onClick={() => togglePanel('search')}>
                <Icon>
                  <circle {...iconProps} cx="11" cy="11" r="6" />
                  <path {...iconProps} d="m20 20-3.5-3.5" />
                </Icon>
              </button>
              {openPanel === 'search' ? (
                <form
                  className="map-pop map-search"
                  onSubmit={(event) => {
                    event.preventDefault()
                    void findAddress()
                  }}
                >
                  <label>
                    Адрес
                    <input value={addressQuery} onChange={(event) => setAddressQuery(event.target.value)} placeholder="Кирова 29" />
                  </label>
                  <button type="submit">Найти</button>
                  {searchError ? <p className="map-search-hint">{searchError}</p> : null}
                  {addressHits.length > 0 ? (
                    <ul className="map-address-list">
                      {addressHits.map((hit) => (
                        <li key={hit.number}>
                          <button
                            type="button"
                            onClick={() => {
                              aimParcel(hit)
                              setOpenPanel(null)
                            }}
                          >
                            <strong>{hit.address}</strong>
                            <span>{hit.number}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </form>
              ) : null}
            </div>
            <div className="map-dock-item">
              <button type="button" className={openPanel === 'districts' ? 'map-icon active' : 'map-icon'} data-label="Районы" aria-label="Районы" onClick={() => togglePanel('districts')}>
                <Icon>
                  <path {...iconProps} d="M12 21s7-6.2 7-11a7 7 0 1 0-14 0c0 4.8 7 11 7 11Z" />
                  <circle {...iconProps} cx="12" cy="10" r="2.2" />
                </Icon>
              </button>
              {openPanel === 'districts' ? (
                <div className="map-pop">
                  {districts.map((district) => (
                    <button
                      key={district.id}
                      type="button"
                      className={focus?.id === district.id ? 'active' : undefined}
                      onClick={() => {
                        setFocus(district)
                        setFocusToken((current) => current + 1)
                      }}
                    >
                      {district.name}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
            {verified ? (
              <div className="map-dock-item">
                <button type="button" className={openPanel === 'filter' ? 'map-icon active' : 'map-icon'} data-label="Фильтр категорий" aria-label="Фильтр категорий" onClick={() => togglePanel('filter')}>
                  <Icon>
                    <path {...iconProps} d="M4 5h16l-6 7v6l-4 2v-8L4 5Z" />
                  </Icon>
                </button>
                {openPanel === 'filter' ? (
                  <div className="map-pop map-filter">
                    {landLegend.map((item) => (
                      <label key={item.title}>
                        <input type="checkbox" checked={!hiddenCategories.includes(item.title)} onChange={() => toggleCategory(item.title)} />
                        <i style={{ background: item.fill, borderColor: item.stroke }} />
                        {item.title}
                      </label>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
            {moderator ? (
              <div className="map-dock-item">
                <button type="button" className={openPanel === 'catalog' || walk?.state === 'running' ? 'map-icon active' : 'map-icon'} data-label="Собрать каталог" aria-label="Собрать каталог" onClick={() => togglePanel('catalog')}>
                  <Icon>
                    <path {...iconProps} d="M12 4v10M8 10l4 4 4-4M5 19h14" />
                  </Icon>
                </button>
                {openPanel === 'catalog' ? (
                  <div className="map-pop map-catalog">
                    <button type="button" onClick={beginWalk} disabled={walk?.state === 'running'}>
                      {walk?.state === 'running' ? 'Обход идёт' : 'Собрать каталог'}
                    </button>
                    <p>{walkText}</p>
                  </div>
                ) : null}
              </div>
            ) : null}
            <div className="map-dock-item">
              <button
                type="button"
                className={openPanel === 'measure' || tool === 'line' || tool === 'circle' || tool === 'polygon' ? 'map-icon active' : 'map-icon'}
                data-label="Инструменты измерения"
                aria-label="Инструменты измерения"
                onClick={() => togglePanel('measure')}
              >
                <Icon>
                  <path {...iconProps} d="M4 20 20 4" />
                  <path {...iconProps} d="m7 17 2 2M11 13l2 2M15 9l2 2" />
                </Icon>
              </button>
              {openPanel === 'measure' ? (
                <div className="map-pop map-pop--icons">
                  <button type="button" className={tool === 'line' ? 'map-icon active' : 'map-icon'} data-label="Расстояние" aria-label="Расстояние" onClick={() => chooseTool('line')}>
                    <Icon>
                      <path {...iconProps} d="M4 18 18 4" />
                      <path {...iconProps} d="M7 15l2 2M12 10l2 2" />
                    </Icon>
                  </button>
                  <button type="button" className={tool === 'circle' ? 'map-icon active' : 'map-icon'} data-label="Радиус" aria-label="Радиус" onClick={() => chooseTool('circle')}>
                    <Icon>
                      <circle {...iconProps} cx="12" cy="12" r="7" />
                      <path {...iconProps} d="M12 12h7" />
                    </Icon>
                  </button>
                  <button type="button" className={tool === 'polygon' ? 'map-icon active' : 'map-icon'} data-label="Полигон" aria-label="Полигон" onClick={() => chooseTool('polygon')}>
                    <Icon>
                      <path {...iconProps} d="m12 4 7 5-3 8H8L5 9l7-5Z" />
                    </Icon>
                  </button>
                  {tool === 'polygon' && poly.length >= 3 && !polyFixed ? (
                    <button type="button" onClick={finishMeasure}>
                      Замкнуть
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
            <button type="button" className={tool === 'coords' ? 'map-icon active' : 'map-icon'} data-label="Координаты точки" aria-label="Координаты точки" onClick={() => chooseTool('coords')}>
              <Icon>
                <circle {...iconProps} cx="12" cy="12" r="3" />
                <path {...iconProps} d="M12 3v4M12 17v4M3 12h4M17 12h4" />
              </Icon>
            </button>
            <button type="button" className="map-icon" data-label="Приблизить" aria-label="Приблизить" onClick={() => mapRef.current?.zoomIn()}>
              <Icon>
                <path {...iconProps} d="M12 6v12M6 12h12" />
              </Icon>
            </button>
            <button type="button" className="map-icon" data-label="Отдалить" aria-label="Отдалить" onClick={() => mapRef.current?.zoomOut()}>
              <Icon>
                <path {...iconProps} d="M6 12h12" />
              </Icon>
            </button>
            <button type="button" className="map-icon" data-label="Сбросить" aria-label="Сбросить" onClick={clearMeasure}>
              <Icon>
                <path {...iconProps} d="M5 7h14M9 7V5h6v2M8 7l1 13h6l1-13" />
              </Icon>
            </button>
            {verified && card.kind !== 'idle' && !cardOpen ? (
              <button type="button" className="map-icon" data-label="Карточка участка" aria-label="Карточка участка" onClick={() => setCardOpen(true)}>
                <Icon>
                  <rect {...iconProps} x="5" y="4" width="14" height="16" rx="2" />
                  <path {...iconProps} d="M8 8h8M8 12h8M8 16h5" />
                </Icon>
              </button>
            ) : null}
            {layerError || measureText || (tool !== 'parcel' && tool !== 'none') ? (
              <p className="map-tool-note">{layerError || measureText || toolHint[tool]}</p>
            ) : null}
          </div>
          {verified ? (
            <aside className={legendOpen ? 'map-legend map-legend--open' : 'map-legend'}>
              <button type="button" className="map-legend-bar" onClick={() => setLegendOpen((current) => !current)}>
                Легенда
                <span>{legendOpen ? '▴' : '▾'}</span>
              </button>
              {legendOpen ? (
                <ul>
                  {landLegend.map((item) => (
                    <li key={item.title}>
                      <span style={{ background: item.fill, borderColor: item.stroke }} />
                      {item.title}
                    </li>
                  ))}
                </ul>
              ) : null}
            </aside>
          ) : null}
          {verified && cardOpen ? (
            <aside className="map-card map-card--float" style={{ left: cardBox.x, top: cardBox.y, width: cardBox.w, height: cardBox.h }}>
              <ParcelCardView
                card={card}
                onClose={() => {
                  setCardOpen(false)
                  setGlow('')
                  setOutline(null)
                  setQuarterOn(false)
                  setNeighborGlow([])
                }}
                onDragStart={(event) => beginCardDrag('move', event)}
                onShowCharts={growCardForCharts}
                onQuarter={(active, numbers) => {
                  setQuarterOn(active)
                  setNeighborGlow(active ? numbers : [])
                }}
              />
              <button type="button" className="map-card-resize" aria-label="Изменить размер" onPointerDown={(event) => beginCardDrag('resize', event)} />
            </aside>
          ) : null}
          <AssistantDock />
        </div>
      </div>
    </main>
  )
}
