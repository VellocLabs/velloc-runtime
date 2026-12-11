// @vitest-environment happy-dom
/**
 * The session rail's Environment and Context cards (F-9): drawn only once the
 * first message is sent, what each shows, the auto-compact threshold picker,
 * and the composer's folder chip giving way to them.
 */
import { createElement, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { SessionCardStack, SessionCardsPopoverContext } from '@/components/assistant-ui/session-card-stack'
import { SessionRailContext, type SessionRail } from '@/components/assistant-ui/session-rail-context'
import { ProjectFolderContext, type ProjectFolderControls } from '@/components/assistant-ui/thread-contexts'
import { CurrentProjectFolderChip } from '@/components/assistant-ui/project-folder-chip'
import { TokenUsageProvider, type TokenUsageContextValue } from '@/browser/webview/TokenUsageIndicator'
import type { ContextPanelFigures } from '@/engine/contextPanel'

const memoryStorage = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => memoryStorage.get(k) ?? null,
  setItem: (k: string, v: string) => void memoryStorage.set(k, String(v)),
  removeItem: (k: string) => void memoryStorage.delete(k),
  clear: () => memoryStorage.clear(),
})

beforeEach(() => localStorage.clear())
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const FIGURES: ContextPanelFigures = {
  windowTokens: 400_000,
  modelWindowTokens: 400_000,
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
  bufferTokens: 33_000,
  freeTokens: 270_000,
  deferredMcpTokens: 168_000,
  deferredSystemTokens: 22_000,
  mcpTools: [{ name: 'mcp__docs__search', serverName: 'docs', tokens: 1_000 }],
  deferredMcpTools: [{ name: 'mcp__docs__fetch', serverName: 'docs', tokens: 300 }],
  memoryFiles: [{ path: '/work/AGENTS.md', tokens: 500 }, { path: '/home/u/.velloc/AGENTS.md', tokens: 300 }],
  skills: [{ name: 'review', tokens: 20 }],
}

const FOLDER: ProjectFolderControls = {
  templateType: 'code',
  canPick: true,
  projectRoot: 'D:\\work\\velloc',
  branch: 'main',
  needsProjectFolder: false,
  locked: false,
  onSelectFolder: () => {},
  onRevealFolder: () => {},
}

function tree(rail: Partial<SessionRail>, usage: Partial<TokenUsageContextValue> = {}, folder = FOLDER): ReactNode {
  const value: SessionRail = { sessionId: 's1', started: true, refreshKey: '1', projectRoot: folder.projectRoot, branch: folder.branch, ...rail }
  return createElement(
    SessionCardsPopoverContext.Provider,
    { value: { docked: true, open: false, onClose: () => {} } },
    createElement(TokenUsageProvider, {
      value: { messages: [], liveEvents: [], modelId: 'model-a', isStreaming: false, ...usage },
      children: createElement(
        ProjectFolderContext.Provider,
        { value: folder },
        createElement(SessionRailContext.Provider, { value }, createElement(SessionCardStack, { history: null })),
      ),
    }),
  )
}

describe('the Environment and Context cards', () => {
  it('appear only once the first message is sent', () => {
    render(tree({ started: false, loadContextPanel: async () => FIGURES }))
    expect(screen.queryByTestId('session-card-environment')).toBeNull()
    expect(screen.queryByTestId('session-card-context')).toBeNull()
    cleanup()
    render(tree({ loadContextPanel: async () => FIGURES }))
    expect(screen.getByTestId('session-card-environment')).toBeTruthy()
    expect(screen.getByTestId('session-card-context')).toBeTruthy()
  })

  it('Environment lists the computer, the project with its path, the branch, instructions and memory', () => {
    const reveal = vi.fn()
    render(tree({}, {}, { ...FOLDER, onRevealFolder: reveal }))
    expect(screen.getByTestId('session-env-host').textContent).toBe('This computer')
    expect(screen.getByTestId('session-env-folder').textContent).toBe('velloc· D:\\work\\velloc')
    expect(screen.getByTestId('session-env-branch').textContent).toBe('main')
    expect(screen.getByTestId('session-env-instructions').textContent).toBe('Instructions')
    expect(screen.getByTestId('session-env-memory').textContent).toBe('Memory')
    expect(screen.getByTestId('session-env-folder').getAttribute('data-path')).toBe('D:\\work\\velloc')
    expect(screen.getByTestId('session-env-copy-path').getAttribute('aria-label')).toBe('Copy path')
    fireEvent.click(screen.getByTestId('session-env-folder'))
    expect(reveal).toHaveBeenCalledWith('D:\\work\\velloc')
  })

  it('Environment folds to the project name', () => {
    render(tree({}))
    fireEvent.click(screen.getByTestId('session-card-environment-header'))
    expect(screen.queryByTestId('session-card-environment-rows')).toBeNull()
    expect(screen.getByTestId('session-card-environment-summary').textContent).toBe('velloc')
  })

  it('Context shows the usage, each category with its share, the reserve and the deferred tools', async () => {
    render(tree({ loadContextPanel: async () => FIGURES }))
    await waitFor(() => expect(screen.getByTestId('session-context-used').textContent).toBe('24% used'))
    expect(screen.getByTestId('session-context-row-mcpTools').textContent).toBe('MCP tools22K5.5%')
    expect(screen.getByTestId('session-context-row-buffer').textContent).toBe('Auto-compact buffer33K8.3%')
    expect(screen.getByTestId('session-context-row-free').textContent).toBe('Free space270K67.5%')
    expect(screen.getByTestId('session-context-row-deferredMcp').textContent).toBe('MCP tools (deferred)168K—')
    const memory = screen.getByTestId('session-context-list-memory')
    expect(memory.textContent).toBe('Memory files2')
    fireEvent.click(memory.querySelector('button')!)
    expect(memory.textContent).toContain('AGENTS.md')
  })

  it('says when the session cannot be measured', async () => {
    render(tree({ loadContextPanel: async () => null }))
    await waitFor(() => expect(screen.getByTestId('session-card-context').textContent).toContain('Not available for this session'))
  })

  it('measures again when a turn ends', async () => {
    const load = vi.fn(async () => FIGURES)
    const { rerender } = render(tree({ loadContextPanel: load }))
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1))
    rerender(tree({ loadContextPanel: load, refreshKey: '2' }))
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2))
  })

  it('the threshold picker offers Auto and the windows the model holds, and saves the choice', async () => {
    const choose = vi.fn()
    render(tree({ loadContextPanel: async () => FIGURES }, { onSetAutoCompactWindow: choose, autoCompact: { enabled: true, canSave: true } }))
    const trigger = await screen.findByTestId('session-context-threshold')
    expect(trigger.textContent).toBe('Auto (400K)')
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false })
    const menu = await screen.findByTestId('session-context-threshold-menu')
    expect(Array.from(menu.querySelectorAll('[role="menuitem"]')).map(item => item.textContent)).toEqual([
      'Auto (400K)Recommended',
      '400K',
      '300K',
      '200K',
      '100K',
    ])
    fireEvent.click(screen.getByTestId('session-context-threshold-300000'))
    expect(choose).toHaveBeenCalledWith(300_000)
  })

  it('the threshold is read-only when another settings file sets it', async () => {
    render(tree({ loadContextPanel: async () => FIGURES }, { onSetAutoCompactWindow: vi.fn(), autoCompact: { enabled: true, canSave: true, lockedBy: 'policySettings' } }))
    expect((await screen.findByTestId('session-context-threshold')).hasAttribute('disabled')).toBe(true)
  })
})

describe('the composer folder chip', () => {
  it('is hidden once the session has messages; the rail shows the folder instead', () => {
    render(createElement(ProjectFolderContext.Provider, { value: FOLDER }, createElement(CurrentProjectFolderChip)))
    expect(document.querySelector('.aui-project-folder-row')).not.toBeNull()
    cleanup()
    render(createElement(ProjectFolderContext.Provider, { value: { ...FOLDER, locked: true } }, createElement(CurrentProjectFolderChip)))
    expect(document.querySelector('.aui-project-folder-row')).toBeNull()
  })
})
