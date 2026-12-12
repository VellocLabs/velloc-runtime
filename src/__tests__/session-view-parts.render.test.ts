// @vitest-environment happy-dom
/**
 * A UI's own part of a session's view (F-43): a registered part's stored value goes through its
 * loader, an unregistered one is kept within its bound, and `useViewState` reads and writes a part
 * like component state that comes back in a fresh page. The session card stack's open cards and
 * expanded lists, and the Background tasks pane's open detail and sections, are such parts.
 */
import { createElement, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { BackgroundTasksDrawer } from '@/browser/webview/BackgroundTasksDrawer'
import {
  flushSessionViews,
  getSessionView,
  resetSessionViewsForTests,
  SESSION_VIEW_STORAGE_KEY,
} from '@/browser/webview/sessionView/sessionViewStore'
import { sanitizeSessionView } from '@/browser/webview/sessionView/sessionViewRecord'
import { defineViewPart, useViewState, ViewSessionContext, type ViewPart } from '@/browser/webview/sessionView/viewPart'
import {
  isViewPartName,
  registerViewPart,
  VIEW_PART_MAX_CHARS,
  VIEW_PART_MAX_UNREGISTERED,
} from '@/browser/webview/sessionView/viewPartRegistry'
import { loadBackgroundTasksView } from '@/browser/webview/backgroundTasksView'
import { SessionCardStack, SessionCardsPopoverContext } from '@/components/assistant-ui/session-card-stack'
import { loadSessionCardView } from '@/components/assistant-ui/session-card-view'
import { BackgroundTasksContext } from '@/components/assistant-ui/background-tasks-context'
import { SessionConnectorsContext } from '@/components/assistant-ui/session-connectors-context'
import type { SessionMcpServerView } from '@/browser/worker/workerProtocol'
import type { NexusTaskSummaryRow } from '@/browser/bridge/protocol/ui'
import type { TurnDiffMeta } from '@/utils/turnDiffs'

const memoryStorage = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => memoryStorage.get(k) ?? null,
  setItem: (k: string, v: string) => void memoryStorage.set(k, String(v)),
  removeItem: (k: string) => void memoryStorage.delete(k),
  clear: () => memoryStorage.clear(),
})

beforeEach(() => {
  memoryStorage.clear()
  resetSessionViewsForTests()
})
afterEach(() => cleanup())

/** Close the page: what it wrote stays in storage, its memory goes. */
function reopen(): void {
  flushSessionViews()
  cleanup()
  resetSessionViewsForTests()
}

function stored(sessionId: string): Record<string, unknown> | undefined {
  const raw = memoryStorage.get(SESSION_VIEW_STORAGE_KEY)
  return raw ? (JSON.parse(raw) as Record<string, Record<string, unknown>>)[sessionId] : undefined
}

describe('the parts of a session view', () => {
  it('refuses a name every object inherits, so a read cannot reach an inherited member', () => {
    expect(isViewPartName('toString')).toBe(false)
    expect(isViewPartName('constructor')).toBe(false)
    expect(() => registerViewPart('valueOf', () => undefined)).toThrow(/invalid view part name/)
  })

  it('a registered part goes through its loader; a damaged one is dropped and the rest kept', () => {
    defineViewPart<number>({ name: 'test.count', defaultValue: 0, load: raw => (typeof raw === 'number' ? raw : undefined) })
    expect(sanitizeSessionView({ usedAt: 1, 'test.count': 3 })).toEqual({ usedAt: 1, 'test.count': 3 })
    expect(sanitizeSessionView({ usedAt: 1, 'test.count': 'x', focus: { target: 'composer' } })).toEqual({
      usedAt: 1,
      focus: { target: 'composer' },
    })
    expect(sanitizeSessionView({ usedAt: 1, 'test.count': 'x' })).toBeNull()
  })

  it('an unregistered part is kept as stored within its bound, so a part whose module loads later finds it', () => {
    expect(sanitizeSessionView({ usedAt: 1, 'later.part': { a: [1, 2] } })).toEqual({ usedAt: 1, 'later.part': { a: [1, 2] } })
    expect(sanitizeSessionView({ usedAt: 1, 'later.part': 'x'.repeat(VIEW_PART_MAX_CHARS) })).toBeNull()
    expect(sanitizeSessionView({ usedAt: 1, 'Bad Name': 1, __proto__x: 1 })).toBeNull()
    const many = Object.fromEntries(Array.from({ length: VIEW_PART_MAX_UNREGISTERED + 5 }, (_, i) => [`later.p${i}`, i]))
    const view = sanitizeSessionView({ usedAt: 1, ...many })!
    expect(Object.keys(view).length - 1).toBe(VIEW_PART_MAX_UNREGISTERED)
  })

  it('useViewState is kept per session, comes back in a fresh page, and stores nothing at its default', () => {
    const part: ViewPart<boolean> = defineViewPart({
      name: 'test.flag',
      defaultValue: false,
      load: raw => (typeof raw === 'boolean' ? raw : undefined),
    })
    function Flag(): ReactNode {
      const [on, setOn] = useViewState(part)
      return createElement('button', { 'data-testid': 'flag', onClick: () => setOn(prev => !prev) }, on ? 'on' : 'off')
    }
    const draw = (sessionId: string | null) =>
      render(createElement(ViewSessionContext.Provider, { value: sessionId }, createElement(Flag)))

    draw('s1')
    fireEvent.click(screen.getByTestId('flag'))
    expect(screen.getByTestId('flag').textContent).toBe('on')
    reopen()
    draw('s1')
    expect(screen.getByTestId('flag').textContent).toBe('on')
    expect(stored('s1')?.['test.flag']).toBe(true)
    cleanup()
    draw('s2')
    expect(screen.getByTestId('flag').textContent).toBe('off')
    cleanup()
    draw('s1')
    fireEvent.click(screen.getByTestId('flag'))
    flushSessionViews()
    expect(getSessionView('s1')?.['test.flag']).toBeUndefined()
    cleanup()
    // No session yet: plain component state, nothing stored.
    draw(null)
    fireEvent.click(screen.getByTestId('flag'))
    expect(screen.getByTestId('flag').textContent).toBe('on')
    flushSessionViews()
    expect(memoryStorage.get(SESSION_VIEW_STORAGE_KEY) ?? '{}').toBe('{}')
  })

  it('updaters made before a re-render each see the stored value, so none is lost', () => {
    const part = defineViewPart<string[]>({
      name: 'test.list',
      defaultValue: [],
      load: raw => (Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : undefined),
    })
    function Both(): ReactNode {
      const [, setA] = useViewState(part)
      const [, setB] = useViewState(part)
      return createElement('button', {
        'data-testid': 'both',
        onClick: () => {
          setA(prev => [...prev, 'a'])
          setB(prev => [...prev, 'b'])
        },
      })
    }
    render(createElement(ViewSessionContext.Provider, { value: 's1' }, createElement(Both)))
    fireEvent.click(screen.getByTestId('both'))
    expect(getSessionView('s1')?.['test.list']).toEqual(['a', 'b'])
  })
})

const HISTORY: TurnDiffMeta[] = [
  {
    turnIndex: 1,
    promptPreview: '',
    stats: { touchedFiles: 1, plusLines: 2, minusLines: 0 },
    files: [{ filePath: '/w/notes.md', fileWasCreated: true, plusLines: 2, minusLines: 0 }],
  },
]
const CONNECTORS: SessionMcpServerView[] = [{ name: 'github', status: 'connected' }]

function cards(sessionId: string): ReactNode {
  return createElement(
    ViewSessionContext.Provider,
    { value: sessionId },
    createElement(
      SessionCardsPopoverContext.Provider,
      { value: { docked: true, open: false, onClose: () => {} } },
      createElement(
        BackgroundTasksContext.Provider,
        { value: { runningTaskCount: 0 } },
        createElement(
          SessionConnectorsContext.Provider,
          { value: { servers: CONNECTORS } },
          createElement(SessionCardStack, { history: HISTORY }),
        ),
      ),
    ),
  )
}

const expandedOf = (id: string) => screen.getByTestId(`session-card-${id}-header`).getAttribute('aria-expanded')

describe('the session card stack keeps its cards as the person left them', () => {
  it('an opened and a closed card come back in a reopened window, per session', () => {
    render(cards('s1'))
    expect(expandedOf('outputs')).toBe('true')
    expect(expandedOf('connectors')).toBe('false')
    fireEvent.click(screen.getByTestId('session-card-outputs-header'))
    fireEvent.click(screen.getByTestId('session-card-connectors-header'))
    reopen()
    render(cards('s1'))
    expect(expandedOf('outputs')).toBe('false')
    expect(expandedOf('connectors')).toBe('true')
    expect(stored('s1')?.cards).toEqual({ open: { outputs: false, connectors: true }, expanded: [] })
    cleanup()
    render(cards('s2'))
    expect(expandedOf('outputs')).toBe('true')
    expect(expandedOf('connectors')).toBe('false')
  })

  it('a stored card view keeps only well-formed names and booleans', () => {
    expect(loadSessionCardView({ open: { changes: false, 'Bad Name': true, tasks: 'yes' }, expanded: ['outputs.all', 3, 'outputs.all'] }))
      .toEqual({ open: { changes: false }, expanded: ['outputs.all'] })
    expect(loadSessionCardView([])).toBeUndefined()
  })
})

const NOW = Date.now()
const DONE_ROW: NexusTaskSummaryRow = {
  sessionId: 'b-done',
  spawnerSessionId: 'P',
  status: 'success',
  type: 'local_bash',
  description: 'build',
  command: 'build',
  startedAt: NOW - 10_000,
  finishedAt: NOW - 5_000,
}

describe('the Background tasks pane keeps its detail view and sections', () => {
  it('a task detail opened before the window closed is open again, its transcript loaded', async () => {
    const loadTranscript = vi.fn(async () => ({ entries: [], info: null }))
    const draw = () =>
      render(
        createElement(BackgroundTasksDrawer, {
          rows: [DONE_ROW],
          onClose: () => {},
          onStop: () => {},
          onResume: () => {},
          loadTranscript,
          sessionId: 's1',
        }),
      )
    draw()
    fireEvent.click(screen.getByTestId('subagent-category-shell'))
    fireEvent.click(document.querySelector<HTMLElement>('[data-testid="subagent-row-open"]')!)
    expect(screen.getByTestId('background-tasks-detail')).toBeTruthy()
    reopen()
    loadTranscript.mockClear()
    draw()
    expect(screen.getByTestId('background-tasks-detail')).toBeTruthy()
    await waitFor(() => expect(loadTranscript).toHaveBeenCalledWith('b-done'))
    expect(stored('s1')?.tasks).toEqual({ detail: 'b-done', sections: { shell: true } })
    // Back to the list: the section the person opened is still open.
    act(() => fireEvent.click(screen.getByTestId('background-tasks-detail-back')))
    expect(screen.queryByTestId('background-tasks-detail')).toBeNull()
    expect(document.querySelector('[data-testid="subagent-row-open"]')).toBeTruthy()
    reopen()
    draw()
    expect(screen.queryByTestId('background-tasks-detail')).toBeNull()
    expect(document.querySelector('[data-testid="subagent-row-open"]')).toBeTruthy()
  })

  it('with the pane kept open across a session switch, opening and leaving a detail acts on the shown session', () => {
    const props = (sessionId: string) => ({
      rows: [DONE_ROW],
      onClose: () => {},
      onStop: () => {},
      onResume: () => {},
      loadTranscript: async () => null,
      sessionId,
    })
    const { rerender } = render(createElement(BackgroundTasksDrawer, props('s1')))
    fireEvent.click(screen.getByTestId('subagent-category-shell'))
    fireEvent.click(document.querySelector<HTMLElement>('[data-testid="subagent-row-open"]')!)
    rerender(createElement(BackgroundTasksDrawer, props('s2')))
    expect(screen.queryByTestId('background-tasks-detail')).toBeNull()
    fireEvent.click(screen.getByTestId('subagent-category-shell'))
    fireEvent.click(document.querySelector<HTMLElement>('[data-testid="subagent-row-open"]')!)
    expect(screen.getByTestId('background-tasks-detail')).toBeTruthy()
    fireEvent.click(screen.getByTestId('background-tasks-detail-back'))
    expect(screen.queryByTestId('background-tasks-detail')).toBeNull()
    rerender(createElement(BackgroundTasksDrawer, props('s1')))
    expect(screen.getByTestId('background-tasks-detail')).toBeTruthy()
  })

  it('a focus request wins over a detail kept in the view', async () => {
    const other: NexusTaskSummaryRow = { ...DONE_ROW, sessionId: 'b-two', description: 'two', command: 'two' }
    const loadTranscript = vi.fn(async () => ({ entries: [], info: null }))
    const draw = (focusSessionId?: string) =>
      render(
        createElement(BackgroundTasksDrawer, {
          rows: [DONE_ROW, other],
          onClose: () => {},
          onStop: () => {},
          onResume: () => {},
          loadTranscript,
          sessionId: 's1',
          focusSessionId,
        }),
      )
    draw()
    fireEvent.click(screen.getByTestId('subagent-category-shell'))
    fireEvent.click(document.querySelector<HTMLElement>('[data-testid="subagent-row-open"][title*="b-done"]')!)
    reopen()
    loadTranscript.mockClear()
    draw('b-two')
    await waitFor(() => expect(loadTranscript).toHaveBeenCalledWith('b-two'))
    expect(loadTranscript).not.toHaveBeenCalledWith('b-done')
    flushSessionViews()
    expect((stored('s1')?.tasks as { detail?: string }).detail).toBe('b-two')
  })

  it('a stored pane view keeps a well-formed task id and known sections away from their default', () => {
    expect(loadBackgroundTasksView({ detail: 'b-1', sections: { shell: true, running: true, nope: true } }))
      .toEqual({ detail: 'b-1', sections: { shell: true } })
    expect(loadBackgroundTasksView({ detail: '../x y', sections: [] })).toEqual({ sections: {} })
  })
})
