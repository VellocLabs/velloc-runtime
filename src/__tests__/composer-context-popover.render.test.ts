// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import {
  ComposerTokenUsage,
  TokenUsageIndicator,
  TokenUsageProvider,
} from '../browser/webview/TokenUsageIndicator'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { Message, StreamRecord } from '../runtime/RuntimeTypes'
import type { BrowserLlmCatalog } from '../browser/bridge/browserBridgeProtocol'
import { createConfiguredModelCatalog } from '../browser/webview/modelCatalog'
import { resetEntryResolutions } from '../config/nexusModelConfig/modelEntryResolution'

/**
 * The composer context ring's popover: Compact follows `canCompact` and calls `onCompact` once; provider quota
 * never renders here. The trigger carries the last turn's cache ratio, and at 0% its cache segments are absent.
 */

afterEach(cleanup)

type RingProps = {
  canCompact?: boolean
  onCompact?: () => void
  messages?: Message[]
  liveEvents?: StreamRecord[]
  isStreaming?: boolean
}

function assistant(usage: Record<string, number>): Message {
  return {
    type: 'assistant',
    uuid: `a-${Math.random()}`,
    message: { role: 'assistant', content: [], model: 'm', usage },
  } as unknown as Message
}

function mountRing(props: RingProps) {
  render(
    createElement(
      TooltipProvider,
      null,
      createElement(TokenUsageIndicator, {
      messages: [],
      liveEvents: [],
      modelId: undefined,
      isStreaming: false,
      ...props,
      } as Parameters<typeof TokenUsageIndicator>[0]),
    ),
  )
  return screen.getByTestId('composer-context-usage')
}

function renderRing(props: RingProps) {
  fireEvent.click(mountRing(props))
  return screen.getByTestId('composer-context-popover')
}

/** Focus opens a Radix tooltip at once (hover waits out a delay). */
function hoverSummary(trigger: HTMLElement): HTMLElement {
  fireEvent.focus(trigger)
  return screen.getByTestId('composer-context-tooltip')
}

describe('composer context popover', () => {
  it('draws the ring at a 14.4px diameter with a 2px stroke', () => {
    const svg = mountRing({}).querySelector('svg')!
    expect(svg.getAttribute('width')).toBe('14.4')
    expect(svg.getAttribute('height')).toBe('14.4')
    expect(svg.querySelector('circle')!.getAttribute('stroke-width')).toBe('2')
  })

  // A mounted-but-hidden thread (another session in front): the popover and
  // the tooltip are portaled to <body>, and left open behind a display:none
  // anchor they jump to the window's top-left corner. They close instead,
  // and stay closed when the thread comes back.
  it('closes the popover and the tooltip while the thread is hidden', () => {
    const element = (isForeground: boolean) =>
      createElement(
        TooltipProvider,
        null,
        createElement(TokenUsageIndicator, {
          messages: [],
          liveEvents: [],
          modelId: undefined,
          isStreaming: false,
          isForeground,
        } as Parameters<typeof TokenUsageIndicator>[0]),
      )
    const { rerender } = render(element(true))
    const trigger = screen.getByTestId('composer-context-usage')
    fireEvent.click(trigger)
    expect(screen.queryByTestId('composer-context-popover')).not.toBeNull()
    rerender(element(false))
    expect(screen.queryByTestId('composer-context-popover')).toBeNull()
    expect(screen.queryByTestId('composer-context-tooltip')).toBeNull()
    rerender(element(true))
    expect(screen.queryByTestId('composer-context-popover')).toBeNull()
  })

  it('disables Compact session while a turn runs', () => {
    const onCompact = vi.fn()
    renderRing({ canCompact: false, onCompact })
    const button = screen.getByTestId('composer-compact-session')
    expect((button as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(button)
    expect(onCompact).not.toHaveBeenCalled()
  })

  it('runs Compact session once when the session is stopped', () => {
    const onCompact = vi.fn()
    renderRing({ canCompact: true, onCompact })
    const button = screen.getByTestId('composer-compact-session')
    expect((button as HTMLButtonElement).disabled).toBe(false)
    expect(button.textContent).toBe('Compact session')
    fireEvent.click(button)
    expect(onCompact).toHaveBeenCalledTimes(1)
  })

  it('says when the session last compacted, and nothing before its first compact', () => {
    renderRing({ canCompact: true, onCompact: () => {} })
    expect(screen.queryByTestId('composer-last-compacted')).toBeNull()
    cleanup()
    const boundary = (at: number) =>
      ({ type: 'system', subtype: 'compact_boundary', timestamp: new Date(at).toISOString() }) as unknown as Message
    renderRing({
      canCompact: true,
      onCompact: () => {},
      messages: [boundary(Date.now() - 60 * 60_000), boundary(Date.now() - 14 * 60_000)],
    })
    expect(screen.getByTestId('composer-last-compacted').textContent).toBe('Compacted 14 minutes ago')
  })

  it('asks for fresh figures when the popover opens, with no usage read yet', () => {
    const onPlanUsageOpen = vi.fn()
    render(
      createElement(
        TooltipProvider,
        null,
        createElement(TokenUsageProvider, {
          value: {
            messages: [],
            liveEvents: [],
            modelId: undefined,
            isStreaming: false,
            onPlanUsageOpen,
          },
          children: createElement(ComposerTokenUsage, {}),
        }),
      ),
    )
    fireEvent.click(screen.getByTestId('composer-context-usage'))
    expect(onPlanUsageOpen).toHaveBeenCalledTimes(1)
  })

  it('carries no provider quota or money figures, used up or not', () => {
    render(
      createElement(
        TooltipProvider,
        null,
        createElement(TokenUsageProvider, {
          value: {
            messages: [],
            liveEvents: [],
            modelId: undefined,
            isStreaming: false,
            planUsage: {
              windows: [{ kind: 'five_hour', usedPercent: 100 }],
              amounts: [{ kind: 'balance', amount: 0, currency: 'USD' }],
            },
          },
          children: createElement(ComposerTokenUsage, {}),
        }),
      ),
    )
    const trigger = screen.getByTestId('composer-context-usage')
    expect(trigger.className).not.toContain('text-destructive')
    expect(trigger.getAttribute('aria-label')).toMatch(/^Context \d+% used$/)
    const tooltip = hoverSummary(trigger)
    expect(tooltip.textContent).not.toContain('5-hour')
    expect(tooltip.textContent).not.toContain('Credit balance')
    fireEvent.click(trigger)
    expect(screen.getByTestId('composer-context-popover')).toBeTruthy()
    expect(screen.queryByTestId('composer-plan-usage')).toBeNull()
  })

  it('lays the card out at 13px regular weight with a 24rem floor that yields to the viewport cap', () => {
    const popover = renderRing({})
    expect(popover.className).toContain('min-w-[min(24rem,calc(100vw_-_2rem))]')
    expect(popover.className).toContain('max-w-[calc(100vw-2rem)]')
    expect(popover.className).toContain('text-[13px]')
    expect(popover.className).toContain('font-normal')
    const bars = popover.querySelectorAll('[role="progressbar"]')
    expect(bars.length).toBe(1)
    for (const bar of bars) {
      expect((bar.firstElementChild as HTMLElement).className).toContain('bg-info')
    }
  })

  it('keeps the destructive fill distinct from the normal blue', () => {
    const popover = renderRing({
      isStreaming: true,
      liveEvents: [
        {
          type: 'stream_event',
          event: { type: 'message_start', message: { usage: { input_tokens: 190_000 } } },
        },
      ] as unknown as StreamRecord[],
    })
    const bars = popover.querySelectorAll('[role="progressbar"]')
    const contextFill = bars[0].firstElementChild as HTMLElement
    expect(contextFill.className).toContain('bg-destructive')
    expect(contextFill.className).not.toContain('bg-info')
  })

  it('grows the card to fit its rows, wrapping only at the viewport cap', () => {
    const popover = renderRing({})
    expect(popover.className).not.toMatch(/(^|\s)w-80(\s|$)/)
    expect(popover.className).toContain('max-w-[calc(100vw-2rem)]')
    // A forced nowrap pushes a row's figure out of a card held at the cap
    // (narrow window, remote client, long translation); rows must wrap there.
    expect(popover.className).not.toContain('whitespace-nowrap')
  })

})

describe('composer context trigger — last-turn cache ratio', () => {
  // Session-wide this is 30 / 140 ≈ 21%; the last turn alone is 75%.
  const messages = [
    assistant({ input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 0 }),
    assistant({
      input_tokens: 10,
      output_tokens: 5,
      cache_read_input_tokens: 30,
      cache_creation_input_tokens: 0,
    }),
  ]

  it("shows the last turn's ratio — not the session's — beside the ring", () => {
    const trigger = mountRing({ messages })
    expect(screen.getByTestId('composer-cache-ratio').textContent).toBe('75%')
    expect(trigger.getAttribute('aria-label')).toMatch(
      /^Context \d+% used · last turn 75% cached$/,
    )
  })

  /** The tooltip's lines by test id, de-duplicated — Radix renders the
   *  content twice (visible + the screen-reader copy). */
  function tooltipLine(tooltip: HTMLElement, id: string): string | undefined {
    const texts = [...new Set(Array.from(tooltip.querySelectorAll(`[data-testid="${id}"]`))
      .map((line) => line.textContent ?? ''))]
    expect(texts.length).toBeLessThanOrEqual(1)
    return texts[0]
  }

  it('without a plan, context leads and no quota or money line renders', () => {
    const tooltip = hoverSummary(mountRing({ messages }))
    expect(tooltipLine(tooltip, 'composer-plan-tooltip-line')).toBeUndefined()
    expect(tooltipLine(tooltip, 'composer-money-tooltip-line')).toBeUndefined()
    expect(tooltipLine(tooltip, 'composer-context-tooltip-line')).toMatch(/^Context /)
  })

  it('omits the cache segment and tooltip line when the last turn is 0%', () => {
    const trigger = mountRing({
      messages: [
        assistant({ input_tokens: 10, cache_read_input_tokens: 90 }),
        assistant({ input_tokens: 100, output_tokens: 5 }),
      ],
    })
    expect(screen.queryByTestId('composer-cache-ratio')).toBeNull()
    expect(trigger.getAttribute('aria-label')).toMatch(/^Context \d+% used$/)
    expect(hoverSummary(trigger).textContent).not.toContain('cache')
  })

  it("reads the in-flight turn's usage while streaming", () => {
    mountRing({
      messages,
      isStreaming: true,
      liveEvents: [
        {
          type: 'stream_event',
          event: {
            type: 'message_start',
            message: {
              usage: {
                input_tokens: 50,
                cache_read_input_tokens: 50,
                cache_creation_input_tokens: 0,
              },
            },
          },
        } as unknown as StreamRecord,
      ],
    })
    expect(screen.getByTestId('composer-cache-ratio').textContent).toBe('50%')
  })
})

// On launch the first catalog often lands before OpenRouter's listing does, so
// it carries no figures for the session's model and the ring reads the 200K
// fallback. The listing's catalog then mirrors the real window into this
// realm's NEXUS_MODEL_CONFIG in place — the ring must re-read it on that new
// catalog, not keep the 200K (red) reading until the session changes.
describe('composer context ring — catalog figures that land after mount', () => {
  // The reported session's shape: an OpenRouter entry the user added, whose
  // id is its own `latest` resolution.
  const modelId = '~deepseek/deepseek-flash-latest'
  const NO_EVENTS: StreamRecord[] = []
  const catalogWith = (contextWindow?: number): BrowserLlmCatalog => ({
    providers: [
      {
        id: 'openrouter',
        label: 'OpenRouter',
        iconSvg: '<svg />',
        enabled: true,
        models: [
          {
            id: modelId,
            label: 'First load',
            enabled: true,
            ...(contextWindow !== undefined ? { contextWindow } : {}),
            entry: {
              kind: 'latest',
              family: modelId,
              familyLabel: 'DeepSeek Flash',
              version: 'latest',
              resolvedId: modelId,
              preview: false,
            },
          },
        ],
        entryFamilies: [],
      },
    ],
  })

  // The mirrored row lives in the shared table; a catalog without figures
  // drops it again.
  afterEach(() => {
    createConfiguredModelCatalog(catalogWith())
    resetEntryResolutions()
  })

  it('re-reads the window when a catalog with the listing arrives', () => {
    // Held across renders: only the catalog changes, as on launch.
    const transcript = [assistant({ input_tokens: 190_000 })]
    const early = createConfiguredModelCatalog(catalogWith())
    const ring = (catalog: BrowserLlmCatalog | null | undefined) =>
      createElement(
        TooltipProvider,
        null,
        createElement(TokenUsageIndicator, {
          messages: transcript,
          liveEvents: NO_EVENTS,
          modelId,
          providerId: 'openrouter',
          catalog,
          isStreaming: false,
        }),
      )
    const { rerender } = render(ring(early))
    fireEvent.click(screen.getByTestId('composer-context-usage'))
    // Measured against the auto-compact threshold: 167k on the 200k default window.
    expect(screen.getByTestId('composer-context-popover').textContent).toContain('190k / 167k')

    const listed = createConfiguredModelCatalog(catalogWith(1_048_576))
    rerender(ring(listed))
    const popover = screen.getByTestId('composer-context-popover')
    // A 1.05M window compacts at its 400k default threshold.
    expect(popover.textContent).toContain('190k / 400k')
    expect(popover.textContent).not.toContain('167k')
  })

  it('does not re-walk the transcript when a catalog arrives — it is a new object on every state push', () => {
    // Worker snapshots are structured-cloned, so `catalog` changes identity
    // whether or not its figures did. The O(messages) usage walk must key on
    // the transcript alone: count reads of the held array.
    let reads = 0
    const transcript = new Proxy([assistant({ input_tokens: 190_000 })], {
      get(target, key, receiver) {
        reads += 1
        return Reflect.get(target, key, receiver)
      },
    })
    const ring = (catalog: BrowserLlmCatalog | null | undefined) =>
      createElement(
        TooltipProvider,
        null,
        createElement(TokenUsageIndicator, {
          messages: transcript,
          liveEvents: NO_EVENTS,
          modelId,
          providerId: 'openrouter',
          catalog,
          isStreaming: false,
        }),
      )
    const { rerender } = render(ring(createConfiguredModelCatalog(catalogWith())))
    expect(reads).toBeGreaterThan(0)
    const afterMount = reads
    rerender(ring(createConfiguredModelCatalog(catalogWith())))
    rerender(ring(createConfiguredModelCatalog(catalogWith())))
    expect(reads).toBe(afterMount)
  })
})
