// @vitest-environment happy-dom
/** What somebody who uses shared models sees of their balance, from the model's name beside the composer. */
import { createElement } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { TooltipProvider } from '@/components/ui/tooltip'
import { ComposerProviderUsage } from '../../../browser/webview/ProviderUsageIndicator'
import { TokenUsageProvider } from '../../../browser/webview/TokenUsageIndicator'
import { I18nProvider } from '../../../browser/webview/i18n'
import type { PlanUsageWindow } from '../../../models/usage/planUsage'

afterEach(cleanup)

const inHours = (hours: number, minutes: number): number => Date.now() + (hours * 60 + minutes) * 60_000 - 5_000
const daily = (patch: Partial<PlanUsageWindow> = {}): PlanUsageWindow => ({
  kind: 'daily', subject: 'shared_allowance', usedPercent: 9, resetsAt: inHours(12, 46), share: { name: 'Xiao Wang', sharer: 'Xiao Wang', used: 4_500, total: 50_000, start: 50_000 }, ...patch,
})
const budget = (patch: Partial<PlanUsageWindow> = {}): PlanUsageWindow => ({
  kind: 'daily', subject: 'shared_budget', usedPercent: 9, share: { name: 'Xiao Wang', sharer: 'Xiao Wang', used: 4_500, total: 50_000, start: 50_000 }, ...patch,
})

function open(window: PlanUsageWindow, locale: 'en' | 'zh' = 'en'): HTMLElement {
  render(createElement(I18nProvider, { locale }, createElement(TooltipProvider, null, createElement(TokenUsageProvider, {
    value: { messages: [], liveEvents: [], modelId: undefined, isStreaming: false, planUsage: { windows: [window] } },
    children: createElement(ComposerProviderUsage, { label: 'Model X' }),
  }))))
  fireEvent.click(screen.getByTestId('composer-provider-usage'))
  return screen.getByTestId('composer-provider-usage-popover')
}
const said = (): (string | null)[] => ['from', 'label', 'left', 'used', 'note'].map(part => screen.getByTestId(`composer-share-${part}`).textContent)
const bar = (): HTMLElement => screen.getByRole('progressbar')

describe('the balance of a share', () => {
  it('says whose it is, what is left today, and when it begins anew', () => {
    const shown = open(daily())
    expect(said()).toEqual(["Xiao Wang's share", 'Left today', '$4.55', '$0.45 of $5.00 used', 'Resets in 12 hr 46 min'])
    expect(bar().getAttribute('aria-valuenow')).toBe('9')
    expect(shown.textContent).not.toMatch(/Plan usage limits|shared models/)
    expect(shown.querySelector('[data-exhausted]')).toBeNull()
  })

  it('says of a budget that it does not begin anew', () => {
    open(budget())
    expect(said().slice(1)).toEqual(['Budget left', '$4.55', '$0.45 of $5.00 used', 'Does not reset'])
  })

  it('says in Chinese the same', () => {
    open(daily(), 'zh')
    expect(said()).toEqual(['Xiao Wang的共享', '今天还剩', '$4.55', '已用 $0.45 / $5.00', '12 小时 46 分钟后重置'])
    cleanup()
    open(budget({ usedPercent: 100, share: { name: '小王', sharer: '小王', used: 50_000, total: 50_000, start: 50_000 } }), 'zh')
    expect(said()).toEqual(['小王的共享', '预算已用完', '$0.00', '已用 $5.00 / $5.00', '可请小王增加'])
  })

  it('is red once used up, with who can add to a budget and when a day begins anew', () => {
    // The last reply cost more than what was left.
    const share = { name: 'Xiao Wang', sharer: 'Xiao Wang', used: 50_300, total: 50_000, start: 50_000 }
    const shown = open(daily({ usedPercent: 100, share }))
    expect(said().slice(1)).toEqual(["Today's allowance is used up", '$0.00', '$5.03 of $5.00 used', 'Resets in 12 hr 46 min'])
    expect(shown.querySelector('[data-exhausted]')).not.toBeNull()
    expect(screen.getByTestId('composer-share-left').parentElement!.className).toContain('text-destructive')
    expect(bar().innerHTML).toContain('bg-destructive')
    cleanup()
    open(budget({ usedPercent: 100, share }))
    expect(said().slice(1)).toEqual(['Budget used up', '$0.00', '$5.03 of $5.00 used', 'Ask Xiao Wang to add more'])
  })

  it('is a new day once the last one known is over, without what was added for that', () => {
    open(daily({ usedPercent: 100, resetsAt: Date.now() - 60_000, share: { name: 'Xiao Wang', sharer: 'Xiao Wang', used: 60_000, total: 60_000, start: 50_000 } }))
    expect(said().slice(1)).toEqual(['Left today', '$5.00', '$0.00 of $5.00 used', ''])
    expect(screen.getByTestId('composer-provider-usage').hasAttribute('data-limit-reached')).toBe(false)
    cleanup()
    open(daily({ resetsAt: Date.now() - 60_000, share: { name: 'Xiao Wang', sharer: 'Xiao Wang', used: 900, total: 10_000, start: 0 } }))
    expect(said().slice(1, 3)).toEqual(["Today's allowance is used up", '$0.00'])
  })

  it('says whom to ask by the name of the person, whatever the share is called here', () => {
    open(budget({ usedPercent: 100, share: { name: 'Home', sharer: 'Sam', used: 50_000, total: 50_000, start: 50_000 } }))
    expect(said()).toEqual(["Home's share", 'Budget used up', '$0.00', '$5.00 of $5.00 used', 'Ask Sam to add more'])
  })

  it('never says nothing is left while something is', () => {
    open(budget({ usedPercent: 99, share: { name: 'Xiao Wang', sharer: 'Xiao Wang', used: 49_999, total: 50_000, start: 50_000 } }))
    expect(said().slice(1, 4)).toEqual(['Budget left', '$0.01', '$4.99 of $5.00 used'])
  })

  it('cuts a long name alone, and says it whole on hover', () => {
    const name = 'A name of forty letters that is too long'
    const shown = open(budget({ usedPercent: 100, share: { name, sharer: name, used: 50_000, total: 50_000, start: 50_000 } }))
    expect(Array.from(shown.querySelectorAll('.truncate')).map(part => part.textContent)).toEqual([name, name])
    expect(shown.querySelector(`[title="Ask ${name} to add more"]`)).not.toBeNull()
  })

  it('leaves the panel of a window that is no share\u2019s as it was', () => {
    const shown = open({ kind: 'daily', usedPercent: 9 })
    expect(screen.queryByTestId('composer-share-balance')).toBeNull()
    expect(shown.textContent).toBe('Plan usage limitsDaily limit9%')
  })
})
