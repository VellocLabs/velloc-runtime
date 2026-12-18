import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import type { Message, StreamRecord } from '../../runtime/RuntimeTypes'
import type { BrowserLlmCatalog } from '../bridge/browserBridgeProtocol'
import { tokenWarningLevel } from '../../engine/tokenCounts'
import { contextUsageShares } from '../../engine/contextWindow'
import {
  isAssistantMessage,
  SYSTEM_SUBTYPE_COMPACT_BOUNDARY,
} from '../../runtime/VercelModelConstants'
import { activityAge } from './childSessionStatus'
import { contextMeasureWindow, contextTokensUsed, liveTurnUsage } from './contextUsage'
import { getCacheRatio } from '../../utils/cacheUsage'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { ZapIcon } from 'lucide-react'
import { ProgressBar, UsageRing } from './UsageMeters'
import { useT } from './i18n'
import {
  thresholdForChoice,
  fixedWindowOptions,
  type WindowChoice,
} from '../../context/compaction/windowChoice'
import type { AutoCompactView } from '../worker/workerProtocol'
import { AutoCompactPicker } from './AutoCompactPicker'
import { BreakdownBar, ContextBreakdownRows, useContextPanelFigures } from './ContextBreakdown'
import type { PlanUsageSnapshot } from '../../models/usage/planUsage'

import { compactTokenCount } from '../../utils/taskRunStats'

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : undefined
}

function getLatestTranscriptUsage(
  messages: Message[],
): Record<string, unknown> | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]
    if (isAssistantMessage(msg)) {
      const usage = asRecord((msg.message as { usage?: unknown } | undefined)?.usage)
      if (usage) return usage
    }
  }
  return undefined
}

function numOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

export type TokenUsageContextValue = {
  messages: Message[]
  liveEvents: StreamRecord[]
  modelId: string | undefined
  providerId?: string | undefined
  /**
   * The configured catalog the window's figures were mirrored from. Read
   * only as a change signal — see TokenUsageIndicator's `catalog`.
   */
  catalog?: BrowserLlmCatalog | null
  isStreaming: boolean
  /**
   * The current provider's plan quota windows (5-hour, weekly, …), shown by
   * `ComposerProviderUsage`. Absent — the provider reports none, or nothing
   * has fetched them — leaves the model name a plain label.
   */
  planUsage?: PlanUsageSnapshot
  /** The active model is a free one — picks the part of `planUsage` that
   *  meters it (`usageForModel`) for the limit-reached warning. */
  modelFree?: boolean
  /** The popover opened: the figures are worth re-reading (the runtime
   *  throttles). */
  onPlanUsageOpen?: () => void
  /** The user's auto-compact switch and window for this model (worker
   *  snapshot). Absent = on, at the model's own window. */
  autoCompact?: AutoCompactView
  /** Save (tokens) or clear (`'auto'`) the active model's window — the
   *  popover's "Auto-compact at" picker. Absent = no picker (read-only thread). */
  onSetAutoCompactWindow?: (value: WindowChoice) => void
}

const TokenUsageContext = createContext<TokenUsageContextValue | null>(null)

/** The thread's token-usage inputs; null outside a provider. */
export function useTokenUsageContext(): TokenUsageContextValue | null {
  return useContext(TokenUsageContext)
}

export function TokenUsageProvider({
  value,
  children,
}: {
  value: TokenUsageContextValue
  children: React.ReactNode
}) {
  return (
    <TokenUsageContext.Provider value={value}>
      {children}
    </TokenUsageContext.Provider>
  )
}

/**
 * Live output-token count for the in-flight turn, read off the same
 * `TokenUsageContext` the composer indicator uses. Returns 0 when there is no
 * provider (tests) or no live usage yet. Used by the conversation
 * running-indicator's status text ("… · 1.8k tokens").
 */
export function useLiveTurnOutputTokens(): number {
  const ctx = useContext(TokenUsageContext)
  // liveTurnUsage is an O(liveEvents) scan; memoize on the context identity so a
  // re-render that isn't driven by new events (e.g. the indicator's 1s verb
  // tick) doesn't rescan. Mirrors TokenUsageIndicator's own useMemo.
  const live = useMemo(
    () => (ctx ? liveTurnUsage(ctx.liveEvents) : undefined),
    [ctx],
  )
  return numOrZero(live?.output_tokens)
}

export function ComposerTokenUsage({
  className,
  canCompact,
  onCompact,
  isForeground,
}: {
  className?: string
  /** The session is stopped, so the popover's Compact session may run. */
  canCompact?: boolean
  onCompact?: () => void
  /** False while the thread is hidden — see TokenUsageIndicator. */
  isForeground?: boolean
}) {
  const ctx = useContext(TokenUsageContext)
  if (!ctx) return null
  return (
    <TokenUsageIndicator
      messages={ctx.messages}
      liveEvents={ctx.liveEvents}
      modelId={ctx.modelId}
      providerId={ctx.providerId}
      onPlanUsageOpen={ctx.onPlanUsageOpen}
      catalog={ctx.catalog}
      isStreaming={ctx.isStreaming}
      autoCompact={ctx.autoCompact}
      onSetAutoCompactWindow={ctx.onSetAutoCompactWindow}
      canCompact={canCompact}
      onCompact={onCompact}
      className={className}
      isForeground={isForeground}
    />
  )
}

/**
 * The latest turn's cache ratio as a whole percent: the live turn while it
 * streams, else the newest assistant usage in the transcript. This — not the
 * session total — is what the composer shows next to the context ring.
 */
function getLastTurnCachePct(
  messages: Message[],
  liveEvents: StreamRecord[],
  isStreaming: boolean,
): number {
  const live = isStreaming ? liveTurnUsage(liveEvents) : undefined
  const usage = live ?? getLatestTranscriptUsage(messages)
  return Math.round(getCacheRatio(usage) * 100)
}

/**
 * Composer context ring with the last turn's cache ratio (hidden at 0%). Hover: a summary;
 * click: a popover with the context bar (by category once measured), the "Auto-compact at"
 * picker, the breakdown rows and lists, the distance to auto-compact with Compact session
 * (only while stopped). The provider's quota is `ComposerProviderUsage`'s, not shown here.
 */
export function TokenUsageIndicator({
  messages,
  liveEvents,
  modelId,
  providerId,
  isStreaming,
  onPlanUsageOpen,
  autoCompact,
  onSetAutoCompactWindow,
  canCompact = false,
  onCompact,
  className,
  isForeground = true,
}: {
  messages: Message[]
  liveEvents: StreamRecord[]
  modelId: string | undefined
  providerId?: string | undefined
  /**
   * The configured catalog: a render trigger, not an input (`NEXUS_MODEL_CONFIG` is mutated
   * in place when a later catalog arrives), so a new one re-reads the context window.
   */
  catalog?: BrowserLlmCatalog | null
  isStreaming: boolean
  /** See TokenUsageContextValue.onPlanUsageOpen. */
  onPlanUsageOpen?: () => void
  /** See TokenUsageContextValue.autoCompact. */
  autoCompact?: AutoCompactView
  onSetAutoCompactWindow?: (value: WindowChoice) => void
  /** The session is stopped, so a manual compact may start now. */
  canCompact?: boolean
  onCompact?: () => void
  className?: string
  /** False while this thread is mounted but hidden (another session is in
   *  front). The popover and tooltip are portaled to <body>, so left open
   *  they would stay on screen with a `display:none` anchor — measured as a
   *  zero rect, which pins them to the window's top-left corner. */
  isForeground?: boolean
}) {
  const t = useT()
  const lastCompactedAt = useMemo(() => lastCompactTime(messages), [messages])
  const [open, setOpenState] = useState(false)
  // Also re-reads the provider's usage: after a failed read the model name
  // has no button to retry from.
  const setOpen = (next: boolean) => {
    if (next && !open) onPlanUsageOpen?.()
    setOpenState(next)
  }
  const [tooltipOpen, setTooltipOpen] = useState(false)
  // Hidden thread: close both (see `isForeground`), so switching back does
  // not resurrect them either.
  useEffect(() => {
    if (isForeground) return
    setOpenState(false)
    setTooltipOpen(false)
  }, [isForeground])
  // The trigger's threshold at the user's window (settings / `/autocompact`)
  // when one is set. The test-only `autoCompactTokenThreshold` override lives
  // in worker settings the composer does not see.
  const savedChoice: WindowChoice = autoCompact?.windowTokens ?? 'auto'
  // The value just picked until the snapshot carries it (or the save fails),
  // so the picker does not jump back.
  const [pendingChoice, setPendingChoice] = useState<WindowChoice | null>(null)
  const saveError = autoCompact?.saveError
  useEffect(() => {
    if (pendingChoice === null) return
    if (pendingChoice === savedChoice) {
      setPendingChoice(null)
      return
    }
    // A save the snapshot never reflects (failed, or another file decides)
    // stops holding the picker after a moment.
    const timer = setTimeout(() => setPendingChoice(null), 3_000)
    return () => clearTimeout(timer)
  }, [pendingChoice, savedChoice, saveError])
  const shownChoice = pendingChoice ?? savedChoice
  const autoCompactThreshold = thresholdForChoice(shownChoice, modelId, providerId)
  const autoCompactOn = autoCompact?.enabled !== false
  // The picker shows only where a save can take effect, or — read-only — to
  // name a window another settings file decides.
  const showPicker =
    !!onSetAutoCompactWindow
    && !!autoCompact?.canSave
    && autoCompactOn
    && fixedWindowOptions(modelId, providerId).length > 0
  const pickerLocked = !!autoCompact?.lockedBy
  const commitChoice = (choice: WindowChoice) => {
    setPendingChoice(choice)
    onSetAutoCompactWindow?.(choice)
  }
  // The measured breakdown (bar segments and rows); null falls back to the
  // single-colour bar.
  const figures = useContextPanelFigures(open && isForeground, savedChoice, modelId)
  // The O(messages) walk, keyed on what it reads alone. A catalog arriving is
  // no reason to re-run it — worker snapshots are structured-cloned, so the
  // catalog is a new object on every state push, changed or not.
  const used = useMemo(() => contextTokensUsed(messages, liveEvents), [messages, liveEvents])
  // The ring, its tooltip and the popover's headline measure usage against
  // the point auto-compaction fires (auto too; the model's window only while
  // compaction is off): 200k used reads 50% at a 1M model's 400k auto
  // threshold.
  const effectiveWindow = contextMeasureWindow(modelId, providerId, autoCompact, shownChoice)
  const { pct, warning, untilAutoCompact } = useMemo(() => {
    const { usedPercentage } = contextUsageShares(used, effectiveWindow)
    return {
      pct: usedPercentage,
      warning: tokenWarningLevel(used, {
        modelOptions: { contextWindowSize: effectiveWindow },
      }),
      untilAutoCompact: Math.max(0, autoCompactThreshold - used),
    }
  }, [used, effectiveWindow, autoCompactThreshold])

  const cachePct = useMemo(
    () => getLastTurnCachePct(messages, liveEvents, isStreaming),
    [messages, liveEvents, isStreaming],
  )
  const showCache = cachePct > 0

  const barTone =
    warning === 'danger'
      ? 'destructive'
      : warning === 'warning'
        ? 'warning'
        : 'normal'

  // Minute-grained "compacted … ago"; a render-time clock is fresh enough.
  const now = Date.now()

  const fraction = {
    used: compactTokenCount(used),
    window: compactTokenCount(effectiveWindow),
    pct: pct.toFixed(0),
  }
  const triggerLabel = showCache
    ? t('tokenUsage.contextUsedCached', {
        pct: fraction.pct,
        cachePct: String(cachePct),
      })
    : t('tokenUsage.contextUsed', { pct: fraction.pct })

  return (
    <Popover open={open && isForeground} onOpenChange={setOpen}>
      <Tooltip open={tooltipOpen && isForeground} onOpenChange={setTooltipOpen}>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              className={cn(
                'group flex h-[29px] items-center justify-center gap-1.5 rounded-lg cursor-pointer select-none transition-colors',
                'hover:bg-highlight hover:text-accent-foreground',
                showCache ? 'pl-2.5 pr-[5px]' : 'w-6',
                isStreaming && 'animate-pulse',
                className,
              )}
              aria-label={triggerLabel}
              data-testid="composer-context-usage"
            >
              {showCache && (
                <span
                  className="flex items-center gap-1 text-xs font-medium tabular-nums text-muted-foreground group-hover:text-accent-foreground"
                  aria-hidden="true"
                  data-testid="composer-cache-ratio"
                >
                  <ZapIcon className="size-3 shrink-0 opacity-70" />
                  {t('tokenUsage.percent', { pct: String(cachePct) })}
                </span>
              )}
              <UsageRing fillPercent={pct} level={warning} />
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        {/* The hover summary yields to the open popover, which says more. */}
        {!open && (
          <TooltipContent
            side="bottom"
            align="end"
            className="text-xs"
            data-testid="composer-context-tooltip"
          >
            <div
              className="font-medium tabular-nums"
              data-testid="composer-context-tooltip-line"
            >
              {t('tokenUsage.contextSummary', fraction)}
              {showCache && (
                <span data-testid="composer-cache-summary">
                  {' · '}
                  {t('tokenUsage.cacheHeadline', { pct: String(cachePct) })}
                </span>
              )}
            </div>
          </TooltipContent>
        )}
      </Tooltip>
      <PopoverContent
        side="top"
        align="end"
        // Every row is one label and one figure: the card grows to fit
        // instead of wrapping "886k until auto-compact" or "Weekly · all
        // models" in two. The Radix popper wrapper is `min-width:
        // max-content`, so w-auto already lays each row out on one line; at
        // the viewport cap (a narrow window, the remote client, a long
        // translation) rows wrap, so the 24rem floor yields to the cap.
        className="w-auto min-w-[min(24rem,calc(100vw_-_2rem))] max-w-[calc(100vw-2rem)] max-h-[var(--radix-popover-content-available-height)] overflow-y-auto p-0 text-[13px] font-normal leading-5"
        data-testid="composer-context-popover"
      >
        <div className="space-y-2.5 px-4 py-3.5">
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-muted-foreground">
              {t('tokenUsage.contextWindow')}
            </span>
            <span
              className={cn(
                'tabular-nums',
                barTone === 'destructive'
                  ? 'text-destructive'
                  : barTone === 'warning'
                    ? 'text-warning'
                    : 'text-muted-foreground',
              )}
              data-testid="composer-context-fraction"
            >
              {t('tokenUsage.contextFraction', fraction)}
            </span>
          </div>
          {/* One bar: by category once measured, else a single colour. Both
              span the window usage is measured against, so full is compaction. */}
          {figures ? (
            <BreakdownBar
              figures={figures}
              usedTokens={used}
              spanTokens={effectiveWindow}
              label={t('tokenUsage.contextWindow')}
            />
          ) : (
            <ProgressBar
              pct={pct}
              tone={barTone}
              label={t('tokenUsage.contextWindow')}
            />
          )}
          {showPicker && (
            <AutoCompactPicker
              modelId={modelId}
              providerId={providerId}
              value={shownChoice}
              usedTokens={used}
              disabled={pickerLocked}
              onChoose={commitChoice}
            />
          )}
          {showPicker && pickerLocked && (
            <div
              className="text-xs text-muted-foreground"
              data-testid="composer-auto-compact-locked"
            >
              {t(
                autoCompact?.lockedBy === 'policySettings'
                  ? 'tokenUsage.autoCompactLockedManaged'
                  : autoCompact?.lockedBy === 'flagSettings'
                    ? 'tokenUsage.autoCompactLockedFlag'
                    : 'tokenUsage.autoCompactLockedProject',
              )}
            </div>
          )}
          {showPicker && !pickerLocked && (
            <div
              className="text-xs text-muted-foreground"
              data-testid="composer-auto-compact-hint"
            >
              {t('contextBreakdown.thresholdHint')}
            </div>
          )}
          {showPicker && saveError && (
            <div
              className="text-xs text-destructive"
              data-testid="composer-auto-compact-error"
            >
              {t('tokenUsage.autoCompactSaveFailed', { error: saveError })}
            </div>
          )}
        </div>
        {figures && <ContextBreakdownRows figures={figures} />}
        <div className="space-y-2 border-t px-4 py-3">
          <div className="flex items-center justify-between gap-3">
            <span
              className={cn(
                'tabular-nums',
                autoCompactOn && untilAutoCompact === 0 && 'text-warning',
              )}
              data-testid="composer-until-auto-compact"
            >
              {!autoCompactOn
                ? t('tokenUsage.autoCompactOff')
                : untilAutoCompact === 0
                  ? t('tokenUsage.autoCompactNextMessage')
                  : t('tokenUsage.untilAutoCompact', {
                      amount: compactTokenCount(untilAutoCompact),
                    })}
            </span>
            {onCompact && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={!canCompact}
                data-testid="composer-compact-session"
                onClick={() => {
                  setOpen(false)
                  onCompact()
                }}
              >
                {t('tokenUsage.compactSession')}
              </Button>
            )}
          </div>
          {lastCompactedAt !== undefined && (
            <div className="text-muted-foreground" data-testid="composer-last-compacted">
              {t('tokenUsage.lastCompacted', { age: activityAge(lastCompactedAt, now, t) })}
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}

/** When the session last compacted: the newest compact boundary's time. */
function lastCompactTime(messages: readonly Message[]): number | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i] as { subtype?: unknown; timestamp?: unknown }
    if (message.subtype !== SYSTEM_SUBTYPE_COMPACT_BOUNDARY) continue
    const at = typeof message.timestamp === 'string' ? Date.parse(message.timestamp) : NaN
    return Number.isNaN(at) ? undefined : at
  }
  return undefined
}
