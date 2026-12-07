/**
 * A closed window's page may be destroyed (P-2): what the runtime does in its
 * place, and what keeps the page while it holds work that exists nowhere else.
 */
import { describe, expect, it, vi } from 'vitest'

import { isDesktopWindow, raiseToastForClosedWindow } from '../browser/runtimeHub/closedWindowStandIn'
import { PresenceTable } from '../browser/runtimeHub/presence'
import type { ConnectionInfo } from '../browser/runtimeHub/types'
import { ownByPage, watchPage } from '../browser/worker/pageGoneWatch'
import { MarkdownParseClient } from '../components/assistant-ui/off-thread-markdown'
import { createParkedPageHold } from '../glic/parkedPageHold'

const connection = (over: Partial<ConnectionInfo> = {}): ConnectionInfo =>
  ({
    connectionId: 'c1',
    clientId: 'client',
    kind: 'desktop',
    scope: { mode: 'full', sessions: 'all' },
    transport: 'port',
    connectedAt: 0,
    ...over,
  }) as ConnectionInfo

const turnEnd = { message: 'waiting for your input', title: 'A session', notificationType: 'turn_complete' }

function toast(connections: ConnectionInfo[], notification: Parameters<typeof raiseToastForClosedWindow>[0]) {
  const request = vi.fn(async () => ({ ok: true }))
  raiseToastForClosedWindow(notification, {
    connections: () => connections,
    host: () => ({ request }),
    defaultPanelId: 'panel',
  })
  return request
}

describe('the toast for a closed window', () => {
  it('is asked of the host when no desktop window is connected', () => {
    const request = toast([connection({ transport: 'websocket' }), connection({ delegated: true })], turnEnd)
    expect(request).toHaveBeenCalledTimes(1)
    expect(request.mock.calls[0]).toEqual([expect.objectContaining({ capability: 'ui', action: 'showNotification' }), turnEnd])
  })

  it('is left to the window that owns the panel', () => {
    expect(toast([connection()], turnEnd)).not.toHaveBeenCalled()
    expect(toast([connection({ panelId: 'other' })], { ...turnEnd, panelId: 'panel' })).toHaveBeenCalledTimes(1)
  })

  it('is not raised for a mod state line, which a client words', () => {
    expect(toast([], { ...turnEnd, mod: { plugin: 'p', state: 'dead' } })).not.toHaveBeenCalled()
  })

  it('counts only a full port client as a desktop window', () => {
    expect(isDesktopWindow(connection())).toBe(true)
    expect(isDesktopWindow(connection({ scope: { mode: 'control', sessions: 'all' } }))).toBe(false)
  })
})

describe('what a closed window was viewing', () => {
  it('stays viewed until a window of its panel views something again', () => {
    const table = new PresenceTable()
    table.set('c1', 's1')
    table.removeWindow('c1', 'panel')
    expect(table.isViewed('s1')).toBe(true)
    expect(table.viewedSessions().size).toBe(0)

    table.reclaim('panel')
    expect(table.isViewed('s1')).toBe(false)
  })

  it('is dropped with a connection that is no window', () => {
    const table = new PresenceTable()
    table.set('c1', 's1')
    table.remove('c1')
    expect(table.isViewed('s1')).toBe(false)
  })
})

function fakeDocument(initial: DocumentVisibilityState) {
  const listeners: Array<() => void> = []
  const doc = {
    visibilityState: initial,
    addEventListener: (_type: string, listener: () => void) => listeners.push(listener),
  }
  return {
    doc: doc as unknown as Document,
    show(state: DocumentVisibilityState) {
      doc.visibilityState = state
      for (const listener of listeners) listener()
    },
  }
}

describe('the hold on a closed window page', () => {
  it('runs a worker only while the page is hidden and held', () => {
    const page = fakeDocument('visible')
    let running = 0
    const hold = createParkedPageHold({
      doc: () => page.doc,
      spawn: () => {
        running += 1
        return { terminate: () => void (running -= 1) }
      },
    })
    const first = hold()
    const second = hold()
    expect(running).toBe(0)
    page.show('hidden')
    expect(running).toBe(1)
    first()
    first()
    expect(running).toBe(1)
    second()
    expect(running).toBe(0)
  })
})

describe('the markdown worker of a hidden page', () => {
  it('is let go on hiding and not started again while hidden', async () => {
    const page = fakeDocument('visible')
    const terminate = vi.fn()
    const spawn = vi.fn(() => {
      const worker = {
        terminate,
        onmessage: null as ((event: { data: unknown }) => void) | null,
        postMessage: (message: { id: number }) => {
          queueMicrotask(() => worker.onmessage?.({ data: { id: message.id, tree: { type: 'root', children: [] } } }))
        },
      }
      return worker as unknown as Worker
    })
    const client = new MarkdownParseClient(spawn, 30_000, page.doc)
    await client.parse('a')
    page.show('hidden')
    expect(terminate).toHaveBeenCalledTimes(1)
    await client.parse('b')
    expect(spawn).toHaveBeenCalledTimes(1)
  })
})

describe('a page that went away without saying so', () => {
  const lock = 'velloc-page-alive:11111111-2222-3333-4444-555555555555'

  function fakeLocks() {
    const waiting: Array<() => void> = []
    const request = vi.fn((_name: string, granted: () => void) => {
      waiting.push(granted)
      return Promise.resolve()
    })
    return { locks: { request } as unknown as LockManager, request, die: () => waiting.splice(0).forEach(g => g()) }
  }

  it('has its port and everything it attached released once its lock is free', () => {
    const port = {} as MessagePort
    const { locks, request, die } = fakeLocks()
    const released: string[] = []
    watchPage(port, lock, () => released.push('port'), locks)
    watchPage(port, lock, () => released.push('again'), locks)
    ownByPage(port, () => released.push('connection'))
    expect(request).toHaveBeenCalledTimes(1)
    expect(released).toEqual([])
    die()
    expect(released).toEqual(['port', 'connection'])
  })

  it('cannot make the runtime wait on another lock', () => {
    const { locks, request } = fakeLocks()
    watchPage({} as MessagePort, 'velloc-runtime-alive:dev', () => {}, locks)
    watchPage({} as MessagePort, 42, () => {}, locks)
    expect(request).not.toHaveBeenCalled()
  })
})
