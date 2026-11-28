// The Velloc A2UI catalog (F-1): the v1.0 basic catalog with Velloc's own
// Tabs, plus the chart, data and dashboard components. Chart renderers are
// lazy, so recharts loads on the first chart.

import { createContext, lazy, memo, Suspense, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode, type RefObject } from 'react'
import { createComponentImplementation, type ReactCatalogComponent } from '@a2ui/react'
import { Catalog, type ComponentApi } from '@a2ui/web_core/v1_0'
import { basicCatalog } from '@a2ui/web_core/catalogs/basic/v1'
import { CircleHelpIcon, EllipsisIcon, SparklesIcon, TrendingDownIcon, TrendingUpIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useLocale, useT } from '../../i18n'
import { Popover as PopoverPrimitive } from 'radix-ui'
import {
  BADGE_TONES,
  type BadgeTone,
  VELLOC_CATALOG_ID,
  CHART_CATALOG_INSTRUCTIONS,
  asRows,
  chartCatalogDefinitions,
  type ChartComponentName,
  chartHeight,
  gridMinWidth,
} from './chartCatalogDefinitions'
import { TABS_CATALOG_INSTRUCTIONS, tabsComponent } from './TabsView'
import type { CatalogPropNames } from '../toA2uiMessages'
import type { SeriesSpec } from './ChartViews'

const PieChartView = lazy(async () => ({
  default: (await import('./ChartViews')).PieChartView,
}))
const LineChartView = lazy(async () => ({
  default: (await import('./ChartViews')).LineChartView,
}))
const BarChartView = lazy(async () => ({
  default: (await import('./ChartViews')).BarChartView,
}))

function ChartPlaceholder({ height }: { height?: number }): ReactElement {
  return <div data-slot="a2ui-chart-loading" style={{ height: chartHeight(height) }} className="w-full" />
}

function text(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
}

/** A bound trend as one of the three directions; "neutral" and anything unknown are flat. */
export function metricTrend(trend: unknown): 'up' | 'down' | 'flat' {
  return trend === 'up' || trend === 'down' ? trend : 'flat'
}

/** A bound tone as a known one; anything else is neutral. */
export function badgeTone(tone: unknown): BadgeTone {
  return typeof tone === 'string' && (BADGE_TONES as readonly string[]).includes(tone) ? (tone as BadgeTone) : 'neutral'
}

const TONE_VARIANT = {
  neutral: 'muted',
  info: 'info',
  success: 'success',
  warning: 'warning',
  danger: 'destructive',
} as const satisfies Record<BadgeTone, string>

function BadgeView({ text: label, tone }: { text?: unknown; tone?: unknown }): ReactElement {
  const known = badgeTone(tone)
  return (
    // A badge is not interactive; without a colour transition a changed value
    // restyles once instead of animating each cell.
    <Badge data-slot="a2ui-badge" data-tone={known} variant={TONE_VARIANT[known]} className="h-auto rounded-full transition-none">
      {text(label)}
    </Badge>
  )
}

const HEADING_CLASS = ['text-2xl font-semibold', 'text-lg font-semibold', 'text-sm font-semibold'] as const

/**
 * The small ask button a Metric or Heading draws for its action: hidden until
 * the pointer is over its owner (`reveal`) or it has keyboard focus.
 */
function AskButton({ slot, label, action, reveal, placement }: { slot: string; label: string; action: unknown; reveal: string; placement?: string }): ReactElement {
  return (
    <button
      type="button"
      data-slot={slot}
      data-placement={placement}
      aria-label={label}
      onClick={() => (action as () => void)()}
      className={`inline-flex h-5 min-w-0 shrink items-center gap-1 whitespace-nowrap rounded-full border bg-background px-2 text-xs font-medium text-muted-foreground opacity-0 shadow-xs transition-opacity outline-none hover:surface-highlight hover:text-foreground focus-visible:opacity-100 focus-visible:focus-ring-inset ${reveal}`}
    >
      <SparklesIcon aria-hidden="true" className="size-3 shrink-0" />
      <span className="truncate">{label}</span>
    </button>
  )
}

/** The ask label when both an action and a label are given, else ''. */
function askLabelOf(action: unknown, actionLabel: unknown): string {
  return typeof action === 'function' ? text(actionLabel) : ''
}

type HeadingProps = { text?: unknown; level?: number; subtitle?: unknown; action?: unknown; actionLabel?: unknown }

function HeadingView({ text: title, level, subtitle, action, actionLabel }: HeadingProps): ReactElement | null {
  const index = level === 1 || level === 3 ? level - 1 : 1
  const askLabel = askLabelOf(action, actionLabel)
  const ask = askLabel ? <AskButton slot="a2ui-heading-action" label={askLabel} action={action} reveal="group-hover/heading:opacity-100" /> : null
  const sub = text(subtitle)
  const titleText = text(title)
  // No title text means no heading element: a subtitle is then drawn alone, and with no subtitle either, nothing is.
  const heading = titleText ? (
    <div data-slot="a2ui-heading" role="heading" aria-level={index + 1} className={HEADING_CLASS[index]}>
      {titleText}
    </div>
  ) : null
  if (!heading && !sub) return null
  if (!sub && !ask) return heading
  return (
    <div className="group/heading flex flex-col gap-1">
      {sub ? heading : <div className="flex min-w-0 items-center gap-2">{heading}{ask}</div>}
      {sub && (
        <div className="flex min-w-0 items-center gap-2">
          <div data-slot="a2ui-heading-subtitle" className="min-w-0 text-xs text-muted-foreground">
            {sub}
          </div>
          {ask}
        </div>
      )}
    </div>
  )
}

/** A bound `better` as the direction that is good; anything but "down" is "up". */
export function metricBetter(better: unknown): 'up' | 'down' {
  return better === 'down' ? 'down' : 'up'
}

/** Whether a move reads as good, bad or neither, given which direction is better. */
export function metricSense(trend: unknown, better: unknown): 'good' | 'bad' | 'flat' {
  const direction = metricTrend(trend)
  if (direction === 'flat') return 'flat'
  return direction === metricBetter(better) ? 'good' : 'bad'
}

const SENSE_TONE = {
  good: 'text-success',
  bad: 'text-destructive',
  flat: 'text-muted-foreground',
} as const

type CornerPeer = (alone: boolean) => void

/** The actionable Metrics under each card element, keyed by their nearest `.a2ui-card`. */
const cardAskPeers = new WeakMap<Element, Set<CornerPeer>>()

/**
 * Whether the Metric at `ref` is the only actionable figure of its nearest
 * Card, the one case where its ask button takes the card's corner (F-1). The
 * basic Card is a custom element, so a React context set above it does not
 * reach the Metrics inside it; the count is kept per card element instead.
 */
function useSoleCardAsk(ref: RefObject<HTMLElement | null>, actionable: boolean): boolean {
  const [alone, setAlone] = useState(false)
  useLayoutEffect(() => {
    const card = actionable ? ref.current?.closest('.a2ui-card') : null
    if (!card) return
    const peers = cardAskPeers.get(card) ?? new Set<CornerPeer>()
    cardAskPeers.set(card, peers)
    const publish = () => peers.forEach(peer => peer(peers.size === 1))
    peers.add(setAlone)
    publish()
    return () => {
      peers.delete(setAlone)
      setAlone(false)
      if (peers.size) publish()
      else cardAskPeers.delete(card)
    }
  }, [ref, actionable])
  return alone
}

function MetricView({ label, value, delta, trend: bound, caption, better, action, actionLabel }: MetricProps): ReactElement {
  const trend = metricTrend(bound)
  const sense = metricSense(trend, better)
  const askLabel = askLabelOf(action, actionLabel)
  const self = useRef<HTMLDivElement>(null)
  const corner = useSoleCardAsk(self, !!askLabel)
  return (
    <div ref={self} data-slot="a2ui-metric" className="group/metric flex min-w-0 flex-col gap-1">
      <span className="truncate text-xs font-medium uppercase tracking-wider text-muted-foreground">{text(label)}</span>
      <span className="text-2xl font-semibold tabular-nums">{text(value)}</span>
      {(text(delta) || text(caption) || askLabel) && (
        <span className="flex min-w-0 items-center gap-1 text-xs">
          {text(delta) && (
            <span data-trend={trend} data-sense={sense} className={`inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap ${SENSE_TONE[sense]}`}>
              {trend === 'up' && <TrendingUpIcon className="size-3.5" />}
              {trend === 'down' && <TrendingDownIcon className="size-3.5" />}
              {text(delta)}
            </span>
          )}
          {askLabel && (
            <AskButton slot="a2ui-metric-action" label={askLabel} action={action} reveal="group-hover/metric:opacity-100" placement={corner ? 'corner' : 'inline'} />
          )}
          {text(caption) && <span className="min-w-0 text-muted-foreground">{text(caption)}</span>}
        </span>
      )}
    </div>
  )
}

const alignClass = (column: TableColumn) => (column.align === 'end' ? 'text-right' : 'text-left')

/** Rows drawn in the first commit of a table, and added per task after it. */
export const TABLE_ROW_CHUNK = 100

/** The most rows a table draws; a line under it says how many there are. */
export const TABLE_ROW_LIMIT = 500

/** Whether a row draws the same as before: the same columns and the same text in each cell. */
export function sameTableRow(prev: TableRowProps, next: TableRowProps): boolean {
  if (prev.columnsKey !== next.columnsKey) return false
  if (prev.row === next.row) return true
  return next.columns.every(column => text(prev.row[column.key]) === text(next.row[column.key]))
}

export const TableRow = memo(function TableRow({ columns, row }: TableRowProps): ReactElement {
  return (
    <tr className="border-b last:border-b-0">
      {columns.map((column) => (
        <td key={column.key} className={`px-2 py-1.5 ${alignClass(column)} tabular-nums`}>
          {column.badge && text(row[column.key]) ? (
            <BadgeView text={row[column.key]} tone={column.badge[text(row[column.key])]} />
          ) : (
            text(row[column.key])
          )}
        </td>
      ))}
    </tr>
  )
}, sameTableRow)

/** How many of `total` rows to draw: one chunk at first, then a chunk more per task until all are drawn. */
function useDrawnRows(total: number): number {
  const [drawn, setDrawn] = useState(TABLE_ROW_CHUNK)
  useEffect(() => {
    if (drawn >= total) return
    const timer = setTimeout(() => setDrawn(count => count + TABLE_ROW_CHUNK), 0)
    return () => clearTimeout(timer)
  }, [drawn, total])
  return Math.min(drawn, total)
}

function DataTableView({ columns = [], rows }: DataTableProps): ReactElement {
  const list = asRows(rows)
  const columnsKey = JSON.stringify(columns)
  const t = useT()
  const locale = useLocale()
  const limit = Math.min(list.length, TABLE_ROW_LIMIT)
  const drawn = useDrawnRows(limit)
  return (
    <div data-slot="a2ui-table" className="w-full overflow-x-auto">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr>
            {columns.map((column) => (
              <th
                key={column.key}
                className={`border-b px-2 py-1.5 ${alignClass(column)} text-[0.7rem] font-semibold uppercase tracking-wider text-muted-foreground`}
              >
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {list.slice(0, drawn).map((row, index) => (
            <TableRow key={index} columns={columns} columnsKey={columnsKey} row={row} />
          ))}
        </tbody>
      </table>
      {list.length > limit && (
        <p data-slot="a2ui-table-truncated" className="px-2 py-1.5 text-xs text-muted-foreground">
          {t('a2ui.table.truncated', { shown: limit.toLocaleString(locale), total: list.length.toLocaleString(locale) })}
        </p>
      )}
    </div>
  )
}

type MetricProps = {
  label?: unknown
  value?: unknown
  delta?: unknown
  trend?: unknown
  caption?: unknown
  better?: unknown
  /** The binder's dispatch closure for the Metric's action, the same as a Button's. */
  action?: unknown
  actionLabel?: unknown
}
type TableColumn = { key: string; label: string; align?: 'start' | 'end'; badge?: Record<string, BadgeTone> }
type DataTableProps = { columns?: TableColumn[]; rows?: unknown }
type TableRowProps = { columns: TableColumn[]; columnsKey: string; row: Record<string, unknown> }
type ChartProps = {
  title?: unknown
  data?: unknown
  xKey?: string
  series?: SeriesSpec[]
  donut?: boolean
  curved?: boolean
  stacked?: boolean
  height?: number
  valuePrefix?: string
  valueSuffix?: string
}

type BuildChild = (id: string, basePath?: string) => ReactNode
type ViewProps = Record<string, unknown>
/** A resolved child-list entry: a fixed id, or a template cell with its data path. */
type ChildRef = string | { id: string; basePath?: string }

function childKey(child: ChildRef, index: number): string {
  return typeof child === 'string' ? child : `${child.basePath ?? index}/${child.id}`
}

/** True inside a Grid cell, where a HoverBar pins itself to the cell's corner. */
const GridCellContext = createContext(false)

function childList(children: unknown): ChildRef[] {
  return (Array.isArray(children) ? children : []).filter(
    (child): child is ChildRef => typeof child === 'string' || (!!child && typeof child === 'object' && typeof (child as { id?: unknown }).id === 'string'),
  )
}

function buildRef(child: ChildRef, buildChild: BuildChild): ReactNode {
  return typeof child === 'string' ? buildChild(child) : buildChild(child.id, child.basePath)
}

export function GridView({ children, minWidth, after, buildChild }: { children?: unknown; minWidth?: unknown; after?: unknown; buildChild: BuildChild }): ReactElement {
  const cells = childList(children)
  if (typeof after === 'string' && after && !cells.includes(after)) cells.push(after)
  return (
    <div
      data-slot="a2ui-grid"
      className="grid w-full gap-4"
      style={{ gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${gridMinWidth(minWidth)}px), 1fr))` }}
    >
      {cells.map((child, index) => (
        <div key={childKey(child, index)} data-slot="a2ui-grid-cell" className="group/cell relative flex min-w-0 *:min-w-0 *:flex-1">
          <GridCellContext.Provider value={true}>{buildRef(child, buildChild)}</GridCellContext.Provider>
        </div>
      ))}
    </div>
  )
}

/** The bar's buttons are small, the basic catalog's sizes scaled down inside it, with a rule between two buttons. */
const HOVER_BAR_COMPACT =
  'flex items-center [--a2ui-button-margin:0] [--a2ui-button-padding:2px_0] [--a2ui-button-border:none] [--a2ui-row-gap:4px] [--a2ui-icon-size:14px] [--a2ui-font-size-m:12px] [--a2ui-font-size-s:12px] [&>span+span]:border-l'
const HOVER_BAR_PINNED =
  'absolute -top-3 right-3 z-10 rounded-md border bg-popover p-0.5 shadow-sm opacity-0 transition-opacity group-hover/cell:opacity-100 group-focus-within/cell:opacity-100'

export function HoverBarView({ children, buildChild }: { children?: unknown; buildChild: BuildChild }): ReactElement {
  const pinned = useContext(GridCellContext)
  return (
    <div data-slot="a2ui-hover-bar" data-pinned={pinned} className={`${HOVER_BAR_COMPACT} ${pinned ? HOVER_BAR_PINNED : ''}`}>
      {childList(children).map((child, index) => (
        <span key={childKey(child, index)} className="flex items-center px-2">{buildRef(child, buildChild)}</span>
      ))}
    </div>
  )
}

/** The menu's buttons as full-width rows, the basic catalog's sizes scaled down. */
const MENU_ITEMS =
  'flex min-w-36 flex-col p-1 [--a2ui-button-margin:0] [--a2ui-button-padding:4px_8px] [--a2ui-button-border:none] [--a2ui-font-size-m:13px] [--a2ui-font-size-s:13px] [&_a2ui-basic-button]:block [&_a2ui-basic-button]:w-full [&_.a2ui-button]:w-full [&_.a2ui-button]:text-left'

/**
 * Contract: the content is not portaled, so the items keep the surface's
 * --a2ui-* theme; a click on an item's button closes the menu after the
 * item's own action has run. A Menu whose label resolves empty is disabled.
 */
export function MenuView({ label, children, buildChild }: { label?: unknown; children?: unknown; buildChild: BuildChild }): ReactElement {
  const [open, setOpen] = useState(false)
  const name = text(label)
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger asChild>
        <button
          type="button"
          data-slot="a2ui-menu"
          aria-label={name}
          title={name}
          disabled={!name}
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-highlight hover:text-foreground focus-visible:focus-ring disabled:opacity-50 data-[state=open]:bg-highlight-strong data-[state=open]:text-foreground"
        >
          <EllipsisIcon aria-hidden="true" className="size-4" />
        </button>
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Content
        data-slot="a2ui-menu-content"
        align="end"
        sideOffset={4}
        onClick={event => {
          if ((event.target as Element).closest('button')) setOpen(false)
        }}
        className={`z-50 rounded-md border bg-popover text-popover-foreground shadow-md outline-none ${MENU_ITEMS}`}
      >
        {childList(children).map((child, index) => (
          <div key={childKey(child, index)} className="flex rounded-sm hover:bg-highlight">{buildRef(child, buildChild)}</div>
        ))}
      </PopoverPrimitive.Content>
    </PopoverPrimitive.Root>
  )
}

export function AddCardView({ label, action }: { label?: unknown; action?: unknown }): ReactElement {
  const tip = text(label)
  const run = typeof action === 'function' && tip ? (action as () => void) : undefined
  return (
    <TooltipProvider delayDuration={300}>
      {/* The card's own margin, so a plus card lines up with the Cards beside it. */}
      <div data-slot="a2ui-add-card-frame" className="flex h-full w-full p-[var(--a2ui-card-margin,var(--a2ui-spacing-m,16px))]">
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              data-slot="a2ui-add-card"
              aria-label={tip}
              disabled={!run}
              onClick={() => run?.()}
              className="flex min-h-20 w-full items-center justify-center rounded-[var(--a2ui-card-border-radius,var(--a2ui-border-radius,8px))] border-2 border-dashed text-muted-foreground transition-colors outline-none hover:border-ring hover:bg-highlight-40 hover:text-foreground focus-visible:focus-ring disabled:opacity-50"
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" className="size-14" fill="none" stroke="currentColor" strokeWidth={1} strokeLinejoin="round">
                <path d="M9.5 3h5v6.5H21v5h-6.5V21h-5v-6.5H3v-5h6.5z" />
              </svg>
            </button>
          </TooltipTrigger>
          {tip && <TooltipContent>{tip}</TooltipContent>}
        </Tooltip>
      </div>
    </TooltipProvider>
  )
}

const views: Record<ChartComponentName, (props: ViewProps, buildChild: BuildChild) => ReactElement> = {
  PieChart: props => {
    const p = props as ChartProps
    return (
      <Suspense fallback={<ChartPlaceholder height={p.height} />}>
        <PieChartView
          title={p.title}
          data={p.data}
          donut={p.donut}
          height={p.height}
          valuePrefix={p.valuePrefix}
          valueSuffix={p.valueSuffix}
        />
      </Suspense>
    )
  },
  LineChart: props => {
    const p = props as ChartProps
    return (
      <Suspense fallback={<ChartPlaceholder height={p.height} />}>
        <LineChartView
          title={p.title}
          data={p.data}
          xKey={p.xKey ?? ''}
          series={p.series ?? []}
          curved={p.curved}
          height={p.height}
          valuePrefix={p.valuePrefix}
          valueSuffix={p.valueSuffix}
        />
      </Suspense>
    )
  },
  BarChart: props => {
    const p = props as ChartProps
    return (
      <Suspense fallback={<ChartPlaceholder height={p.height} />}>
        <BarChartView
          title={p.title}
          data={p.data}
          xKey={p.xKey ?? ''}
          series={p.series ?? []}
          stacked={p.stacked}
          height={p.height}
          valuePrefix={p.valuePrefix}
          valueSuffix={p.valueSuffix}
        />
      </Suspense>
    )
  },
  Metric: props => <MetricView {...(props as MetricProps)} />,
  DataTable: props => <DataTableView {...(props as DataTableProps)} />,
  Heading: props => <HeadingView {...(props as HeadingProps)} />,
  Badge: props => <BadgeView {...(props as { text?: unknown; tone?: unknown })} />,
  Grid: (props, buildChild) => <GridView children={props.children} minWidth={props.minWidth} after={props.after} buildChild={buildChild} />,
  HoverBar: (props, buildChild) => <HoverBarView children={props.children} buildChild={buildChild} />,
  AddCard: props => <AddCardView label={props.label} action={props.action} />,
  Menu: (props, buildChild) => <MenuView label={props.label} children={props.children} buildChild={buildChild} />,
}

const chartComponents: ReactCatalogComponent[] = (
  Object.keys(chartCatalogDefinitions) as ChartComponentName[]
).map(name => {
  const View = views[name]
  // Typed loosely: `zod/v3` and the renderer's own zod copy match at runtime
  // (the binder reads `_def`), and comparing their types exhausts the checker.
  const api = { name, schema: chartCatalogDefinitions[name].schema } as unknown as ComponentApi
  return createComponentImplementation(api, ({ props, buildChild }) => View(props as ViewProps, buildChild))
})

export const vellocCatalog = new Catalog<ReactCatalogComponent>(
  VELLOC_CATALOG_ID,
  'v1.0',
  [...[...basicCatalog.components.values()].map(component => (component.name === 'Tabs' ? tabsComponent : component)), ...chartComponents],
  [...basicCatalog.functions.values()],
  {
    instructions: [basicCatalog.instructions, CHART_CATALOG_INSTRUCTIONS, TABS_CATALOG_INSTRUCTIONS].filter(Boolean).join('\n\n'),
  },
)

type SchemaDef = { typeName?: string; innerType?: SchemaLike; schema?: SchemaLike; shape?: () => Record<string, unknown> }
type SchemaLike = { _def?: SchemaDef }

// Reads an object schema's keys through the optional/default/effects wrappers.
function schemaKeys(schema: SchemaLike | undefined): string[] {
  let current = schema
  for (let depth = 0; current?._def && depth < 8; depth++) {
    const def: SchemaDef = current._def
    if (def.typeName === 'ZodObject' && def.shape) return Object.keys(def.shape())
    current = def.innerType ?? def.schema
  }
  return []
}

/** The props each Velloc catalog component accepts (F-1). */
export const vellocCatalogPropNames: CatalogPropNames = new Map(
  [...vellocCatalog.components.values()].map(component => [
    component.name,
    new Set(schemaKeys(component.schema as unknown as SchemaLike)),
  ]),
)
