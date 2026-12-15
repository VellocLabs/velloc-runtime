// The composer context popover's breakdown (F-3): the window by category,
// the tools held back from the model, and the lists behind the categories.
// Measured by the runtime through the session rail's `loadContextPanel`.
import * as React from 'react'
import { ChevronRightIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useSessionRail } from '@/components/assistant-ui/session-rail-context'
import type { ContextPanelFigures } from '../../engine/contextPanel'
import { baseName } from '../../utils/paths'
import {
  contextRowViews,
  formatPercent,
  formatTokens,
  type ContextRowView,
  type ContextSwatch,
} from './layout/contextCardModel'
import { useLocale, useT } from './i18n'
import type { MessageKey } from './i18n/messages/en'

const SWATCH_CLASS: Record<ContextSwatch, string> = {
  c1: 'bg-context-1',
  c2: 'bg-context-2',
  c3: 'bg-context-3',
  c4: 'bg-context-4',
  other: 'bg-context-other',
  free: 'bg-muted',
}

const ROW_LABEL: Record<ContextRowView['key'], MessageKey> = {
  mcpTools: 'contextBreakdown.mcpTools',
  systemTools: 'contextBreakdown.systemTools',
  messages: 'contextBreakdown.messages',
  memoryFiles: 'contextBreakdown.memoryFiles',
  systemPrompt: 'contextBreakdown.systemPrompt',
  skills: 'contextBreakdown.skills',
  mcpInstructions: 'contextBreakdown.mcpInstructions',
  free: 'contextBreakdown.free',
}

/** Rows whose label carries an explanation on hover. */
const ROW_HINT: Partial<Record<ContextRowView['key'], MessageKey>> = {
  mcpTools: 'contextBreakdown.mcpToolsHint',
  memoryFiles: 'contextBreakdown.memoryFilesHint',
  skills: 'contextBreakdown.skillsHint',
  mcpInstructions: 'contextBreakdown.mcpInstructionsHint',
}

const LINE_CLASS = 'flex h-7 min-w-0 items-center gap-2 text-[13px]'

/**
 * The thread's measured breakdown while `open`: read when the popover opens
 * and again whenever the rail's refresh key, the window choice or the model
 * changes. Null before the first message, while measuring, or when the
 * session cannot be measured.
 */
export function useContextPanelFigures(
  open: boolean,
  windowChoice: number | 'auto',
  modelId: string | undefined,
): ContextPanelFigures | null {
  const rail = useSessionRail()
  const load = rail?.started ? rail.loadContextPanel : undefined
  const refreshKey = `${rail?.refreshKey ?? ''}|${windowChoice}|${modelId ?? ''}`
  // Tagged with the key they were measured for: a breakdown for another
  // model or window is never shown while the new one is measured.
  const [measured, setMeasured] = React.useState<{ key: string; figures: ContextPanelFigures | null } | null>(null)
  React.useEffect(() => {
    if (!open || !load) return
    let live = true
    void load().then(
      next => {
        if (live) setMeasured({ key: refreshKey, figures: next })
      },
      () => {
        if (live) setMeasured({ key: refreshKey, figures: null })
      },
    )
    return () => {
      live = false
    }
  }, [open, load, refreshKey])
  return load && measured?.key === refreshKey ? measured.figures : null
}

/**
 * The live usage `usedTokens` over a track `spanTokens` wide — the model's
 * window under the handle, else the measured window — split into the used
 * categories by their measured shares.
 */
export function BreakdownBar({
  figures,
  usedTokens,
  spanTokens,
  label,
}: {
  figures: ContextPanelFigures
  usedTokens: number
  spanTokens: number
  label: string
}) {
  const views = contextRowViews(figures)
  const usedPct = spanTokens > 0 ? Math.min(100, Math.max(0, (usedTokens / spanTokens) * 100)) : 0
  const share = (tokens: number) => (figures.usedTokens > 0 ? (tokens / figures.usedTokens) * usedPct : 0)
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(usedPct)}
      className="flex h-1.5 w-full gap-px overflow-hidden rounded-full bg-muted"
      data-testid="composer-context-breakdown-bar"
    >
      {views.used.map(row => (
        <span
          key={row.key}
          className={cn('h-full transition-[width] duration-300', SWATCH_CLASS[row.swatch])}
          style={{ width: `${share(row.tokens)}%`, minWidth: row.tokens > 0 ? 2 : 0 }}
        />
      ))}
    </div>
  )
}

function Label({ text, hint }: { text: string; hint?: string }) {
  if (!hint) return <span className="min-w-0 flex-1 truncate">{text}</span>
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="min-w-0 flex-1 truncate">
          <span className="underline decoration-dotted underline-offset-4">{text}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="left" className="max-w-64">
        {hint}
      </TooltipContent>
    </Tooltip>
  )
}

function Figures({ tokens, percent, locale }: { tokens: number; percent: string; locale: string }) {
  return (
    <>
      <span className="w-14 shrink-0 text-end text-muted-foreground tabular-nums">{formatTokens(tokens, locale)}</span>
      <span className="w-14 shrink-0 text-end tabular-nums">{percent}</span>
    </>
  )
}

function ListSection({
  testId,
  label,
  items,
  locale,
}: {
  testId: string
  label: string
  items: { name: string; detail?: string; tokens: number }[]
  locale: string
}) {
  const [open, setOpen] = React.useState(false)
  return (
    <div data-testid={testId}>
      <button
        type="button"
        aria-expanded={open}
        disabled={items.length === 0}
        onClick={() => setOpen(!open)}
        className={cn(
          LINE_CLASS,
          '-mx-1 w-[calc(100%+0.5rem)] rounded-md px-1 text-start outline-none hover:bg-highlight focus-visible:focus-ring disabled:hover:bg-transparent',
        )}
      >
        <ChevronRightIcon
          aria-hidden
          strokeWidth={1.75}
          className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')}
        />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className="shrink-0 text-muted-foreground tabular-nums">{items.length}</span>
      </button>
      {open ? (
        <ul className="ms-5 flex max-h-48 flex-col overflow-y-auto">
          {items.map(item => (
            <li
              key={`${item.detail ?? ''}/${item.name}`}
              className="flex h-6 min-w-0 items-center gap-2 text-[12px]"
              title={item.detail}
            >
              <span className="min-w-0 flex-1 truncate">{item.name}</span>
              <span className="shrink-0 text-muted-foreground tabular-nums">{formatTokens(item.tokens, locale)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

/** One row per used category, the free space, the deferred tools, then the lists. */
export function ContextBreakdownRows({ figures }: { figures: ContextPanelFigures }) {
  const t = useT()
  const locale = useLocale()
  const views = contextRowViews(figures)
  return (
    <TooltipProvider delayDuration={400}>
      <div className="border-t px-4 py-2.5" data-testid="composer-context-breakdown">
        {views.used.map(row => (
          <div key={row.key} data-testid={`composer-context-row-${row.key}`} className={LINE_CLASS}>
            <span aria-hidden className={cn('size-2.5 shrink-0 rounded-[3px]', SWATCH_CLASS[row.swatch])} />
            <Label text={t(ROW_LABEL[row.key])} hint={ROW_HINT[row.key] ? t(ROW_HINT[row.key]!) : undefined} />
            <Figures tokens={row.tokens} percent={formatPercent(row.percent)} locale={locale} />
          </div>
        ))}
        {views.reserve.map(row => (
          <div key={row.key} data-testid={`composer-context-row-${row.key}`} className={LINE_CLASS}>
            <span aria-hidden className={cn('size-2.5 shrink-0 rounded-[3px] border border-border', SWATCH_CLASS[row.swatch])} />
            <Label text={t(ROW_LABEL[row.key])} />
            <Figures tokens={row.tokens} percent={formatPercent(row.percent)} locale={locale} />
          </div>
        ))}
        {figures.deferredMcpTokens > 0 ? (
          <div data-testid="composer-context-row-deferredMcp" className={LINE_CLASS}>
            <span aria-hidden className="size-2.5 shrink-0 rounded-[3px] bg-muted-foreground/35" />
            <Label text={t('contextBreakdown.deferredMcp')} hint={t('contextBreakdown.deferredHint')} />
            <Figures tokens={figures.deferredMcpTokens} percent="—" locale={locale} />
          </div>
        ) : null}
        {figures.deferredSystemTokens > 0 ? (
          <div data-testid="composer-context-row-deferredSystem" className={LINE_CLASS}>
            <span aria-hidden className="size-2.5 shrink-0 rounded-[3px] bg-muted-foreground/35" />
            <Label text={t('contextBreakdown.deferredSystem')} hint={t('contextBreakdown.deferredHint')} />
            <Figures tokens={figures.deferredSystemTokens} percent="—" locale={locale} />
          </div>
        ) : null}
      </div>
      <div className="border-t px-4 py-2.5">
        <ListSection
          testId="composer-context-list-mcp"
          label={t('contextBreakdown.mcpTools')}
          items={figures.mcpTools.map(tool => ({ name: tool.name, detail: tool.serverName, tokens: tool.tokens }))}
          locale={locale}
        />
        <ListSection
          testId="composer-context-list-memory"
          label={t('contextBreakdown.memoryFiles')}
          items={figures.memoryFiles.map(file => ({ name: baseName(file.path), detail: file.path, tokens: file.tokens }))}
          locale={locale}
        />
        <ListSection
          testId="composer-context-list-skills"
          label={t('contextBreakdown.skills')}
          items={figures.skills.map(skill => ({ name: skill.name, tokens: skill.tokens }))}
          locale={locale}
        />
        {figures.deferredMcpTools.length > 0 ? (
          <ListSection
            testId="composer-context-list-deferred"
            label={t('contextBreakdown.deferredMcp')}
            items={figures.deferredMcpTools.map(tool => ({ name: tool.name, detail: tool.serverName, tokens: tool.tokens }))}
            locale={locale}
          />
        ) : null}
      </div>
    </TooltipProvider>
  )
}
