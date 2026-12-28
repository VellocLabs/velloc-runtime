import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DirectPortBridgeTransport } from '../browser/bridge/DirectPortBridgeTransport'
import type { BrowserBridgeTransport } from '../browser/bridge/browserBridgeProtocol'
import { runtimeAppUsage } from '../mods/app/appUsageCalls'
import type { RequestLogRow } from '../models/usage/requestLogStore'
import {
  attachRequestLogBridge,
  readRequestLog,
  recordRequest,
  requestLogIdle,
  requestLogQueueLength,
  resetRequestLog,
} from '../models/usage/requestLogWriter'

type SqlValue = null | number | string
type HostRequest = { id: string; route: { capability: string; action: string }; payload: Record<string, unknown> }

const T0 = Date.UTC(2031, 2, 10, 0, 0, 0)
const HOUR = { from: T0, to: T0 + 3_600_000, by: 'hour' as const }

const row = (durationMs = 1): RequestLogRow => ({
  startedMs: T0 + 60_000,
  durationMs,
  provider: 'acme',
  model: 'acme-large',
  usage: { inputTokens: 1, outputTokens: 1 },
  outcome: 'ok',
})

/** One host with one usage file, and the ports to it that a client attaches one after another. */
function makeHost() {
  const db = new DatabaseSync(':memory:')
  const served: string[] = []
  const ends: MessagePort[] = []
  /** Asked before each call is served; what it does happens while the call is in flight. */
  let onCall: (count: number) => void = () => {}
  let failWith: string | undefined

  const answer = ({ route, payload }: HostRequest): unknown => {
    if (route.capability === 'fs') return route.action === 'userHome' ? '/home/tester' : route.action === 'exists' ? false : { ok: true }
    if (route.action === 'query') {
      const statement = db.prepare(String(payload.sql))
      statement.setReturnArrays(true)
      const rows = statement.all(...((payload.params ?? []) as SqlValue[]))
      return { rows, rowCount: rows.length, truncated: false }
    }
    db.exec('BEGIN')
    try {
      const results = (payload.statements as Array<{ sql: string; params?: SqlValue[] }>).map(({ sql, params }) => ({
        rowsAffected: Number(db.prepare(sql).run(...(params ?? [])).changes),
      }))
      db.exec('COMMIT')
      return { results }
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  const connect = (): DirectPortBridgeTransport => {
    const { port1, port2 } = new MessageChannel()
    ends.push(port2)
    port2.onmessage = event => {
      const request = JSON.parse(event.data as string) as HostRequest
      served.push(`${request.route.capability}.${request.route.action}`)
      onCall(served.length)
      const reply = (body: object) => port2.postMessage(JSON.stringify({ hostBridge: true, direction: 'response', id: request.id, route: request.route, ...body }))
      if (failWith && request.route.capability === 'sqlite') return reply({ ok: false, error: { code: failWith, message: 'refused' } })
      try {
        reply({ ok: true, result: answer(request) })
      } catch (error) {
        reply({ ok: false, error: { code: 'SQLITE_ERROR', message: String(error) } })
      }
    }
    return new DirectPortBridgeTransport({ port: port1 })
  }
  return {
    served,
    connect,
    durations: () => (db.prepare('SELECT duration_ms AS d FROM sends ORDER BY id').all() as Array<{ d: number }>).map(({ d }) => d),
    tables: () => (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(({ name }) => name),
    during: (act: (count: number) => void) => (onCall = act),
    failAll: (code: string | undefined) => (failWith = code),
    close: () => ends.forEach(end => end.close()),
  }
}

let host: ReturnType<typeof makeHost>

/** The client's side: the port that is current, and its replacement by a newer one. */
function makeClient(how: 'retire' | 'dispose') {
  host = makeHost()
  let current: DirectPortBridgeTransport | null = host.connect()
  return {
    port: () => current,
    drop: () => {
      current?.[how]()
      current = null
    },
    reconnect: () => {
      current?.[how]()
      current = host.connect()
    },
  }
}

afterEach(async () => {
  vi.useRealTimers()
  await requestLogIdle()
  resetRequestLog()
  host.close()
})

describe('a read of the usage log while the host connection is replaced', () => {
  it.each(['retire', 'dispose'] as const)('answers, whichever call of the open the port is replaced under (%s)', async how => {
    const undisturbed = makeClient(how)
    await runtimeAppUsage(HOUR, undisturbed.port)
    const steps = host.served.length
    expect(steps).toBeGreaterThan(5)
    host.close()
    resetRequestLog()
    for (let step = 1; step <= steps; step += 1) {
      const client = makeClient(how)
      host.during(count => {
        if (count === step) client.reconnect()
      })
      expect(await runtimeAppUsage(HOUR, client.port), `replaced during call ${step}`).toMatchObject({ by: 'hour', buckets: [] })
      expect(host.tables()).toContain('sends')
      host.close()
      resetRequestLog()
    }
  })

  it('waits for the next port when the old one ended first', async () => {
    const client = makeClient('dispose')
    host.during(count => {
      if (count !== 3) return
      client.drop()
      setTimeout(client.reconnect, 250)
    })
    expect(await runtimeAppUsage(HOUR, client.port)).toMatchObject({ by: 'hour' })
  })

  it.each([false, true])('says why when no port comes back, and a later read answers (read before: %s)', async before => {
    const client = makeClient('dispose')
    if (before) await runtimeAppUsage(HOUR, client.port)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    client.drop()
    const read = expect(runtimeAppUsage(HOUR, client.port)).rejects.toMatchObject({
      name: 'NotSupportedError',
      message: '$.usage.query: the usage log is not available (transport_disposed)',
    })
    await vi.advanceTimersByTimeAsync(6_000)
    await read
    vi.useRealTimers()
    client.reconnect()
    expect(await runtimeAppUsage(HOUR, client.port)).toMatchObject({ by: 'hour' })
  })

  it('is not tried again for a failure of the file itself', async () => {
    const client = makeClient('retire')
    host.failAll('SQLITE_CORRUPT')
    await expect(readRequestLog(client.port, async () => true)).rejects.toMatchObject({ name: 'RequestLogUnavailableError', code: 'SQLITE_CORRUPT' })
    expect(host.served.filter(call => call.startsWith('sqlite.'))).toHaveLength(1)
    host.failAll(undefined)
    expect(await readRequestLog(client.port, async () => true)).toBe(true)
  })
})

describe('the writer while the host connection is replaced', () => {
  it('keeps the waiting rows and writes them once the open succeeds', async () => {
    const client = makeClient('dispose')
    /** A session's bridge: one object over whichever port is current. */
    const session = { request: (request: never) => client.port()!.request(request) } as unknown as BrowserBridgeTransport
    let cut = false
    host.during(() => {
      if (cut || host.served.at(-1) !== 'sqlite.batch') return
      cut = true
      client.reconnect()
    })
    attachRequestLogBridge(session)
    recordRequest(row(1), session)
    recordRequest(row(2), session)
    await requestLogIdle()
    expect(cut).toBe(true)
    expect(host.durations()).toEqual([1, 2])
    recordRequest(row(3), session)
    await requestLogIdle()
    expect(host.durations()).toEqual([1, 2, 3])
  })

  it('drops only the rows of a bridge that never comes back', async () => {
    const client = makeClient('dispose')
    const dead = host.connect()
    dead.dispose()
    recordRequest(row(1), dead)
    recordRequest(row(2), dead)
    recordRequest(row(3), client.port()!)
    await requestLogIdle()
    expect(requestLogQueueLength()).toBe(0)
    expect(host.durations()).toEqual([3])
  }, 15_000)
})
