/**
 * The desktop shell's UI state on the runtime (F-43): at boot the runtime's rows replace the
 * cached ones and what only the cache holds is sent up, and the rows of retired stores are deleted;
 * afterwards each change goes to the runtime, the session views one changed session at a time; a runtime that answers late leaves the cache standing, and
 * one that refuses gets nothing sent. Nothing is sent before the boot installs the sink.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UiStateEntry, UiStateWrite } from '@/browser/uiState/uiStateProtocol'

type Modules = {
  seed: typeof import('@/browser/webview/uiState/seedUiState')
  layout: typeof import('@/browser/webview/layout/layoutStorage')
  sanitize: typeof import('@/browser/webview/layout/layoutSanitize')
  pane: typeof import('@/browser/webview/layout/paneLayout')
  sidebar: typeof import('@/browser/webview/sidebarCollapsedPref')
  pointer: typeof import('@/browser/webview/bootSessionPointer')
  views: typeof import('@/browser/webview/sessionView/sessionViewStore')
}

let store: Map<string, string>

async function load(): Promise<Modules> {
  vi.resetModules()
  return {
    seed: await import('@/browser/webview/uiState/seedUiState'),
    layout: await import('@/browser/webview/layout/layoutStorage'),
    sanitize: await import('@/browser/webview/layout/layoutSanitize'),
    pane: await import('@/browser/webview/layout/paneLayout'),
    sidebar: await import('@/browser/webview/sidebarCollapsedPref'),
    pointer: await import('@/browser/webview/bootSessionPointer'),
    views: await import('@/browser/webview/sessionView/sessionViewStore'),
  }
}

/** A runtime connection answering `uiState.load` with `entries` and recording every put. */
function runtime(entries: UiStateEntry[] | 'never' | 'refuse' | 'busy') {
  const puts: UiStateWrite[] = []
  const request = vi.fn(async (route: `${string}.${string}`, payload?: unknown) => {
    if (route === 'uiState.load') {
      if (entries === 'never') return new Promise(() => {})
      // The class from the module registry the seed loaded, so its `instanceof` holds.
      const { RuntimeRequestError } = await import('@/browser/runtimeClient/RuntimeConnection')
      if (entries === 'refuse') {
        throw new RuntimeRequestError({ code: 'unknown_route', message: 'no uiState', retryable: false }, route)
      }
      if (entries === 'busy') {
        throw new RuntimeRequestError({ code: 'host_unavailable', message: 'no bridge yet', retryable: true }, route)
      }
      return { entries }
    }
    if (route === 'uiState.put') puts.push(...(payload as { writes: UiStateWrite[] }).writes)
    return undefined
  })
  return { connection: async () => ({ request }), puts, request }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0))

beforeEach(() => {
  store = new Map()
  ;(globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  }
})

afterEach(() => {
  delete (globalThis as { localStorage?: unknown }).localStorage
})

describe('UI state seed and mirror', () => {
  it("puts the runtime's rows in the cache and sends up what only the cache holds", async () => {
    const m = await load()
    const record = m.pane.defaultSessionPaneRecord()
    store.set('shift-active-session', 's-cache')
    store.set('shift-sidebar-collapsed', '1')
    store.set('nexus:sessionView', JSON.stringify({ s2: { usedAt: 2, layout: record } }))
    const rt = runtime([
      { scope: '', key: 'activeSession', value: 's-runtime' },
      { scope: '', key: 'sidebarWidth', value: '300' },
      { scope: '', key: 'layout', value: { filesTreeWidth: 333 } },
      { scope: 's1', key: 'view', value: { usedAt: 1, layout: record } as never },
    ])

    expect(await m.seed.seedUiStateFromRuntime(rt.connection)).toBe('seeded')
    await settle()

    expect(store.get('shift-active-session')).toBe('s-runtime')
    expect(store.get('shift-sidebar-width')).toBe('300')
    expect([...m.views.getSessionViews().keys()].sort()).toEqual(['s1', 's2'])
    expect(Object.keys(JSON.parse(store.get('nexus:sessionView') ?? '{}')).sort()).toEqual(['s1', 's2'])
    expect(m.layout.loadLayoutStorage().filesTreeWidth).toBe(
      m.sanitize.sanitizeLayoutStorage({ ...m.sanitize.defaultLayoutStorage(), filesTreeWidth: 333 }).filesTreeWidth,
    )
    const sent = rt.puts.map(w => `${w.scope}/${w.key}`).sort()
    expect(sent).toEqual(['/sidebarCollapsed', 's2/view'])
  })

  it("deletes the rows of the stores the session views replaced", async () => {
    const m = await load()
    const rt = runtime([
      { scope: '', key: 'conversationScroll', value: '{}' },
      { scope: 's1', key: 'layout', value: m.pane.defaultSessionPaneRecord() as never },
    ])
    await m.seed.seedUiStateFromRuntime(rt.connection)
    await settle()
    expect(rt.request).toHaveBeenCalledWith('uiState.load', {
      keys: expect.arrayContaining(['view', 'conversationScroll', 'layout']),
    })
    expect(rt.puts).toEqual(expect.arrayContaining([
      { scope: '', key: 'conversationScroll', value: null },
      { scope: 's1', key: 'layout', value: null },
    ]))
  })

  it('after boot sends each change: items, the layout blob, and each changed session view', async () => {
    const m = await load()
    const rt = runtime([])
    await m.seed.seedUiStateFromRuntime(rt.connection)
    await settle()
    rt.puts.length = 0

    m.sidebar.writeSidebarCollapsed(true)
    m.pointer.writeStoredActiveSessionId('s9')
    await settle()
    expect(rt.puts).toEqual([
      { scope: '', key: 'sidebarCollapsed', value: '1' },
      { scope: '', key: 'activeSession', value: 's9' },
    ])

    rt.puts.length = 0
    m.layout.updateLayoutStorage(prev => ({ ...prev, filesTreeVisible: true }))
    await settle()
    expect(rt.puts.map(w => `${w.scope}/${w.key}`)).toEqual(['/layout'])

    rt.puts.length = 0
    m.views.updateSessionView('a', 'scroll', { atBottom: true })
    m.views.updateSessionView('b', 'scroll', { atBottom: true })
    await settle()
    expect(rt.puts.map(w => `${w.scope}/${w.key}`).sort()).toEqual(['a/view', 'b/view'])

    rt.puts.length = 0
    m.views.removeSessionViews(['b'])
    await settle()
    expect(rt.puts).toEqual([{ scope: 'b', key: 'view', value: null }])
  })

  it('a runtime that answers late leaves the cache standing', async () => {
    const m = await load()
    store.set('shift-active-session', 's-cache')
    const rt = runtime('never')
    expect(await m.seed.seedUiStateFromRuntime(rt.connection, { timeoutMs: 10 })).toBe('timeout')
    expect(store.get('shift-active-session')).toBe('s-cache')
  })

  it('an answer after the boot stopped waiting is not applied', async () => {
    const m = await load()
    store.set('shift-active-session', 's-cache')
    const rt = runtime([{ scope: '', key: 'activeSession', value: 's-runtime' }])
    const giveUp = new AbortController()
    giveUp.abort()
    expect(await m.seed.seedUiStateFromRuntime(rt.connection, { signal: giveUp.signal })).toBe('timeout')
    expect(store.get('shift-active-session')).toBe('s-cache')
  })

  it('a runtime that refuses gets nothing sent afterwards', async () => {
    const m = await load()
    const rt = runtime('refuse')
    expect(await m.seed.seedUiStateFromRuntime(rt.connection)).toBe('failed')
    m.sidebar.writeSidebarCollapsed(true)
    await settle()
    expect(rt.puts).toEqual([])
  })

  it('any other failure leaves the cache standing and keeps sending changes', async () => {
    const m = await load()
    store.set('shift-active-session', 's-cache')
    const rt = runtime('busy')
    expect(await m.seed.seedUiStateFromRuntime(rt.connection)).toBe('failed')
    expect(store.get('shift-active-session')).toBe('s-cache')
    m.sidebar.writeSidebarCollapsed(true)
    await settle()
    expect(rt.puts).toEqual([{ scope: '', key: 'sidebarCollapsed', value: '1' }])
  })

  it("a change made just before quitting beats the runtime's older row at the next boot", async () => {
    const first = await load()
    await first.seed.seedUiStateFromRuntime(runtime([]).connection)
    first.sidebar.writeSidebarCollapsed(true)
    first.pointer.writeStoredActiveSessionId('s-new')
    first.layout.updateLayoutStorage(prev => ({ ...prev, filesTreeVisible: true }))
    await settle()

    // The client quits before the runtime writes its file, which still holds the values before.
    const m = await load()
    const rt = runtime([
      { scope: '', key: 'activeSession', value: 's-old' },
      { scope: '', key: 'sidebarCollapsed', value: '0' },
      { scope: '', key: 'sidebarWidth', value: '300' },
      { scope: '', key: 'layout', value: { filesTreeVisible: false } },
    ])
    expect(await m.seed.seedUiStateFromRuntime(rt.connection)).toBe('seeded')
    await settle()

    expect(store.get('shift-active-session')).toBe('s-new')
    expect(store.get('shift-sidebar-collapsed')).toBe('1')
    expect(m.layout.loadLayoutStorage().filesTreeVisible).toBe(true)
    // A row nobody changed still comes from the runtime.
    expect(store.get('shift-sidebar-width')).toBe('300')
    expect(rt.puts).toEqual(expect.arrayContaining([
      { scope: '', key: 'activeSession', value: 's-new' },
      { scope: '', key: 'sidebarCollapsed', value: '1' },
      { scope: '', key: 'layout', value: expect.objectContaining({ filesTreeVisible: true }) },
    ]))
  })

  it('a value removed just before quitting stays removed', async () => {
    const first = await load()
    await first.seed.seedUiStateFromRuntime(runtime([]).connection)
    first.pointer.writeStoredActiveSessionId('s1')
    store.delete('shift-active-session')
    await settle()

    const m = await load()
    const rt = runtime([{ scope: '', key: 'activeSession', value: 's1' }])
    await m.seed.seedUiStateFromRuntime(rt.connection)
    await settle()
    expect(store.has('shift-active-session')).toBe(false)
    expect(rt.puts).toContainEqual({ scope: '', key: 'activeSession', value: null })
  })

  it('once the runtime has had time to store a change, its rows win again', async () => {
    vi.useFakeTimers()
    try {
      const m = await load()
      const { UI_STATE_SETTLE_MS, unsavedUiStateKeys } = await import('@/browser/webview/uiState/uiStateUnsaved')
      await m.seed.seedUiStateFromRuntime(runtime([]).connection)
      await vi.advanceTimersByTimeAsync(UI_STATE_SETTLE_MS)
      expect([...unsavedUiStateKeys()]).toEqual([])

      m.sidebar.writeSidebarCollapsed(true)
      await vi.advanceTimersByTimeAsync(UI_STATE_SETTLE_MS - 1)
      expect([...unsavedUiStateKeys()]).toEqual(['sidebarCollapsed'])
      // Changed again: the first put's answer must not clear the newer change.
      m.sidebar.writeSidebarCollapsed(false)
      await vi.advanceTimersByTimeAsync(1)
      expect([...unsavedUiStateKeys()]).toEqual(['sidebarCollapsed'])
      await vi.advanceTimersByTimeAsync(UI_STATE_SETTLE_MS)
      expect([...unsavedUiStateKeys()]).toEqual([])
      expect(store.has('nexus:uiState:unsaved')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a put the runtime does not take keeps the change marked', async () => {
    vi.useFakeTimers()
    try {
      const m = await load()
      const { UI_STATE_SETTLE_MS, unsavedUiStateKeys } = await import('@/browser/webview/uiState/uiStateUnsaved')
      const connection = async () => ({
        request: async (route: string) => {
          if (route === 'uiState.put') throw new Error('gone')
          return { entries: [] }
        },
      })
      await m.seed.seedUiStateFromRuntime(connection)
      m.sidebar.writeSidebarCollapsed(true)
      await vi.advanceTimersByTimeAsync(UI_STATE_SETTLE_MS * 2)
      expect(unsavedUiStateKeys().has('sidebarCollapsed')).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('nothing is sent before the boot installs the sink', async () => {
    const m = await load()
    m.sidebar.writeSidebarCollapsed(true)
    const rt = runtime([])
    await m.seed.seedUiStateFromRuntime(rt.connection)
    await settle()
    // Only the boot's own upload of the cached value, not the earlier write as such.
    expect(rt.puts.filter(w => w.key !== 'layout')).toEqual([{ scope: '', key: 'sidebarCollapsed', value: '1' }])
  })
})
