// @vitest-environment happy-dom
// The composer context popover's breakdown and "Auto-compact at" picker,
// rendered: one bar, by category once the window is measured (on open, once
// the first message is sent, and again when the rail's refresh key moves);
// the picker saves Auto or a fixed window, and offers but refuses a window
// that would compact now.
// Behaviour spec: F-3.
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { TokenUsageIndicator } from '../browser/webview/TokenUsageIndicator'
import { TooltipProvider } from '@/components/ui/tooltip'
import { SessionRailContext, type SessionRail } from '@/components/assistant-ui/session-rail-context'
import type { ContextPanelFigures } from '../engine/contextPanel'
import type { AutoCompactView } from '../browser/worker/workerProtocol'
import type { Message } from '../runtime/RuntimeTypes'

afterEach(cleanup)

const ONE_M = 'test-model[1m]' // 1M window: auto compacts at 400K

const FIGURES: ContextPanelFigures = {
  windowTokens: 400_000,
  modelWindowTokens: 1_000_000,
  autoThresholdTokens: 400_000,
  usedTokens: 97_000,
  rows: [
    { category: 'mcpTools', tokens: 22_000 },
    { category: 'systemTools', tokens: 21_000 },
    { category: 'messages', tokens: 20_000 },
    { category: 'memoryFiles', tokens: 12_000 },
    { category: 'systemPrompt', tokens: 10_000 },
    { category: 'skills', tokens: 8_000 },
    { category: 'mcpInstructions', tokens: 4_000 },
  ],
  freeTokens: 303_000,
  deferredMcpTokens: 168_000,
  deferredSystemTokens: 22_000,
  mcpTools: [{ name: 'mcp__docs__search', serverName: 'docs', tokens: 1_000 }],
  deferredMcpTools: [{ name: 'mcp__docs__fetch', serverName: 'docs', tokens: 300 }],
  memoryFiles: [{ path: '/work/AGENTS.md', tokens: 500 }, { path: '/home/u/.velloc/AGENTS.md', tokens: 300 }],
  skills: [{ name: 'review', tokens: 20 }],
}

function usedMessages(tokens: number): Message[] {
  return [{
    type: 'assistant',
    uuid: 'a-1',
    message: { role: 'assistant', content: [], model: 'm', usage: { input_tokens: tokens } },
  } as unknown as Message]
}

function ring(rail: Partial<SessionRail>, props: {
  autoCompact?: AutoCompactView
  onSet?: (value: number | 'auto') => void
  used?: number
} = {}) {
  const value: SessionRail = { sessionId: 's1', started: true, refreshKey: '1', ...rail }
  return createElement(
    SessionRailContext.Provider,
    { value },
    createElement(
      TooltipProvider,
      null,
      createElement(TokenUsageIndicator, {
        messages: props.used ? usedMessages(props.used) : [],
        liveEvents: [],
        modelId: ONE_M,
        isStreaming: false,
        autoCompact: props.autoCompact ?? { enabled: true, canSave: true },
        onSetAutoCompactWindow: props.onSet,
      }),
    ),
  )
}

const open = () => fireEvent.click(screen.getByTestId('composer-context-usage'))

describe('context popover breakdown', () => {
  it('measures on open and shows each category, the free space, the deferred tools and the lists', async () => {
    const load = vi.fn(async () => FIGURES)
    render(ring({ loadContextPanel: load }))
    expect(load).not.toHaveBeenCalled()
    open()
    await waitFor(() => expect(screen.getByTestId('composer-context-row-mcpTools').textContent).toBe('MCP tools22K5.5%'))
    expect(load).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('composer-context-breakdown-bar')).toBeTruthy()
    expect(screen.getByTestId('composer-context-row-free').textContent).toBe('Free space303K75.8%')
    expect(screen.getByTestId('composer-context-row-deferredMcp').textContent).toBe('MCP tools (deferred)168K—')
    expect(screen.getByTestId('composer-context-row-deferredSystem').textContent).toBe('System tools (deferred)22K—')
    const memory = screen.getByTestId('composer-context-list-memory')
    expect(memory.textContent).toBe('Memory files2')
    fireEvent.click(memory.querySelector('button')!)
    expect(memory.textContent).toContain('AGENTS.md')
  })

  it('measures again when the refresh key moves while open', async () => {
    const load = vi.fn(async () => FIGURES)
    const { rerender } = render(ring({ loadContextPanel: load }))
    open()
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1))
    rerender(ring({ loadContextPanel: load, refreshKey: '2' }))
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2))
  })

  it('draws one bar: the live usage over the auto-compact window, split by the measured shares', async () => {
    // 100K live against auto's 400K; the estimate says 97K.
    render(ring({ loadContextPanel: async () => FIGURES }, { used: 100_000, onSet: vi.fn() }))
    open()
    const bar = await screen.findByTestId('composer-context-breakdown-bar')
    expect(screen.getAllByRole('progressbar')).toHaveLength(1)
    expect(bar.getAttribute('aria-valuenow')).toBe('25')
    const widths = Array.from(bar.children).map(el => parseFloat((el as HTMLElement).style.width))
    expect(widths.reduce((a, b) => a + b, 0)).toBeCloseTo(25)
    // MCP tools: 22K of the 97K measured.
    expect(widths[0]).toBeCloseTo((22 / 97) * 25)
  })

  it('keeps the warning colour on the headline figure once the bar is by category', async () => {
    // 380K of auto's 400K: danger.
    render(ring({ loadContextPanel: async () => FIGURES }, { used: 380_000, onSet: vi.fn() }))
    open()
    await screen.findByTestId('composer-context-breakdown-bar')
    expect(screen.getByTestId('composer-context-fraction').className).toContain('text-destructive')
  })

  it('shows no breakdown measured for another key while the new one is measured', async () => {
    const first = vi.fn(async () => FIGURES)
    const { rerender } = render(ring({ loadContextPanel: first }))
    open()
    await screen.findByTestId('composer-context-breakdown')
    const pending = vi.fn(() => new Promise<ContextPanelFigures | null>(() => {}))
    rerender(ring({ loadContextPanel: pending, refreshKey: '2' }))
    await waitFor(() => expect(pending).toHaveBeenCalled())
    expect(screen.queryByTestId('composer-context-breakdown')).toBeNull()
  })

  it('keeps the single bar before the first message, or when the session cannot be measured', async () => {
    const load = vi.fn(async () => FIGURES)
    render(ring({ started: false, loadContextPanel: load }))
    open()
    expect(load).not.toHaveBeenCalled()
    expect(screen.queryByTestId('composer-context-breakdown')).toBeNull()
    cleanup()
    const none = vi.fn(async () => null)
    render(ring({ loadContextPanel: none }))
    open()
    await waitFor(() => expect(none).toHaveBeenCalled())
    expect(screen.queryByTestId('composer-context-breakdown')).toBeNull()
    expect(screen.queryByTestId('composer-context-breakdown-bar')).toBeNull()
  })
})

const openMenu = () => {
  fireEvent.pointerDown(screen.getByTestId('composer-auto-compact-picker'), { button: 0, ctrlKey: false })
  return screen.getByTestId('composer-auto-compact-menu')
}

describe('auto-compact picker', () => {
  it('offers the windows the model holds, 400K recommended and checked while none is saved', () => {
    render(ring({}, { onSet: vi.fn() }))
    open()
    expect(screen.getByTestId('composer-auto-compact-picker').textContent).toBe('400K')
    const menu = openMenu()
    expect(Array.from(menu.querySelectorAll('[role="menuitem"]')).map(item => item.textContent))
      .toEqual(['1M', '500K', '400KRecommended', '300K', '200K', '100K'])
    expect(screen.getByTestId('composer-auto-compact-option-400000').querySelector('.visible')).not.toBeNull()
    expect(screen.queryByTestId('composer-auto-compact-option-auto')).toBeNull()
    expect(screen.getByTestId('composer-auto-compact-hint').textContent)
      .toBe('Lower values use less of your usage limit: earlier messages are summarized sooner.')
    expect(screen.queryByTestId('composer-auto-compact-handle')).toBeNull()
  })

  it('saves a fixed window, the recommended one included', () => {
    const onSet = vi.fn()
    render(ring({}, { onSet, autoCompact: { enabled: true, windowTokens: 300_000, canSave: true } }))
    open()
    expect(screen.getByTestId('composer-auto-compact-picker').textContent).toBe('300K')
    openMenu()
    fireEvent.click(screen.getByTestId('composer-auto-compact-option-500000'))
    expect(onSet).toHaveBeenLastCalledWith(500_000)
    expect(screen.getByTestId('composer-auto-compact-picker').textContent).toBe('500K')
    openMenu()
    fireEvent.click(screen.getByTestId('composer-auto-compact-option-400000'))
    expect(onSet).toHaveBeenLastCalledWith(400_000)
  })

  it('refuses a window at or below the current usage: it would compact now', () => {
    const onSet = vi.fn()
    render(ring({}, { onSet, used: 250_000 }))
    open()
    openMenu()
    const low = screen.getByTestId('composer-auto-compact-option-200000')
    expect(low.getAttribute('data-disabled')).not.toBeNull()
    expect(low.textContent).toBe('200KWould compact now')
    fireEvent.click(low)
    expect(onSet).not.toHaveBeenCalled()
    expect(screen.getByTestId('composer-auto-compact-option-300000').getAttribute('data-disabled')).toBeNull()
  })

  it('is read-only and says why when another settings file decides the window', () => {
    render(ring({}, { onSet: vi.fn(), autoCompact: { enabled: true, windowTokens: 300_000, canSave: true, lockedBy: 'projectSettings' } }))
    open()
    expect((screen.getByTestId('composer-auto-compact-picker') as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByTestId('composer-auto-compact-locked').textContent)
      .toBe('Auto-compact window is set by project settings')
    expect(screen.queryByTestId('composer-auto-compact-hint')).toBeNull()
  })

  it('shows a failed save, and no picker with auto-compact off or no save path', () => {
    render(ring({}, { onSet: vi.fn(), autoCompact: { enabled: true, canSave: true, saveError: 'EACCES' } }))
    open()
    expect(screen.getByTestId('composer-auto-compact-error').textContent)
      .toBe("Couldn't save the auto-compact window: EACCES")
    cleanup()
    render(ring({}, { onSet: vi.fn(), autoCompact: { enabled: false, canSave: true } }))
    open()
    expect(screen.queryByTestId('composer-auto-compact-picker')).toBeNull()
    expect(screen.getByTestId('composer-until-auto-compact').textContent).toBe('Auto-compact is off')
    cleanup()
    render(ring({}, { autoCompact: { enabled: true, canSave: true } }))
    open()
    expect(screen.queryByTestId('composer-auto-compact-picker')).toBeNull()
  })
})

describe('context popover measure', () => {
  const popover = () => screen.getByTestId('composer-context-popover').textContent

  it('measures the headline and the bar against the auto-compact window', () => {
    // Auto on a 1M model: 200k of its 400k default threshold.
    render(ring({}, { onSet: vi.fn(), used: 200_000 }))
    open()
    expect(popover()).toContain('200k / 400k (50%)')
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('50')
    cleanup()
    render(ring({}, { onSet: vi.fn(), used: 200_000, autoCompact: { enabled: true, windowTokens: 500_000, canSave: true } }))
    open()
    expect(popover()).toContain('200k / 500k (40%)')
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('40')
  })

  it('keeps the model window while auto-compact is off', () => {
    render(ring({}, { onSet: vi.fn(), used: 200_000, autoCompact: { enabled: false, windowTokens: 500_000, canSave: true } }))
    open()
    expect(popover()).toContain('200k / 1.00M (20%)')
  })

  it('follows a picked window at once', () => {
    render(ring({}, { onSet: vi.fn(), used: 200_000 }))
    open()
    openMenu()
    fireEvent.click(screen.getByTestId('composer-auto-compact-option-300000'))
    expect(popover()).toContain('200k / 300k (67%)')
    expect(screen.getByTestId('composer-until-auto-compact').textContent).toBe('100k until auto-compact')
  })
})
