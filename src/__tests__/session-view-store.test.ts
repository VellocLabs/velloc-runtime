/**
 * Each session's view (F-43): one record per session holding its pane layout, conversation scroll,
 * terminal tabs and focus; written to the cache merged with other windows' writes and sent to the
 * runtime as that session's `view` row; each write keeps the 50 most recently used, and two
 * minutes after start-up the prune deletes the rest here and in the runtime.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UiStateWrite } from '@/browser/uiState/uiStateProtocol'

type Modules = {
  views: typeof import('@/browser/webview/sessionView/sessionViewStore')
  prune: typeof import('@/browser/webview/sessionView/sessionViewPrune')
  record: typeof import('@/browser/webview/sessionView/sessionViewRecord')
  sink: typeof import('@/browser/webview/uiState/uiStateSink')
  terminals: typeof import('@/browser/webview/terminal/terminalLayout')
}

let store: Map<string, string>
let now = 0

async function load(): Promise<Modules> {
  vi.resetModules()
  const m = {
    views: await import('@/browser/webview/sessionView/sessionViewStore'),
    prune: await import('@/browser/webview/sessionView/sessionViewPrune'),
    record: await import('@/browser/webview/sessionView/sessionViewRecord'),
    sink: await import('@/browser/webview/uiState/uiStateSink'),
    terminals: await import('@/browser/webview/terminal/terminalLayout'),
  }
  m.views.resetSessionViewsForTests(() => now)
  return m
}

function installRuntime(m: Modules): UiStateWrite[] {
  const puts: UiStateWrite[] = []
  m.sink.installUiStateSink(async () => ({
    request: async (route: string, payload?: unknown) => {
      if (route === 'uiState.put') puts.push(...(payload as { writes: UiStateWrite[] }).writes)
      return undefined
    },
  }))
  return puts
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0))
const stored = () => JSON.parse(store.get('nexus:sessionView') ?? '{}') as Record<string, { usedAt: number }>

beforeEach(() => {
  store = new Map()
  now = 1000
  ;(globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  }
})

afterEach(() => {
  vi.useRealTimers()
  delete (globalThis as { localStorage?: unknown }).localStorage
})

describe('session view record', () => {
  it('keeps each part that sanitizes and drops the rest', async () => {
    const m = await load()
    const view = m.record.sanitizeSessionView({
      usedAt: 5,
      scroll: { messageId: 'm', offsetPx: -4 },
      terminal: { slots: [{ shell: 'pwsh' }, { shell: 'BAD shell' }], active: 1 },
      focus: { target: 'composer', caret: { start: 4, end: 2 } },
      layout: 'nope',
    })
    expect(view).toEqual({
      usedAt: 5,
      scroll: { messageId: 'm', offsetPx: -4 },
      terminal: { slots: [{ shell: 'pwsh' }, { shell: null }], active: 1 },
      focus: { target: 'composer' },
    })
    expect(m.record.sanitizeFocusMemory({ target: 'Bad Name' })).toBeNull()
    expect(m.record.sanitizeSessionView([])).toBeNull()
  })

  it('keeps the file a caret was saved for, and drops a damaged one', async () => {
    const m = await load()
    expect(
      m.record.sanitizeSessionView({
        usedAt: 5,
        focus: { target: 'files', caret: { start: 1, end: 2, file: '/src/a.ts' } },
      }),
    ).toEqual({ usedAt: 5, focus: { target: 'files', caret: { start: 1, end: 2, file: '/src/a.ts' } } })
    expect(
      m.record.sanitizeSessionView({
        usedAt: 5,
        focus: { target: 'files', caret: { start: 1, end: 2, file: 7 } },
      }),
    ).toEqual({ usedAt: 5, focus: { target: 'files', caret: { start: 1, end: 2 } } })
  })
})

describe('session view store', () => {
  it('sets a part, stamps the session used, and writes nothing for the same value', async () => {
    const m = await load()
    m.views.updateSessionView('a', 'focus', { target: 'composer', caret: { start: 1, end: 1 } })
    expect(m.views.getSessionView('a')).toEqual({ usedAt: 1000, focus: { target: 'composer', caret: { start: 1, end: 1 } } })
    await settle()
    expect(stored().a?.usedAt).toBe(1000)
    now = 2000
    m.views.updateSessionView('a', 'focus', { target: 'composer', caret: { start: 1, end: 1 } })
    expect(m.views.getSessionView('a')?.usedAt).toBe(1000)
    // A view with no part left is no view.
    m.views.updateSessionView('a', 'focus', undefined)
    expect(m.views.getSessionView('a')).toBeUndefined()
    expect(m.record.sanitizeSessionView({ usedAt: 3, scroll: 'x' })).toBeNull()
  })

  it("merges its writes with another window's, session by session", async () => {
    const m = await load()
    m.views.updateSessionView('mine', 'scroll', { atBottom: true })
    store.set('nexus:sessionView', JSON.stringify({ theirs: { usedAt: 7, scroll: { atBottom: true } } }))
    await settle()
    expect(Object.keys(stored()).sort()).toEqual(['mine', 'theirs'])
    expect([...m.views.getSessionViews().keys()].sort()).toEqual(['mine', 'theirs'])
  })

  it("a deleted session loses its whole view, here and in the runtime", async () => {
    const m = await load()
    const puts = installRuntime(m)
    m.terminals.rememberSessionTerminals('a', [{ shell: 'pwsh' }], 0)
    m.views.updateSessionView('a', 'scroll', { atBottom: true })
    await settle()
    expect(puts.at(-1)).toEqual({
      scope: 'a',
      key: 'view',
      value: { usedAt: 1000, terminal: { slots: [{ shell: 'pwsh' }], active: 0 }, scroll: { atBottom: true } },
    })
    m.views.removeSessionViews(['a'])
    await settle()
    expect(m.terminals.readSessionTerminals('a')).toBeUndefined()
    expect(stored().a).toBeUndefined()
    expect(puts.at(-1)).toEqual({ scope: 'a', key: 'view', value: null })
  })

  it('removes the retired keys', async () => {
    store.set('nexus:conversation:scroll', '{}')
    store.set('nexus.terminal.layout', '{}')
    const m = await load()
    m.views.getSessionViews()
    expect(store.has('nexus:conversation:scroll')).toBe(false)
    expect(store.has('nexus.terminal.layout')).toBe(false)
  })

  it('seeds per session from the more recently used copy, sending up what the runtime lacks', async () => {
    store.set('nexus:sessionView', JSON.stringify({
      older: { usedAt: 1, scroll: { atBottom: true } },
      newer: { usedAt: 9, scroll: { atBottom: true } },
      local: { usedAt: 2, scroll: { atBottom: true } },
    }))
    const m = await load()
    const puts = installRuntime(m)
    now = 20
    m.views.updateSessionView('mine', 'focus', { target: 'composer' })
    m.views.seedSessionViews(new Map([
      ['older', { usedAt: 3, scroll: { messageId: 'm', offsetPx: 0 } }],
      ['newer', { usedAt: 4, scroll: { messageId: 'm', offsetPx: 0 } }],
      ['mine', { usedAt: 5, scroll: { messageId: 'm', offsetPx: 0 } }],
    ]))
    await settle()
    expect(m.views.getSessionView('older')?.scroll).toEqual({ messageId: 'm', offsetPx: 0 })
    expect(m.views.getSessionView('newer')?.scroll).toEqual({ atBottom: true })
    expect(m.views.getSessionView('mine')?.focus).toEqual({ target: 'composer' })
    expect(puts.map(w => w.scope).sort()).toEqual(['local', 'mine', 'newer'])
  })
})

describe('session view prune', () => {
  it('runs two minutes after start-up and keeps the 50 most recently used', async () => {
    vi.useFakeTimers()
    store.set('nexus:sessionView', JSON.stringify(Object.fromEntries(
      Array.from({ length: 55 }, (_, i) => [`s${i}`, { usedAt: i, scroll: { atBottom: true } }]),
    )))
    const m = await load()
    const puts = installRuntime(m)
    expect(m.views.getSessionViews().size).toBe(55)

    m.prune.scheduleSessionViewPrune()
    vi.advanceTimersByTime(m.prune.SESSION_VIEW_PRUNE_DELAY_MS - 1)
    expect(m.views.getSessionViews().size).toBe(55)
    vi.advanceTimersByTime(1)
    expect(m.views.getSessionViews().size).toBe(50)
    expect(Object.keys(stored())).toHaveLength(50)
    expect(stored().s4).toBeUndefined()
    expect(stored().s5).toBeDefined()
    await vi.runAllTimersAsync()
    const deleted = puts.filter(w => w.value === null).map(w => w.scope).sort()
    expect(deleted).toEqual(['s0', 's1', 's2', 's3', 's4'])
  })

  it('every write keeps to the cap', async () => {
    const m = await load()
    for (let i = 0; i < m.views.SESSION_VIEW_MAX + 3; i++) {
      now = i
      m.views.updateSessionView(`s${i}`, 'scroll', { atBottom: true })
    }
    await settle()
    expect(Object.keys(stored())).toHaveLength(m.views.SESSION_VIEW_MAX)
    expect(m.views.getSessionView('s0')).toBeUndefined()
    expect(m.views.getSessionView(`s${m.views.SESSION_VIEW_MAX + 2}`)).toBeDefined()
  })

  it("deletes the runtime row of a session the cache no longer holds", async () => {
    const m = await load()
    const puts = installRuntime(m)
    m.views.seedSessionViews(new Map([['gone', 'not a view']]))
    expect(m.views.pruneSessionViews()).toEqual(['gone'])
    await settle()
    expect(puts).toEqual([{ scope: 'gone', key: 'view', value: null }])
  })
})
