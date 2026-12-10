/**
 * The per-session record store (F-9): each record is the `layout` part of its session's view,
 * written through on every change, the session stamped as used on switch, and gone with a deleted
 * session's view; the per-kind weights stay in the layout blob.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { flushLayoutStorage, LAYOUT_STORAGE_KEY } from '@/browser/webview/layout/layoutStorage'
import { sideRegionMetrics } from '@/browser/webview/layout/paneGeometry'
import {
  defaultSessionPaneRecord,
  openPane,
  panesIn,
  type PaneLayout,
  type SidePaneKind,
} from '@/browser/webview/layout/paneLayout'
import { rootPaneWeightsByKind } from '@/browser/webview/layout/paneResize'
import { createSessionLayoutsStore } from '@/browser/webview/layout/sessionLayouts'
import {
  flushSessionViews,
  getSessionView,
  resetSessionViewsForTests,
  SESSION_VIEW_STORAGE_KEY,
} from '@/browser/webview/sessionView/sessionViewStore'

describe('createSessionLayoutsStore', () => {
  let store: Map<string, string>
  let now: number

  beforeEach(() => {
    store = new Map()
    now = 1000
    ;(globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
    }
    resetSessionViewsForTests(() => now)
  })

  afterEach(() => {
    flushLayoutStorage()
    flushSessionViews()
    delete (globalThis as { localStorage?: unknown }).localStorage
  })

  const storedViews = () => JSON.parse(store.get(SESSION_VIEW_STORAGE_KEY) ?? '{}') as Record<string, { layout?: unknown }>

  it("seeds from the session views, serves defaults for unknown sessions, and writes through", () => {
    store.set(SESSION_VIEW_STORAGE_KEY, JSON.stringify({ a: { usedAt: 3, layout: { ...openPane(defaultSessionPaneRecord(), 'diff', {}), usedAt: 3 } } }))
    resetSessionViewsForTests(() => now)
    const layouts = createSessionLayoutsStore(() => now)
    expect(panesIn(layouts.get('a').layout)).toEqual(['diff'])
    expect(layouts.get('b')).toEqual(defaultSessionPaneRecord())
    expect(layouts.getSnapshot().records.has('b')).toBe(false)

    let notified = 0
    layouts.subscribe(() => notified++)
    layouts.put('b', openPane(defaultSessionPaneRecord(), 'tasks', {}))
    expect(notified).toBe(1)
    expect(layouts.get('b').usedAt).toBe(1000)
    flushSessionViews()
    expect(Object.keys(storedViews()).sort()).toEqual(['a', 'b'])
    expect(store.get(LAYOUT_STORAGE_KEY) ?? '').not.toContain('sessions')
  })

  it('an unchanged record writes nothing; touch marks the session used; remove forgets its view', () => {
    const layouts = createSessionLayoutsStore(() => now)
    const record = openPane(defaultSessionPaneRecord(), 'diff', {})
    layouts.put('a', record)
    const before = layouts.getSnapshot()
    layouts.put('a', record)
    expect(layouts.getSnapshot()).toBe(before)
    now = 2000
    layouts.touch('a')
    expect(getSessionView('a')?.usedAt).toBe(2000)
    // A touch alone is no layout change: the snapshot the shell draws stays.
    expect(layouts.getSnapshot()).toBe(before)
    layouts.touch('unknown')
    expect(getSessionView('unknown')).toBeUndefined()
    layouts.remove(['a', 'zz'])
    expect(layouts.getSnapshot().records.size).toBe(0)
    flushSessionViews()
    expect(storedViews()).toEqual({})
  })

  it("two stores in one page see each other's records and weights", () => {
    const a = createSessionLayoutsStore(() => now)
    const b = createSessionLayoutsStore(() => now)
    a.put('x', openPane(defaultSessionPaneRecord(), 'diff', {}))
    b.put('y', openPane(defaultSessionPaneRecord(), 'tasks', {}))
    expect([...a.getSnapshot().records.keys()].sort()).toEqual(['x', 'y'])
    a.setWeight('diff', 2)
    flushLayoutStorage()
    b.setWeight('tasks', 1.5)
    flushLayoutStorage()
    expect(JSON.parse(store.get(LAYOUT_STORAGE_KEY)!).paneWeightByKind).toEqual({ diff: 2, tasks: 1.5 })
    b.remove(['y'])
    expect([...a.getSnapshot().records.keys()]).toEqual(['x'])
  })

  it('remembers a kind weight once, rounded', () => {
    const layouts = createSessionLayoutsStore(() => now)
    layouts.setWeight('diff', 2.123456)
    layouts.setWeight('tasks', Number.NaN)
    expect(layouts.getSnapshot().weights).toEqual({ diff: 2.1235 })
    const snap = layouts.getSnapshot()
    layouts.setWeight('diff', 2.1235)
    expect(layouts.getSnapshot()).toBe(snap)
  })

  // A separator run ends in the record's layout plus the root-row kinds'
  // weights: the run lands in one write of the session views and one of the
  // blob, and the weight a kind was left at is what it opens at in another session.
  it('a resize commit is one stored write per key, and the kind reopens at that weight', () => {
    const layouts = createSessionLayoutsStore(() => now)
    const writes: string[] = []
    const raw = (globalThis as { localStorage: Storage }).localStorage
    const setItem = raw.setItem.bind(raw)
    raw.setItem = (k: string, v: string) => {
      writes.push(k)
      setItem(k, v)
    }
    const resized: PaneLayout = {
      root: { id: 'root', axis: 'row', weight: 1, children: [{ pane: 'chat', weight: 2.4 }, { pane: 'diff', weight: 2.6 }] },
    }
    layouts.put('a', { ...defaultSessionPaneRecord(), layout: resized })
    for (const [kind, weight] of Object.entries(rootPaneWeightsByKind(resized))) {
      layouts.setWeight(kind as SidePaneKind, weight!)
    }
    expect(writes).toEqual([])
    flushLayoutStorage()
    flushSessionViews()
    expect(writes.sort()).toEqual([LAYOUT_STORAGE_KEY, SESSION_VIEW_STORAGE_KEY].sort())
    const views = JSON.parse(store.get(SESSION_VIEW_STORAGE_KEY)!) as Record<string, { layout: { layout: PaneLayout } }>
    const blob = JSON.parse(store.get(LAYOUT_STORAGE_KEY)!) as { paneWeightByKind: Record<string, number> }
    expect(views.a.layout.layout.root.children[1].weight).toBe(2.6)
    expect(blob.paneWeightByKind.diff).toBeCloseTo((2.6 * 2) / 2.4, 4)
    // Another session opening Diff gets the same chat:pane share.
    const other = openPane(defaultSessionPaneRecord(), 'diff', layouts.getSnapshot().weights)
    expect(sideRegionMetrics(other.layout).share).toBeCloseTo(sideRegionMetrics(resized).share, 4)
  })
})
