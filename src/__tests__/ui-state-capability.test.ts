/**
 * `uiState` on the runtime protocol (F-43): the hub gives this machine's own shell window the
 * fixed key `local:desktop`, whatever client id it states, and no key to any other local client;
 * every action works on the caller's own key only, so clients never see each other's rows and the
 * shell window reads its rows back after it comes back with a new client id; session rows are
 * visible and writable only for sessions in the grant.
 */
import { describe, expect, it, vi } from 'vitest'
import type { RuntimeFs } from '../utils/fs/runtimeFs'
import { createMessagePortTransport } from '../browser/runtimeTransport'
import { CapabilityRegistry, ConnectionHub, TopicBroker, type RuntimeContext } from '../browser/runtimeHub'
import type { ConnectionInfo, HostBridge } from '../browser/runtimeHub/types'
import { registerUiStateCapability } from '../browser/runtimeHub/uiStateCapability'
import { connectRuntime, isRuntimeRequestError } from '../browser/runtimeClient'
import { UiStateStore } from '../browser/uiState/uiStateStore'

/** A host whose sqlite answers from a map; enough for the store's three statements. */
function memoryHost(): HostBridge {
  const rows = new Map<string, string>()
  return {
    async request(route, payload) {
      const { capability, action } = route as { capability: string; action: string }
      const body = payload as { params?: string[]; statements?: { sql: string; params?: string[] }[] }
      if (capability === 'fs') return { ok: true, result: {} }
      if (action === 'batch') {
        for (const s of body.statements!) {
          const p = s.params ?? []
          if (s.sql.startsWith('INSERT')) rows.set(`${p[0]}|${p[1]}|${p[2]}`, p[3]!)
          else if (s.sql.startsWith('DELETE')) rows.delete(`${p[0]}|${p[1]}|${p[2]}`)
        }
        return { ok: true, result: { results: [] } }
      }
      const [clientKey, scope] = body.params!
      const out = [...rows]
        .map(([k, v]) => [...k.split('|'), v])
        .filter(([c, s]) => c === clientKey && (scope === undefined || s === scope))
        .map(([, s, k, v]) => [s, k, v])
      return { ok: true, result: { rows: out, rowCount: out.length, truncated: false } }
    },
  }
}

function rig() {
  const registry = new CapabilityRegistry()
  const broker = new TopicBroker()
  const host = memoryHost()
  const store = new UiStateStore({ host: () => host, dbPath: async () => '/h/.state/ui_state.sqlite' })
  registerUiStateCapability(registry, () => store)
  const context: RuntimeContext = {
    fs: {} as RuntimeFs,
    host: null,
    homeDir: '/h',
    publish: (id, payload, opts) => broker.publish(id, payload, opts),
    connections: () => hub.list(),
    webUiBridge: { homeDir: '/h', fs: {} as RuntimeFs, broadcastEvent: vi.fn(), directBridge: null },
  }
  const hub = new ConnectionHub({ registry, broker, context, runtimeVersion: 'ui-state', bootstrap: () => undefined })
  const connect = (clientId: string, kind: 'desktop-shell' | 'panel-host' = 'desktop-shell') => {
    const channel = new MessageChannel()
    hub.attach(createMessagePortTransport(channel.port1))
    return connectRuntime({ transport: createMessagePortTransport(channel.port2), client: { clientId, kind } })
  }
  return { registry, hub, store, connect }
}

const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    error => (isRuntimeRequestError(error) ? error.code : String(error)),
  )

describe('uiState capability', () => {
  it('gives the shell window the fixed local key, whatever client id it states', async () => {
    const { hub, connect } = rig()
    const a = await connect('window-a')
    expect(hub.list()[0]!.clientKey).toBe('local:desktop')
    a.close()
  })

  it('the shell window reads its rows back after it comes back with a new client id', async () => {
    const { connect } = rig()
    const first = await connect('window-a')
    await first.request('uiState.put', {
      writes: [
        { scope: '', key: 'sidebarWidth', value: '320' },
        { scope: 's1', key: 'layout', value: { maximized: null } },
      ],
    })
    first.close()
    const again = await connect('window-after-cleared-storage')
    expect(await again.request('uiState.loadSession', { sessionId: 's1' })).toEqual({
      entries: [{ scope: 's1', key: 'layout', value: { maximized: null } }],
    })
    expect(await again.request('uiState.load', { keys: ['sidebarWidth'] })).toEqual({
      entries: [{ scope: '', key: 'sidebarWidth', value: '320' }],
    })
    again.close()
  })

  it('a local client that is not the shell window has no key and is refused', async () => {
    const { hub, connect } = rig()
    const panel = await connect('panel-1', 'panel-host')
    expect(hub.list()[0]!.clientKey).toBeUndefined()
    expect(await codeOf(panel.request('uiState.load', {}))).toBe('forbidden_scope')
    expect(await codeOf(panel.request('uiState.put', { writes: [] }))).toBe('forbidden_scope')
    panel.close()
  })

  it('refuses a malformed write before storing anything', async () => {
    const { connect } = rig()
    const a = await connect('window-a')
    expect(await codeOf(a.request('uiState.put', { writes: [{ scope: '', key: 'bad key', value: 1 }] }))).toBe('bad_payload')
    expect(await codeOf(a.request('uiState.put', { writes: [{ scope: '\u0001', key: 'k', value: 1 }] }))).toBe('bad_payload')
    expect(await a.request('uiState.load', {})).toEqual({ entries: [] })
    a.close()
  })

  it('is offered at observe', () => {
    const { registry } = rig()
    const acts = registry.advertise({ mode: 'observe', sessions: 'all' }).find(c => c.cap === 'uiState')?.acts
    expect([...(acts ?? [])].sort()).toEqual(['load', 'loadSession', 'put'])
  })

  describe('a connection granted some sessions only', () => {
    const conn = (clientKey: string | undefined): ConnectionInfo => ({
      connectionId: 'c',
      clientId: 'device',
      kind: 'browser',
      scope: { mode: 'control', sessions: ['s1'] },
      transport: 'websocket',
      connectedAt: 0,
      ...(clientKey ? { clientKey } : {}),
    })
    const call = (registry: CapabilityRegistry, act: string, payload: unknown, info: ConnectionInfo) =>
      registry
        .resolve('uiState', act)!
        .handle({ id: '1', route: { cap: 'uiState', act }, payload, conn: info } as never, {} as never)

    it('writes and reads only the sessions it may see', async () => {
      const { registry, store } = rig()
      store.write('pair:p', [
        { scope: 's1', key: 'layout', value: { a: 1 } },
        { scope: 's2', key: 'layout', value: { b: 2 } },
        { scope: '', key: 'activeSession', value: 's1' },
      ])
      const loaded = (await call(registry, 'load', {}, conn('pair:p'))) as { entries: { scope: string }[] }
      expect(loaded.entries.map(e => e.scope).sort()).toEqual(['', 's1'])
      await expect(
        call(registry, 'put', { writes: [{ scope: 's2', key: 'layout', value: { c: 3 } }] }, conn('pair:p')),
      ).rejects.toMatchObject({ code: 'forbidden_scope' })
      expect(await store.read('pair:p', { scope: 's2' })).toEqual([{ scope: 's2', key: 'layout', value: { b: 2 } }])
    })

    it('reads under its own key only', async () => {
      const { registry, store } = rig()
      store.write('pair:other', [{ scope: '', key: 'activeSession', value: 'theirs' }])
      expect(await call(registry, 'load', {}, conn('pair:p'))).toEqual({ entries: [] })
      await expect(call(registry, 'load', {}, conn(undefined))).rejects.toMatchObject({ code: 'forbidden_scope' })
    })
  })
})
