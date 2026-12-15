// @vitest-environment happy-dom
// The composer context popover's breakdown and threshold marks, rendered:
// the window by category is measured when the popover opens (once the first
// message is sent) and again when the rail's refresh key moves; the marks
// under the handle's bar save Default or a fixed window in one press.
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

  it('fills the bar to the live usage, split by the measured shares', async () => {
    // 200K live on a 1M bar (the handle's span); the estimate says 97K.
    render(ring({ loadContextPanel: async () => FIGURES }, { used: 200_000, onSet: vi.fn() }))
    open()
    const bar = await screen.findByTestId('composer-context-breakdown-bar')
    expect(bar.getAttribute('aria-valuenow')).toBe('20')
    const widths = Array.from(bar.children).map(el => parseFloat((el as HTMLElement).style.width))
    expect(widths.reduce((a, b) => a + b, 0)).toBeCloseTo(20)
    // MCP tools: 22K of the 97K measured.
    expect(widths[0]).toBeCloseTo((22 / 97) * 20)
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

describe('auto-compact marks', () => {
  it('marks Default and the fixed windows; Default is pressed while auto', () => {
    render(ring({}, { onSet: vi.fn() }))
    open()
    const marks = screen.getByTestId('composer-auto-compact-marks')
    expect(Array.from(marks.querySelectorAll('button')).map(b => b.textContent)).toEqual(['Default', '200k', '300k', '500k'])
    expect(screen.getByTestId('composer-auto-compact-mark-auto').getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByTestId('composer-auto-compact-mark-auto').getAttribute('aria-label'))
      .toBe('Back to default · compacts at 400k')
    expect(screen.getByTestId('composer-auto-compact-hint').textContent)
      .toBe('Lower values use less of your usage limit: earlier messages are summarized sooner.')
  })

  it('one press goes back to Default or saves a fixed window', () => {
    const onSet = vi.fn()
    render(ring({}, { onSet, autoCompact: { enabled: true, windowTokens: 300_000, canSave: true } }))
    open()
    expect(screen.getByTestId('composer-auto-compact-mark-300000').getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByTestId('composer-auto-compact-mark-300000'))
    expect(onSet).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('composer-auto-compact-mark-auto'))
    expect(onSet).toHaveBeenLastCalledWith('auto')
    fireEvent.click(screen.getByTestId('composer-auto-compact-mark-200000'))
    expect(onSet).toHaveBeenLastCalledWith(200_000)
  })

  it('cannot be pressed when another settings file decides the window', () => {
    const onSet = vi.fn()
    render(ring({}, { onSet, autoCompact: { enabled: true, windowTokens: 300_000, canSave: true, lockedBy: 'policySettings' } }))
    open()
    const mark = screen.getByTestId('composer-auto-compact-mark-auto') as HTMLButtonElement
    expect(mark.disabled).toBe(true)
    fireEvent.click(mark)
    expect(onSet).not.toHaveBeenCalled()
    expect(screen.queryByTestId('composer-auto-compact-hint')).toBeNull()
  })
})
