import { describe, expect, it, vi } from 'vitest'
import {
  browserViewEndOf,
  browserViewFrameOf,
  browserViewTabsOf,
  watchBrowserTab,
  watchFailureOf,
  withPictureTab,
  type BrowserTabPicture,
  type BrowserViewConnection,
} from '../browser/webview/browserView/browserViewClient'
import { browserViewFramesTopic } from '../browserView/browserViewProtocol'

// A paired device's side of the tab pictures (F-24): which tab the pane shows, how a watch reads its
// frames and gives itself back, and how a refused watch is named.

const tab = (id: number, active = false) => ({ id, title: `T${id}`, url: `https://example.com/${id}`, active })

describe('withPictureTab', () => {
  it('shows the picked tab while it is open, else the desktop active tab, else the first', () => {
    const tabs = [tab(1), tab(2, true), tab(3)]
    expect(withPictureTab(tabs, 3).map(t => t.active)).toEqual([false, false, true])
    expect(withPictureTab(tabs, 9).map(t => t.active)).toEqual([false, true, false])
    expect(withPictureTab(tabs, undefined)).toBe(tabs)
    expect(withPictureTab([tab(4), tab(5)], undefined).map(t => t.active)).toEqual([true, false])
    expect(withPictureTab([], 1)).toEqual([])
  })
})

describe('payload readers', () => {
  it('reads tabs for the asked session only', () => {
    expect(browserViewTabsOf({ sessionId: 's1', tabs: [tab(1)] }, 's1')).toEqual([tab(1)])
    expect(browserViewTabsOf({ sessionId: 's2', tabs: [tab(1)] }, 's1')).toBeNull()
    expect(browserViewTabsOf(null, 's1')).toBeNull()
  })

  it('reads a frame, and nothing else as one', () => {
    expect(browserViewFrameOf({ tabId: 1, seq: 2, data: 'QQ==', width: 10, height: 5 })).toEqual({
      tabId: 1,
      seq: 2,
      mime: 'image/jpeg',
      data: 'QQ==',
      width: 10,
      height: 5,
    })
    expect(browserViewFrameOf({ tabId: 1, seq: 2 })).toBeNull()
    expect(browserViewFrameOf(null)).toBeNull()
  })

  it('names why a watch ended or was refused', () => {
    expect(browserViewEndOf({ reason: 'tab_closed' })).toBe('tab_closed')
    expect(browserViewEndOf({ reason: 'whatever' })).toBe('detached')
    expect(watchFailureOf({ wire: { code: 'conflict', data: { reason: 'disabled' } } })).toBe('disabled')
    expect(watchFailureOf({ wire: { code: 'conflict', data: { reason: 'limit' } } })).toBe('limit')
    expect(watchFailureOf({ wire: { code: 'not_found' } })).toBe('not_found')
    expect(watchFailureOf(new Error('boom'))).toBe('other')
  })
})

function fakeConnection(answer: (route: string, payload: unknown) => Promise<unknown>) {
  const listeners = new Map<string, (event: { type?: string; payload: unknown }) => void>()
  const requests: Array<{ route: string; payload: unknown }> = []
  const unsubscribed: string[] = []
  const connection = {
    request: (route: string, payload: unknown) => {
      requests.push({ route, payload })
      return answer(route, payload)
    },
    subscribe: (topic: string, listener: (event: { type?: string; payload: unknown }) => void) => {
      listeners.set(topic, listener)
      return () => {
        unsubscribed.push(topic)
        listeners.delete(topic)
      }
    },
  } as unknown as BrowserViewConnection
  return { connection, listeners, requests, unsubscribed }
}

describe('watchBrowserTab', () => {
  it('waits, shows each frame, and gives the watch back on release', async () => {
    const rig = fakeConnection(async route => (route === 'browserView.watch' ? { watchId: 'w1' } : { ok: true }))
    const seen: BrowserTabPicture[] = []
    const release = watchBrowserTab(rig.connection, { sessionId: 's1', tabId: 3 }, p => seen.push(p))
    expect(seen).toEqual([{ kind: 'waiting' }])
    const topic = browserViewFramesTopic('w1')
    await vi.waitFor(() => expect(rig.listeners.has(topic)).toBe(true))
    rig.listeners.get(topic)!({ type: 'frame', payload: { tabId: 3, seq: 1, data: 'QQ==', width: 1, height: 1 } })
    rig.listeners.get(topic)!({ payload: null })
    expect(seen.slice(1)).toEqual([
      { kind: 'frame', frame: { tabId: 3, seq: 1, mime: 'image/jpeg', data: 'QQ==', width: 1, height: 1 } },
    ])
    release()
    expect(rig.unsubscribed).toEqual([topic])
    expect(rig.requests.at(-1)).toEqual({ route: 'browserView.unwatch', payload: { watchId: 'w1' } })
  })

  it('a watch answered after release is given back at once and heard by no one', async () => {
    let resolveWatch!: (value: unknown) => void
    const rig = fakeConnection(route =>
      route === 'browserView.watch' ? new Promise(resolve => (resolveWatch = resolve)) : Promise.resolve({ ok: true }),
    )
    const seen: BrowserTabPicture[] = []
    const release = watchBrowserTab(rig.connection, { sessionId: 's1', tabId: 3 }, p => seen.push(p))
    release()
    resolveWatch({ watchId: 'w2' })
    await vi.waitFor(() => expect(rig.requests.at(-1)).toEqual({ route: 'browserView.unwatch', payload: { watchId: 'w2' } }))
    expect(rig.listeners.size).toBe(0)
    expect(seen).toEqual([{ kind: 'waiting' }])
  })

  it('a refused watch says why', async () => {
    const rig = fakeConnection(async () => {
      throw { wire: { code: 'conflict', data: { reason: 'disabled' } } }
    })
    const seen: BrowserTabPicture[] = []
    watchBrowserTab(rig.connection, { sessionId: 's1', tabId: 3 }, p => seen.push(p))
    await vi.waitFor(() => expect(seen.at(-1)).toEqual({ kind: 'failed', reason: 'disabled' }))
  })

  it('asks again after the host lost the stream, and after the link came back', async () => {
    let n = 0
    const rig = fakeConnection(async route => (route === 'browserView.watch' ? { watchId: `w${++n}` } : { ok: true }))
    const linkListeners: Array<(state: { status: string }) => void> = []
    const connection = Object.assign(rig.connection, {
      watchLinkState: (listener: (state: { status: string }) => void) => {
        linkListeners.push(listener)
        listener({ status: 'ready' })
        return () => undefined
      },
    }) as unknown as BrowserViewConnection
    const timers: Array<() => void> = []
    const seen: BrowserTabPicture[] = []
    const release = watchBrowserTab(connection, { sessionId: 's1', tabId: 3 }, p => seen.push(p), {
      set: run => timers.push(run),
      clear: () => undefined,
    })
    await vi.waitFor(() => expect(rig.listeners.has(browserViewFramesTopic('w1'))).toBe(true))
    rig.listeners.get(browserViewFramesTopic('w1'))!({ type: 'ended', payload: { reason: 'host_gone' } })
    expect(seen.at(-1)).toEqual({ kind: 'ended', reason: 'host_gone' })
    expect(timers).toHaveLength(1)
    timers.shift()!()
    await vi.waitFor(() => expect(rig.listeners.has(browserViewFramesTopic('w2'))).toBe(true))

    // The link drops and comes back: the runtime let the watch go, so it is asked for again.
    for (const listener of linkListeners) listener({ status: 'disconnected' })
    for (const listener of linkListeners) listener({ status: 'ready' })
    expect(timers).toHaveLength(1)
    timers.shift()!()
    await vi.waitFor(() => expect(rig.listeners.has(browserViewFramesTopic('w3'))).toBe(true))
    release()
  })

  it('keeps asking, less often each time, while the host cannot answer', async () => {
    let up = false
    const rig = fakeConnection(async route => {
      if (route === 'browserView.watch' && !up) throw { wire: { code: 'host_unavailable' } }
      return { watchId: 'w1' }
    })
    const timers: Array<{ run: () => void; ms: number }> = []
    const seen: BrowserTabPicture[] = []
    const release = watchBrowserTab(rig.connection, { sessionId: 's1', tabId: 3 }, p => seen.push(p), {
      set: (run, ms) => timers.push({ run, ms }),
      clear: () => undefined,
    })
    await vi.waitFor(() => expect(timers).toHaveLength(1))
    expect(seen.at(-1)).toEqual({ kind: 'failed', reason: 'other' })
    timers[0]!.run()
    await vi.waitFor(() => expect(timers).toHaveLength(2))
    expect(timers[1]!.ms).toBeGreaterThan(timers[0]!.ms)
    up = true
    timers[1]!.run()
    await vi.waitFor(() => expect(rig.listeners.has(browserViewFramesTopic('w1'))).toBe(true))
    release()
  })

  it('does not ask again after the tab closed or the desktop switched the view off', async () => {
    const rig = fakeConnection(async route => (route === 'browserView.watch' ? { watchId: 'w1' } : { ok: true }))
    const timers: Array<() => void> = []
    watchBrowserTab(rig.connection, { sessionId: 's1', tabId: 3 }, () => undefined, {
      set: run => timers.push(run),
      clear: () => undefined,
    })
    await vi.waitFor(() => expect(rig.listeners.has(browserViewFramesTopic('w1'))).toBe(true))
    rig.listeners.get(browserViewFramesTopic('w1'))!({ type: 'ended', payload: { reason: 'disabled' } })
    expect(timers).toHaveLength(0)
  })

  it('says when the tab closed, and has nothing left to give back', async () => {
    const rig = fakeConnection(async route => (route === 'browserView.watch' ? { watchId: 'w1' } : { ok: true }))
    const timers: Array<() => void> = []
    const seen: BrowserTabPicture[] = []
    const release = watchBrowserTab(rig.connection, { sessionId: 's1', tabId: 3 }, p => seen.push(p), {
      set: run => timers.push(run),
      clear: () => undefined,
    })
    const topic = browserViewFramesTopic('w1')
    await vi.waitFor(() => expect(rig.listeners.has(topic)).toBe(true))
    rig.listeners.get(topic)!({ type: 'ended', payload: { reason: 'tab_closed' } })
    expect(seen.at(-1)).toEqual({ kind: 'ended', reason: 'tab_closed' })
    expect(rig.unsubscribed).toEqual([topic])
    expect(timers).toHaveLength(0)
    release()
    expect(rig.requests.map(r => r.route)).toEqual(['browserView.watch'])
  })
})
