/**
 * The runtime's UI-state store (F-43): writes are queued and reach the file together on the timer
 * or a `flush`; a read lays the queued writes over the file; a null value deletes; a failed flush
 * keeps its rows queued unless a newer write replaced them; rows are kept apart per client key.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HostBridge } from '../browser/runtimeHub/types'
import { UiStateStore, uiStateDbPath } from '../browser/uiState/uiStateStore'
import { RUNTIME_DIR_NAME } from '../branding/runtimeDir'

type Row = { value: string; at: number }

/** A host bridge whose `sqlite` keeps the one table in a map, keyed like its primary key. */
function fakeHost() {
  const rows = new Map<string, Row>()
  let failBatches = 0
  let duringFailure: (() => void) | undefined
  const calls: string[] = []
  const id = (p: unknown[]) => `${p[0]}|${p[1]}|${p[2]}`
  const host: HostBridge = {
    async request(route, payload) {
      const { capability, action } = route as { capability: string; action: string }
      const body = payload as { sql?: string; params?: unknown[]; statements?: { sql: string; params?: unknown[] }[] }
      calls.push(`${capability}.${action}`)
      if (capability === 'fs') return { ok: true, result: {} }
      if (action === 'batch') {
        // Chromium's SQLite is built with SQLITE_OMIT_UPSERT and refuses the clause.
        if (body.statements!.some(s => /\bON\s+CONFLICT\b/i.test(s.sql))) {
          return { ok: false, error: { code: 'SQLITE_ERROR', message: 'near "ON": syntax error' } } as never
        }
        const writes = body.statements!.filter(s => !s.sql.startsWith('CREATE'))
        if (writes.length > 0 && failBatches > 0) {
          failBatches -= 1
          duringFailure?.()
          return { ok: false, error: { code: 'SQLITE_IOERR', message: 'disk' } } as never
        }
        for (const s of writes) {
          if (s.sql.startsWith('INSERT')) rows.set(id(s.params!), { value: s.params![3] as string, at: s.params![4] as number })
          else if (s.sql.startsWith('DELETE')) rows.delete(id(s.params!))
        }
        return { ok: true, result: { results: [] } }
      }
      const [clientKey, scope] = body.params as string[]
      const out: unknown[][] = []
      for (const [key, row] of rows) {
        const [c, s, k] = key.split('|')
        if (c === clientKey && (scope === undefined || s === scope)) out.push([s, k, row.value])
      }
      return { ok: true, result: { rows: out, rowCount: out.length, truncated: false } }
    },
  }
  return {
    host,
    rows,
    calls,
    failNextBatches: (n: number, during?: () => void) => {
      failBatches = n
      duringFailure = during
    },
  }
}

function makeStore(host: HostBridge | null, flushDelayMs = 1000) {
  return new UiStateStore({ host: () => host, dbPath: async () => uiStateDbPath('/home/u'), flushDelayMs })
}

afterEach(() => {
  vi.useRealTimers()
})

describe('UiStateStore', () => {
  it('keeps the file under the user data root', () => {
    expect(uiStateDbPath('/home/u')).toBe(`/home/u/${RUNTIME_DIR_NAME}/ui_state.sqlite`)
  })

  it('queues writes, reads them back before the flush, and writes them on flush', async () => {
    const fake = fakeHost()
    const store = makeStore(fake.host)
    store.write('local:a', [{ scope: '', key: 'activeSession', value: 's1' }])
    expect(fake.rows.size).toBe(0)
    expect(await store.read('local:a')).toEqual([{ scope: '', key: 'activeSession', value: 's1' }])
    await store.flush()
    expect([...fake.rows.keys()]).toEqual(['local:a||activeSession'])
    expect(await store.read('local:a')).toEqual([{ scope: '', key: 'activeSession', value: 's1' }])
    store.dispose()
  })

  it('flushes on its own after the delay', async () => {
    vi.useFakeTimers()
    const fake = fakeHost()
    const store = makeStore(fake.host, 1000)
    store.write('local:a', [{ scope: 's1', key: 'layout', value: { panes: 1 } }])
    await vi.advanceTimersByTimeAsync(999)
    expect(fake.rows.size).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(fake.rows.get('local:a|s1|layout')?.value).toBe('{"panes":1}')
    store.dispose()
  })

  it('deletes a row written as null, queued or stored', async () => {
    const fake = fakeHost()
    const store = makeStore(fake.host)
    store.write('local:a', [{ scope: '', key: 'sidebarWidth', value: '300' }])
    await store.flush()
    store.write('local:a', [{ scope: '', key: 'sidebarWidth', value: null }])
    expect(await store.read('local:a')).toEqual([])
    await store.flush()
    expect(fake.rows.size).toBe(0)
    store.dispose()
  })

  it('keeps each client key apart and filters by key and scope', async () => {
    const fake = fakeHost()
    const store = makeStore(fake.host)
    store.write('local:a', [
      { scope: '', key: 'activeSession', value: 'a1' },
      { scope: 's1', key: 'layout', value: { x: 1 } },
      { scope: 's2', key: 'layout', value: { x: 2 } },
    ])
    store.write('pair:p', [{ scope: '', key: 'activeSession', value: 'p1' }])
    await store.flush()
    expect(await store.read('pair:p')).toEqual([{ scope: '', key: 'activeSession', value: 'p1' }])
    expect((await store.read('local:a', { keys: ['layout'] })).map(e => e.scope).sort()).toEqual(['s1', 's2'])
    expect(await store.read('local:a', { scope: 's2' })).toEqual([{ scope: 's2', key: 'layout', value: { x: 2 } }])
    store.dispose()
  })

  it('a failed flush keeps its rows queued; a newer write to the same row wins', async () => {
    const fake = fakeHost()
    const store = makeStore(fake.host)
    store.write('local:a', [
      { scope: '', key: 'activeSession', value: 'old' },
      { scope: '', key: 'sidebarWidth', value: '280' },
    ])
    await store.read('local:a') // brings the table up, so the next batch is the write
    // The newer write lands while the failing batch is in flight, after the queue was taken.
    fake.failNextBatches(1, () => store.write('local:a', [{ scope: '', key: 'activeSession', value: 'new' }]))
    await expect(store.flush()).rejects.toThrow('SQLITE_IOERR')
    expect(fake.rows.size).toBe(0)
    await store.flush()
    expect(fake.rows.get('local:a||activeSession')?.value).toBe('"new"')
    expect(fake.rows.get('local:a||sidebarWidth')?.value).toBe('"280"')
    store.dispose()
  })

  it('drops a value it cannot store', async () => {
    const fake = fakeHost()
    const store = makeStore(fake.host)
    store.write('local:a', [
      { scope: '', key: 'bad', value: Number.NaN as never },
      { scope: '', key: 'good', value: true },
    ])
    await store.flush()
    expect([...fake.rows.keys()]).toEqual(['local:a||good'])
    store.dispose()
  })

  it('with no host bridge a flush rejects and the rows stay queued', async () => {
    let host: HostBridge | null = null
    const fake = fakeHost()
    const store = new UiStateStore({ host: () => host, dbPath: async () => uiStateDbPath('/home/u') })
    store.write('local:a', [{ scope: '', key: 'good', value: true }])
    await expect(store.flush()).rejects.toThrow('host_unavailable')
    host = fake.host
    await store.flush()
    expect([...fake.rows.keys()]).toEqual(['local:a||good'])
    store.dispose()
  })
})
