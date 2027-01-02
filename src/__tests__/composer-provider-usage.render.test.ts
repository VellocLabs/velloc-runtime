// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { ComposerProviderUsage } from '../browser/webview/ProviderUsageIndicator'
import {
  TokenUsageProvider,
  type TokenUsageContextValue,
} from '../browser/webview/TokenUsageIndicator'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { PlanUsageSnapshot } from '../models/usage/planUsage'

/**
 * The composer's model name as the provider-quota button: a plain label without usage, otherwise a
 * trigger with the 5-hour window's remaining share as a ring, a hover summary and a popover of every figure.
 */

afterEach(cleanup)

type UsageProps = Partial<
  Pick<TokenUsageContextValue, 'planUsage' | 'onPlanUsageOpen' | 'providerId' | 'modelFree'>
>

function element(props: UsageProps, isForeground = true, title?: string) {
  return createElement(
    TooltipProvider,
    null,
    createElement(TokenUsageProvider, {
      value: {
        messages: [],
        liveEvents: [],
        modelId: undefined,
        isStreaming: false,
        ...props,
      },
      children: createElement(ComposerProviderUsage, { label: 'Model X', isForeground, title }),
    }),
  )
}

function mountUsage(props: UsageProps) {
  render(element(props))
  return screen.getByTestId('composer-provider-usage')
}

function openUsage(props: UsageProps) {
  fireEvent.click(mountUsage(props))
  return screen.getByTestId('composer-provider-usage-popover')
}

/** Focus opens a Radix tooltip at once (hover waits out a delay). */
function hoverSummary(trigger: HTMLElement): HTMLElement {
  fireEvent.focus(trigger)
  return screen.getByTestId('composer-provider-usage-tooltip')
}

describe('composer provider usage', () => {
  it('is a plain label when the provider reports no usage', () => {
    for (const props of [{}, { planUsage: { windows: [] } }] as UsageProps[]) {
      render(element(props))
      expect(screen.queryByTestId('composer-provider-usage')).toBeNull()
      expect(screen.getByTestId('composer-effort-model').textContent).toBe('Model X')
      cleanup()
    }
  })

  it("draws the 5-hour window's used share, coloured on the context ring's thresholds", () => {
    const cases: Array<[number, string]> = [
      [25, 'stroke-primary'],
      [80, 'stroke-primary'],
      [85, 'stroke-warning'],
      [95, 'stroke-destructive'],
    ]
    for (const [usedPercent, stroke] of cases) {
      mountUsage({
        planUsage: {
          windows: [
            { kind: 'weekly', usedPercent: 3 },
            { kind: 'five_hour', usedPercent },
          ],
        },
      })
      const arc = screen.getByTestId('composer-provider-usage-ring').querySelectorAll('circle')[1]
      const length = Number(arc.getAttribute('stroke-dasharray'))
      const offset = Number(arc.getAttribute('stroke-dashoffset'))
      expect(1 - offset / length).toBeCloseTo(usedPercent / 100)
      expect(arc.getAttribute('class')).toContain(stroke)
      cleanup()
    }
  })

  it('names the used share for assistive technology', () => {
    const trigger = mountUsage({ planUsage: { windows: [{ kind: 'five_hour', usedPercent: 37 }] } })
    expect(trigger.getAttribute('aria-label')).toBe('Model X · 37% of 5-hour limit used')
  })

  it('has no ring without a 5-hour window', () => {
    mountUsage({ planUsage: { windows: [{ kind: 'weekly', usedPercent: 40 }] } })
    expect(screen.queryByTestId('composer-provider-usage-ring')).toBeNull()
  })

  it('closes the popover and the tooltip while the thread is hidden', () => {
    const props: UsageProps = { planUsage: { windows: [{ kind: 'weekly', usedPercent: 6 }] } }
    const { rerender } = render(element(props))
    fireEvent.click(screen.getByTestId('composer-provider-usage'))
    expect(screen.queryByTestId('composer-provider-usage-popover')).not.toBeNull()
    rerender(element(props, false))
    expect(screen.queryByTestId('composer-provider-usage-popover')).toBeNull()
    expect(screen.queryByTestId('composer-provider-usage-tooltip')).toBeNull()
    rerender(element(props))
    expect(screen.queryByTestId('composer-provider-usage-popover')).toBeNull()
  })

  it('does not reopen by itself when usage goes away and comes back', () => {
    const props: UsageProps = { planUsage: { windows: [{ kind: 'weekly', usedPercent: 6 }] } }
    const { rerender } = render(element(props))
    fireEvent.click(screen.getByTestId('composer-provider-usage'))
    rerender(element({}))
    rerender(element(props))
    expect(screen.getByTestId('composer-provider-usage')).toBeTruthy()
    expect(screen.queryByTestId('composer-provider-usage-popover')).toBeNull()
  })

  it('draws the track alone when nothing is used', () => {
    mountUsage({ planUsage: { windows: [{ kind: 'five_hour', usedPercent: 0 }] } })
    expect(screen.getByTestId('composer-provider-usage-ring').querySelectorAll('circle')).toHaveLength(1)
  })

  it('asks for fresh figures when the popover opens', () => {
    const onPlanUsageOpen = vi.fn()
    openUsage({ onPlanUsageOpen, planUsage: { windows: [{ kind: 'weekly', usedPercent: 6 }] } })
    expect(onPlanUsageOpen).toHaveBeenCalledTimes(1)
  })

  /** The tooltip's lines by test id, de-duplicated — Radix renders the
   *  content twice (visible + the screen-reader copy). */
  function tooltipLine(tooltip: HTMLElement, id: string): string | undefined {
    const texts = [...new Set(Array.from(tooltip.querySelectorAll(`[data-testid="${id}"]`))
      .map((line) => line.textContent ?? ''))]
    expect(texts.length).toBeLessThanOrEqual(1)
    return texts[0]
  }

  it('renders one row per plan window with the plan name', () => {
    const now = Date.now()
    openUsage({
      planUsage: {
        planName: 'Max (5x)',
        windows: [
          { kind: 'five_hour', usedPercent: 37, resetsAt: now + 2 * 3600_000 },
          { kind: 'weekly', usedPercent: 6 },
        ],
      },
    })
    const section = screen.getByTestId('composer-plan-usage')
    expect(section.textContent).toContain('Plan usage limits · Max (5x)')
    expect(section.textContent).toContain('5-hour limit')
    expect(section.textContent).toContain('Resets in 2 hr 0 min')
    expect(section.textContent).toContain('37%')
    expect(section.textContent).toContain('Weekly · all models')
    expect(section.textContent).toContain('6%')
  })

  it('renders money figures — a prepaid balance has no windows, so the section reads Credits', () => {
    openUsage({
      planUsage: {
        windows: [],
        amounts: [
          { kind: 'balance', amount: 95.5, currency: 'USD' },
          { kind: 'spent', amount: 4.5, currency: 'USD', period: 'total' },
        ],
      },
    })
    const section = screen.getByTestId('composer-plan-usage')
    expect(section.textContent).toContain('Credits')
    expect(section.textContent).not.toContain('Plan usage limits')
    expect(screen.getByTestId('composer-plan-amount-balance').textContent).toBe('Credit balance$95.50')
    expect(screen.getByTestId('composer-plan-amount-spent-total').textContent).toBe('Total spent$4.50')
  })

  it('labels a free-request window apart from the plan quota, next to a key limit', () => {
    openUsage({
      planUsage: {
        windows: [
          { kind: 'daily', usedPercent: 25 },
          { kind: 'daily', subject: 'free_requests', usedPercent: 80 },
        ],
        amounts: [
          { kind: 'limit_remaining', amount: 15, currency: 'USD' },
          { kind: 'spent', amount: 1.25, currency: 'USD', period: 'day' },
        ],
      },
    })
    const section = screen.getByTestId('composer-plan-usage')
    expect(section.textContent).toContain('Plan usage limits')
    expect(section.textContent).toContain('Daily limit')
    expect(section.textContent).toContain('Free-model requests today')
    expect(screen.getByTestId('composer-plan-amount-limit_remaining').textContent).toBe('Key limit remaining$15.00')
    expect(screen.getByTestId('composer-plan-amount-spent-day').textContent).toBe('Spent today$1.25')
  })

  it('says why the account balance is missing instead of leaving the key cap alone', () => {
    openUsage({
      planUsage: {
        windows: [],
        amounts: [{ kind: 'limit_remaining', amount: 100, currency: 'USD' }],
        balanceNote: 'unavailable',
      },
    })
    const note = screen.getByTestId('composer-plan-balance-note')
    expect(note.textContent).toContain('Credit balance')
    expect(note.textContent).toContain('n/a')
    // The explanation sits behind the (?) beside n/a, not inline.
    expect(note.textContent).not.toContain("Couldn't read the account balance")
    expect(screen.queryByTestId('composer-plan-balance-help-content')).toBeNull()
    fireEvent.click(screen.getByTestId('composer-plan-balance-help'))
    expect(screen.getByTestId('composer-plan-balance-help-content').textContent).toContain(
      "Couldn't read the account balance",
    )
    // The note leads the money figures.
    const section = screen.getByTestId('composer-plan-usage')
    expect(section.textContent!.indexOf('n/a')).toBeLessThan(section.textContent!.indexOf('Key limit remaining'))
  })

  it('a balance note alone still opens the money section', () => {
    openUsage({ planUsage: { windows: [], balanceNote: 'needs_key' } })
    expect(screen.getByTestId('composer-plan-usage').textContent).toContain('n/a')
    expect(screen.getByTestId('composer-plan-balance-help').getAttribute('aria-label')).toBe(
      'Why is the balance unavailable?',
    )
    fireEvent.click(screen.getByTestId('composer-plan-balance-help'))
    expect(screen.getByTestId('composer-plan-balance-help-content').textContent).toContain('management key')
  })

  it('summarises the quota alone — no context or cache line', () => {
    const tooltip = hoverSummary(
      mountUsage({ planUsage: { windows: [{ kind: 'weekly', usedPercent: 6 }] } }),
    )
    expect(tooltipLine(tooltip, 'composer-plan-tooltip-line')).toBe('Weekly · all models: 6%')
    expect(tooltipLine(tooltip, 'composer-money-tooltip-line')).toBeUndefined()
    expect(tooltip.textContent).not.toContain('Context')
  })

  it('shows only the 5-hour window over its reset line, without the money line', () => {
    const now = Date.now()
    const tooltip = hoverSummary(
      mountUsage({
        planUsage: {
          windows: [
            { kind: 'weekly', usedPercent: 10 },
            { kind: 'five_hour', usedPercent: 32, resetsAt: now + 2 * 3_600_000 + 10 * 60_000 },
            { kind: 'monthly', usedPercent: 8 },
          ],
          amounts: [
            { kind: 'balance', amount: 95.5, currency: 'USD' },
            { kind: 'spent', period: 'day', amount: 0.03, currency: 'USD' },
          ],
        },
      }),
    )
    expect(tooltipLine(tooltip, 'composer-plan-tooltip-line')).toBe('5-hour limit: 32%')
    expect(tooltipLine(tooltip, 'composer-plan-tooltip-reset')).toMatch(/^Resets .*2.*10/)
    expect(tooltip.textContent).not.toContain('Weekly')
    expect(tooltip.textContent).not.toContain('Monthly')
    expect(tooltipLine(tooltip, 'composer-money-tooltip-line')).toBeUndefined()
  })

  it('puts the model line into the usage tooltip, and no second tooltip on the name', () => {
    render(element({ planUsage: { windows: [{ kind: 'five_hour', usedPercent: 32 }] } } as UsageProps, true, 'First token 1.5 s'))
    const tooltip = hoverSummary(screen.getByTestId('composer-provider-usage'))
    expect(tooltipLine(tooltip, 'composer-model-tooltip-line')).toBe('First token 1.5 s')
    expect(screen.getByTestId('composer-effort-model').getAttribute('title')).toBeNull()
    cleanup()
    render(element({}, true, 'First token 1.5 s'))
    expect(screen.getByTestId('composer-effort-model').getAttribute('title')).toBe('First token 1.5 s')
  })

  it('shows only the 5-hour window when another window is more used', () => {
    const now = Date.now()
    const tooltip = hoverSummary(
      mountUsage({
        planUsage: {
          windows: [
            { kind: 'weekly', usedPercent: 70, resetsAt: now + 3 * 86_400_000 },
            { kind: 'five_hour', usedPercent: 20, resetsAt: now + 3_600_000 },
            { kind: 'monthly', usedPercent: 8 },
          ],
        },
      }),
    )
    const lines = Array.from(
      tooltip.querySelectorAll('[data-testid="composer-plan-tooltip-line"]'),
      (line) => line.textContent ?? '',
    ).filter((text, i, all) => all.indexOf(text) === i)
    expect(lines).toEqual(['5-hour limit: 20%'])
    expect(tooltip.textContent).not.toContain('Weekly')
    expect(tooltip.textContent).not.toContain('Monthly')
  })
  it('breaks a usage tie on the soonest reset', () => {
    const now = Date.now()
    const tooltip = hoverSummary(
      mountUsage({
        planUsage: {
          windows: [
            { kind: 'weekly', usedPercent: 40, resetsAt: now + 5 * 86_400_000 },
            { kind: 'five_hour', usedPercent: 40, resetsAt: now + 3_600_000 },
          ],
        },
      }),
    )
    expect(tooltipLine(tooltip, 'composer-plan-tooltip-line')).toBe('5-hour limit: 40%')
  })

  it('leaves the balance explanation out of the hover summary', () => {
    const tooltip = hoverSummary(
      mountUsage({
        planUsage: {
          windows: [{ kind: 'daily', usedPercent: 72 }],
          amounts: [{ kind: 'limit_remaining', amount: 99.93, currency: 'USD' }],
          balanceNote: 'needs_key',
        },
      }),
    )
    expect(tooltip.textContent).not.toContain('management key')
    expect(tooltipLine(tooltip, 'composer-money-tooltip-line')).toBe('Key limit remaining $99.93')
  })

  it('turns the trigger red when a limit metering this model is used up — and only then', () => {
    const usd = 'USD' as const
    const cases: Array<[string, UsageProps, boolean]> = [
      ['openrouter balance spent', { providerId: 'openrouter', planUsage: { windows: [], amounts: [
        { kind: 'balance', amount: 0, currency: usd },
        { kind: 'limit_remaining', amount: 99.93, currency: usd },
      ] } }, true],
      ['openrouter balance negative', { providerId: 'openrouter', planUsage: { windows: [], amounts: [
        { kind: 'balance', amount: -0.4, currency: usd },
      ] } }, true],
      ['openrouter key limit used up, balance unknown', { providerId: 'openrouter', planUsage: { windows: [], amounts: [
        { kind: 'limit_remaining', amount: 0, currency: usd },
      ], balanceNote: 'needs_key' } }, true],
      ['credit left', { providerId: 'openrouter', planUsage: { windows: [], amounts: [
        { kind: 'balance', amount: 4.2, currency: usd },
      ] } }, false],
      ['unknown is not zero', { providerId: 'openrouter', planUsage: { windows: [], balanceNote: 'needs_key' } }, false],
      ['spend is not a limit', { providerId: 'plan-only', planUsage: { windows: [], amounts: [
        { kind: 'spent', period: 'day', amount: 0, currency: usd },
      ] } }, false],
      ['5-hour window used up', { providerId: 'plan-only', planUsage: { windows: [
        { kind: 'five_hour', usedPercent: 100 }, { kind: 'weekly', usedPercent: 40 },
      ] } }, true],
      ['weekly window used up', { providerId: 'plan-only', planUsage: { windows: [{ kind: 'weekly', usedPercent: 100 }] } }, true],
      ['monthly window used up', { providerId: 'plan-only', planUsage: { windows: [{ kind: 'monthly', usedPercent: 100 }] } }, true],
      ['99% is not used up', { providerId: 'plan-only', planUsage: { windows: [{ kind: 'five_hour', usedPercent: 99 }] } }, false],
      // OpenRouter's free-request quota meters free models only.
      ['free quota out, paid model', { providerId: 'openrouter', planUsage: { windows: [
        { kind: 'daily', usedPercent: 10 },
        { kind: 'daily', subject: 'free_requests', usedPercent: 100 },
      ] } }, false],
      ['free quota out, free model', { providerId: 'openrouter', modelFree: true, planUsage: { windows: [
        { kind: 'daily', subject: 'free_requests', usedPercent: 100 },
      ] } }, true],
    ]
    for (const [name, props, red] of cases) {
      const trigger = mountUsage(props)
      expect(trigger.className, name).not.toMatch(/bg-destructive/)
      expect(trigger.className.includes('text-destructive'), name).toBe(red)
      // The arc follows the used share; only a used-up limit reddens the track.
      const track = trigger.querySelector('[data-testid="composer-provider-usage-ring"] circle')
      if (track) expect(track.getAttribute('class')!.includes('stroke-destructive/30'), name).toBe(red)
      expect(trigger.hasAttribute('data-limit-reached'), name).toBe(red)
      expect(trigger.getAttribute('aria-label')!.endsWith(' · Usage limit reached'), name).toBe(red)
      cleanup()
    }
  })

  it('marks each used-up window and money row red in the popover, leaving the rest', () => {
    openUsage({
      planUsage: {
        windows: [
          { kind: 'five_hour', usedPercent: 100 },
          { kind: 'weekly', usedPercent: 40 },
        ],
        amounts: [
          { kind: 'balance', amount: 0, currency: 'USD' },
          { kind: 'limit_remaining', amount: 99.93, currency: 'USD' },
          { kind: 'spent', period: 'day', amount: 0.07, currency: 'USD' },
        ],
      },
    })
    const fiveHour = screen.getByTestId('composer-plan-window-five_hour')
    expect(fiveHour.hasAttribute('data-exhausted')).toBe(true)
    expect(fiveHour.className).toContain('text-destructive')
    expect(fiveHour.querySelector('[role="progressbar"] > div')!.className).toContain('bg-destructive')
    const weekly = screen.getByTestId('composer-plan-window-weekly')
    expect(weekly.hasAttribute('data-exhausted')).toBe(false)
    expect(weekly.className).not.toContain('text-destructive')
    expect(screen.getByTestId('composer-plan-amount-balance').hasAttribute('data-exhausted')).toBe(true)
    expect(screen.getByTestId('composer-plan-amount-limit_remaining').hasAttribute('data-exhausted')).toBe(false)
    expect(screen.getByTestId('composer-plan-amount-spent-day').hasAttribute('data-exhausted')).toBe(false)
  })

  it('openrouter: the tooltip folds balance and key limit into one Available; the popover keeps both', () => {
    const planUsage: PlanUsageSnapshot = {
      windows: [],
      amounts: [
        { kind: 'balance', amount: 4.2, currency: 'USD' },
        { kind: 'limit_remaining', amount: 99.93, currency: 'USD' },
        { kind: 'spent', period: 'day', amount: 0.07, currency: 'USD' },
      ],
    }
    const trigger = mountUsage({ providerId: 'openrouter', planUsage })
    expect(tooltipLine(hoverSummary(trigger), 'composer-money-tooltip-line')).toBe(
      'Available $4.20 · Spent today $0.07',
    )
    fireEvent.click(trigger)
    expect(screen.getByTestId('composer-plan-amount-balance').textContent).toBe('Credit balance$4.20')
    expect(screen.getByTestId('composer-plan-amount-limit_remaining').textContent).toBe('Key limit remaining$99.93')
  })

  // Regression: with no management key the tooltip read "Available $99.93"
  // off the key limit alone, on an account that may hold nothing.
  it('openrouter: no balance, no Available in the tooltip — the popover still has the key limit', () => {
    const trigger = mountUsage({
      providerId: 'openrouter',
      planUsage: {
        windows: [],
        amounts: [
          { kind: 'limit_remaining', amount: 99.93, currency: 'USD' },
          { kind: 'spent', period: 'day', amount: 0.07, currency: 'USD' },
        ],
        balanceNote: 'needs_key',
      },
    })
    const tooltip = hoverSummary(trigger)
    expect(tooltip.textContent).not.toContain('Available')
    expect(tooltipLine(tooltip, 'composer-money-tooltip-line')).toBe('Spent today $0.07')
    fireEvent.click(trigger)
    expect(screen.getByTestId('composer-plan-amount-limit_remaining').textContent).toBe('Key limit remaining$99.93')
    expect(screen.getByTestId('composer-plan-balance-note').textContent).toContain('n/a')
  })

  // Regression: a paid OpenRouter model on a free-tier key showed the
  // free-model request allowance as its headline quota and in the popover,
  // reading as if the paid model were free.
  it('openrouter: the free-request quota shows on a free model only', () => {
    const planUsage: PlanUsageSnapshot = {
      windows: [
        { kind: 'daily', usedPercent: 10 },
        { kind: 'daily', subject: 'free_requests', usedPercent: 60 },
      ],
      amounts: [
        { kind: 'balance', amount: 4.2, currency: 'USD' },
        { kind: 'spent', period: 'day', amount: 0.07, currency: 'USD' },
      ],
    }

    const paid = mountUsage({ providerId: 'openrouter', planUsage })
    const paidTooltip = hoverSummary(paid)
    expect(paidTooltip.textContent).not.toContain('Free-model')
    expect(tooltipLine(paidTooltip, 'composer-plan-tooltip-line')).toMatch(/: 10%$/)
    expect(tooltipLine(paidTooltip, 'composer-money-tooltip-line')).toBe(
      'Available $4.20 · Spent today $0.07',
    )
    fireEvent.click(paid)
    const paidSection = screen.getByTestId('composer-plan-usage')
    expect(paidSection.textContent).not.toContain('Free-model requests today')
    expect(screen.queryByTestId('composer-plan-window-daily-free_requests')).toBeNull()
    expect(screen.getByTestId('composer-plan-window-daily')).toBeTruthy()
    cleanup()

    const free = mountUsage({ providerId: 'openrouter', modelFree: true, planUsage })
    expect(tooltipLine(hoverSummary(free), 'composer-plan-tooltip-line')).toMatch(/: 60%$/)
    fireEvent.click(free)
    expect(screen.getByTestId('composer-plan-usage').textContent).toContain('Free-model requests today')
    expect(screen.getByTestId('composer-plan-window-daily-free_requests')).toBeTruthy()
    expect(screen.queryByTestId('composer-plan-window-daily')).toBeNull()
  })

})
