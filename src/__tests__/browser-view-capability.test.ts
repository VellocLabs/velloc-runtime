import { describe, expect, it, vi } from 'vitest'
import { normalizeSettings } from '../settings/settingsNormalize'
import type { RuntimeFs } from '../utils/fs/runtimeFs'
import { createMessagePortTransport } from '../browser/runtimeTransport'
import {
  CapabilityRegistry,
  ConnectionHub,
  TopicBroker,
  type ConnectionInfo,
  type HostBridge,
  type RuntimeContext,
} from '../browser/runtimeHub'
import { connectRuntime, type RuntimeConnection } from '../browser/runtimeClient'
import { registerBrowserViewCapability } from '../browser/runtimeHub/browserViewCapability'
import {
  BROWSER_VIEW_ACTION_SCOPES,
  BROWSER_VIEW_CONFIG_TOPIC,
  browserViewFramesTopic,
  browserViewTabsTopic,
  isBrowserViewSetEnabledPayload,
  isBrowserViewUnwatchPayload,
  isBrowserViewWatchPayload,
  sessionOfBrowserViewTabsTopic,
  toBrowserViewTabs,
  watchOfBrowserViewFramesTopic,
} from '../browserView/browserViewProtocol'

// Tab pictures for a paired device (F-24): the declared scopes, the switch that is off until the
// desktop turns it on, one host stream per tab however many watch it, frames readable by the watching
// connection only, and every way a watch ends.

type HostEvent = { route: { capability: string; action: string }; payload: unknown }

const TABS = [
  { id: 11, title: 'Docs', url: 'https://example.com/docs', active: true },
  { id: 12, title: 'Mail', url: 'https://example.com/mail', active: false },
]

function makeRig(options: {
  enabled?: boolean
  supported?: boolean
  readEnabled?: () => Promise<boolean>
  startGate?: Promise<void>
  listTabsGate?: Promise<void>
  startError?: string
  timers?: { setTimer(run: () => void, ms: number): unknown; now(): number }
} = {}) {
  const registry = new CapabilityRegistry()
  const broker = new TopicBroker()
  const calls: Array<{ action: string; payload: Record<string, unknown> }> = []
  let nextStreamId = 1
  const handlers = new Set<(event: HostEvent) => void>()
  const hosts: HostBridge[] = []
  const host: HostBridge = {
    request: async (route, payload) => {
      const action = (route as { action: string }).action
      calls.push({ action, payload: payload as Record<string, unknown> })
      switch (action) {
        case 'listTabs': {
          if (options.listTabsGate) await options.listTabsGate
          const { sessionId } = payload as { sessionId: string }
          return { ok: true, result: { tabs: sessionId === 's1' ? TABS : [] } }
        }
        case 'start': {
          if (options.startGate) await options.startGate
          if (options.startError) {
            return { ok: false, error: { code: options.startError, message: 'refused' } }
          }
          const { sessionId, tabId } = payload as { sessionId: string; tabId: number }
          if (sessionId !== 's1' || !TABS.some(tab => tab.id === tabId)) {
            return { ok: false, error: { code: 'target_not_found', message: 'no such tab' } }
          }
          return { ok: true, result: { streamId: nextStreamId++ } }
        }
        default:
          return { ok: true, result: { ok: true } }
      }
    },
  }
  hosts.push(host)
  const settings = { enabled: options.enabled ?? false }
  const controller = registerBrowserViewCapability(registry, broker, {
    host: () => hosts[hosts.length - 1] ?? null,
    subscribeEvents: handler => {
      handlers.add(handler)
      return () => handlers.delete(handler)
    },
    readEnabled: options.readEnabled ?? (async () => settings.enabled),
    writeEnabled: async enabled => {
      settings.enabled = enabled
    },
    ...(options.timers ?? {}),
  })
  if (options.supported ?? true) controller.setSupported(true)
  const context: RuntimeContext = {
    fs: {} as RuntimeFs,
    host,
    homeDir: '/h',
    publish: (id, payload, opts) => broker.publish(id, payload, opts),
    connections: () => hub.list(),
    webUiBridge: { homeDir: '/h', fs: {} as RuntimeFs, broadcastEvent: vi.fn(), directBridge: null },
  }
  const hub = new ConnectionHub({
    registry,
    broker,
    context,
    runtimeVersion: 'pp',
    bootstrap: () => undefined,
    onConnectionClosed: info => controller.connectionClosed(info.connectionId),
  })
  const emit = (event: HostEvent) => {
    for (const handler of Array.from(handlers)) handler(event)
  }
  const frame = (streamId: number, seq: number) =>
    emit({
      route: { capability: 'browserView', action: 'onFrame' },
      payload: { streamId, tabId: 11, seq, mime: 'image/jpeg', data: `QUJD${seq}`, width: 1280, height: 800 },
    })
  const replaceHost = (next: HostBridge) => {
    hosts.push(next)
  }
  return { registry, broker, controller, hub, calls, settings, emit, frame, handlers, replaceHost }
}

async function connect(
  rig: ReturnType<typeof makeRig>,
  scopeCeiling?: 'control' | 'observe' | 'manager',
): Promise<RuntimeConnection> {
  const channel = new MessageChannel()
  rig.hub.attach(createMessagePortTransport(channel.port1))
  return connectRuntime({
    transport: createMessagePortTransport(channel.port2),
    client: { clientId: `c${Math.random()}`, kind: 'desktop-shell' },
    ...(scopeCeiling ? { scopeCeiling } : {}),
  })
}

const narrow: ConnectionInfo = {
  connectionId: 'n',
  clientId: 'n',
  kind: 'mobile',
  scope: { mode: 'control', sessions: ['s1'] },
  transport: 'websocket',
  connectedAt: 0,
}

const actions = (rig: ReturnType<typeof makeRig>, action: string) => rig.calls.filter(call => call.action === action)

describe('the remoteBrowserView setting', () => {
  it('survives normalization as a boolean only', () => {
    expect(normalizeSettings({ remoteBrowserView: true } as never).remoteBrowserView).toBe(true)
    expect(normalizeSettings({ remoteBrowserView: false } as never).remoteBrowserView).toBe(false)
    expect(normalizeSettings({ remoteBrowserView: 'yes' } as never)).not.toHaveProperty('remoteBrowserView')
  })
})

describe('browserView protocol', () => {
  it('declares setEnabled full and the watch actions control, the watch bound to its session', () => {
    expect(BROWSER_VIEW_ACTION_SCOPES).toEqual({ setEnabled: 'full', watch: 'control', unwatch: 'control' })
    const { registry } = makeRig()
    expect(registry.resolve('browserView', 'watch')!.spec.sessionOf?.({ sessionId: 's2', tabId: 1 })).toBe('s2')
    expect(registry.advertise({ mode: 'observe', sessions: 'all' }).find(c => c.cap === 'browserView')).toBeUndefined()
    expect(registry.advertise({ mode: 'control', sessions: 'all' }).find(c => c.cap === 'browserView')?.acts).toEqual([
      'watch',
      'unwatch',
    ])
  })

  it('accepts only well-formed payloads', () => {
    expect(isBrowserViewSetEnabledPayload({ enabled: true })).toBe(true)
    expect(isBrowserViewSetEnabledPayload({ enabled: 'yes' })).toBe(false)
    expect(isBrowserViewWatchPayload({ sessionId: 's1', tabId: 11 })).toBe(true)
    expect(isBrowserViewWatchPayload({ sessionId: 's1', tabId: 11, maxWidth: 640, maxHeight: 480 })).toBe(true)
    expect(isBrowserViewWatchPayload({ sessionId: 's1', tabId: 11, maxWidth: 4000 })).toBe(false)
    expect(isBrowserViewWatchPayload({ sessionId: 's1', tabId: 0 })).toBe(false)
    expect(isBrowserViewWatchPayload({ sessionId: 's1/x', tabId: 11 })).toBe(false)
    expect(isBrowserViewWatchPayload({ sessionId: 's1', tabId: 11, url: 'https://x' })).toBe(false)
    expect(isBrowserViewUnwatchPayload({ watchId: 'wabc' })).toBe(true)
    expect(isBrowserViewUnwatchPayload({ watchId: '../x' })).toBe(false)
    expect(sessionOfBrowserViewTabsTopic(browserViewTabsTopic('s1'))).toBe('s1')
    expect(sessionOfBrowserViewTabsTopic('browserView/tabs/a/b')).toBeNull()
    expect(watchOfBrowserViewFramesTopic(browserViewFramesTopic('w1'))).toBe('w1')
    expect(watchOfBrowserViewFramesTopic('browserView/frames/')).toBeNull()
    expect(toBrowserViewTabs([{ id: 3, title: 'A', url: 'u', active: true }, { id: 'x' }, null])).toEqual([
      { id: 3, title: 'A', url: 'u', active: true },
    ])
  })

  it('reads a session tabs topic only for a session the connection may see, and control or more', () => {
    const rig = makeRig()
    expect(rig.broker.authorize(browserViewTabsTopic('s1'), narrow)).not.toBe('forbidden')
    expect(rig.broker.authorize(browserViewTabsTopic('s2'), narrow)).toBe('forbidden')
    expect(rig.broker.authorize(browserViewTabsTopic('s1'), { ...narrow, scope: { mode: 'observe', sessions: 'all' } })).toBe(
      'forbidden',
    )
    expect(rig.broker.authorize(BROWSER_VIEW_CONFIG_TOPIC, { ...narrow, scope: { mode: 'observe', sessions: 'all' } })).toBe(
      'forbidden',
    )
  })
})

describe('browserView capability', () => {
  it('is off until the desktop switches it on, and a watch is refused meanwhile', async () => {
    const rig = makeRig()
    const control = await connect(rig, 'control')
    const configs: unknown[] = []
    control.subscribe(BROWSER_VIEW_CONFIG_TOPIC, event => configs.push(event.payload))
    await vi.waitFor(() => expect(configs).toEqual([{ supported: true, enabled: false }]))
    await expect(control.request('browserView.watch', { sessionId: 's1', tabId: 11 })).rejects.toMatchObject({
      code: 'conflict',
    })
    expect(actions(rig, 'start')).toHaveLength(0)
    const tabs: unknown[] = []
    control.subscribe(browserViewTabsTopic('s1'), event => tabs.push(event.payload))
    await vi.waitFor(() => expect(tabs).toEqual([{ sessionId: 's1', tabs: [] }]))
    control.close()
  })

  it('only the desktop switches it, and the switch is the user setting', async () => {
    const rig = makeRig()
    const control = await connect(rig, 'control')
    await expect(control.request('browserView.setEnabled', { enabled: true })).rejects.toMatchObject({
      code: 'forbidden_scope',
    })
    const desktop = await connect(rig)
    const configs: unknown[] = []
    desktop.subscribe(BROWSER_VIEW_CONFIG_TOPIC, event => configs.push(event.payload))
    await expect(desktop.request('browserView.setEnabled', { enabled: true })).resolves.toEqual({
      supported: true,
      enabled: true,
    })
    expect(rig.settings.enabled).toBe(true)
    await vi.waitFor(() => expect(configs.at(-1)).toEqual({ supported: true, enabled: true }))
    control.close()
    desktop.close()
  })

  it('lists the session tabs once on, and follows the host tab list', async () => {
    const rig = makeRig({ enabled: true })
    const control = await connect(rig, 'control')
    const tabs: unknown[] = []
    control.subscribe(browserViewTabsTopic('s1'), event => tabs.push(event.payload))
    await vi.waitFor(() => expect(tabs).toEqual([{ sessionId: 's1', tabs: TABS }]))
    rig.emit({
      route: { capability: 'browser', action: 'sessionTabListChanged' },
      payload: { sessionId: 's1', tabs: [TABS[1]] },
    })
    await vi.waitFor(() => expect(tabs.at(-1)).toEqual({ sessionId: 's1', tabs: [TABS[1]] }))
    control.close()
  })

  it('watches a tab: one host stream, frames to the watcher only, each one acknowledged', async () => {
    const rig = makeRig({ enabled: true })
    const watcher = await connect(rig, 'control')
    const other = await connect(rig, 'control')
    const { watchId } = (await watcher.request('browserView.watch', { sessionId: 's1', tabId: 11 })) as {
      watchId: string
    }
    expect(actions(rig, 'start')).toEqual([{ action: 'start', payload: { sessionId: 's1', tabId: 11 } }])
    const frames: unknown[] = []
    watcher.subscribe(browserViewFramesTopic(watchId), event => {
      if (event.type === 'frame') frames.push(event.payload)
    })
    const refused: unknown[] = []
    other.subscribe(browserViewFramesTopic(watchId), event => {
      if (event.payload !== null) refused.push(event.payload)
    })
    await new Promise(resolve => setTimeout(resolve, 20))
    rig.frame(1, 1)
    await vi.waitFor(() =>
      expect(frames).toEqual([{ tabId: 11, seq: 1, mime: 'image/jpeg', data: 'QUJD1', width: 1280, height: 800 }]),
    )
    expect(actions(rig, 'ackFrame')).toEqual([{ action: 'ackFrame', payload: { streamId: 1, seq: 1 } }])
    expect(refused).toEqual([])

    // A second watcher of the same tab shares the stream and starts on its newest frame.
    const second = (await other.request('browserView.watch', { sessionId: 's1', tabId: 11 })) as { watchId: string }
    expect(actions(rig, 'start')).toHaveLength(1)
    const late: unknown[] = []
    other.subscribe(browserViewFramesTopic(second.watchId), event => {
      if (event.type === 'frame') late.push(event.payload)
    })
    await vi.waitFor(() => expect(late).toHaveLength(1))
    expect(late[0]).toMatchObject({ seq: 1 })

    // The stream stops on the host only when its last watcher lets go.
    await watcher.request('browserView.unwatch', { watchId })
    expect(actions(rig, 'stop')).toHaveLength(0)
    await expect(watcher.request('browserView.unwatch', { watchId: second.watchId })).rejects.toMatchObject({
      code: 'not_found',
    })
    await other.request('browserView.unwatch', { watchId: second.watchId })
    expect(actions(rig, 'stop')).toEqual([{ action: 'stop', payload: { streamId: 1 } }])
    watcher.close()
    other.close()
  })

  it('refuses a tab the session does not own, and a connection holds at most two watches', async () => {
    const rig = makeRig({ enabled: true })
    const control = await connect(rig, 'control')
    await expect(control.request('browserView.watch', { sessionId: 's1', tabId: 99 })).rejects.toMatchObject({
      code: 'not_found',
    })
    await control.request('browserView.watch', { sessionId: 's1', tabId: 11 })
    await control.request('browserView.watch', { sessionId: 's1', tabId: 12 })
    await expect(control.request('browserView.watch', { sessionId: 's1', tabId: 11 })).rejects.toMatchObject({
      code: 'conflict',
    })
    control.close()
  })

  it('switching the view off ends every watch and stops its stream', async () => {
    const rig = makeRig({ enabled: true })
    const control = await connect(rig, 'control')
    const desktop = await connect(rig)
    const { watchId } = (await control.request('browserView.watch', { sessionId: 's1', tabId: 11 })) as {
      watchId: string
    }
    const events: Array<{ type?: string; payload: unknown }> = []
    control.subscribe(browserViewFramesTopic(watchId), event => events.push({ type: event.type, payload: event.payload }))
    await new Promise(resolve => setTimeout(resolve, 20))
    await desktop.request('browserView.setEnabled', { enabled: false })
    await vi.waitFor(() => expect(events.at(-1)).toEqual({ type: 'ended', payload: { reason: 'disabled' } }))
    expect(actions(rig, 'stop')).toEqual([{ action: 'stop', payload: { streamId: 1 } }])
    rig.frame(1, 2)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(events.filter(event => event.type === 'frame')).toHaveLength(0)
    control.close()
    desktop.close()
  })

  it('a closed tab ends the watch without a stop, and a closed connection lets its watches go', async () => {
    const rig = makeRig({ enabled: true })
    const control = await connect(rig, 'control')
    const { watchId } = (await control.request('browserView.watch', { sessionId: 's1', tabId: 11 })) as {
      watchId: string
    }
    const events: Array<{ type?: string; payload: unknown }> = []
    control.subscribe(browserViewFramesTopic(watchId), event => events.push({ type: event.type, payload: event.payload }))
    await new Promise(resolve => setTimeout(resolve, 20))
    rig.emit({ route: { capability: 'browserView', action: 'onEnded' }, payload: { streamId: 1, reason: 'tab_closed' } })
    await vi.waitFor(() => expect(events.at(-1)).toEqual({ type: 'ended', payload: { reason: 'tab_closed' } }))
    expect(actions(rig, 'stop')).toHaveLength(0)

    await control.request('browserView.watch', { sessionId: 's1', tabId: 12 })
    control.close()
    await vi.waitFor(() => expect(actions(rig, 'stop')).toEqual([{ action: 'stop', payload: { streamId: 2 } }]))
  })

  it('makes no host call before the manifest lists it, and a lost host ends every watch', async () => {
    const rig = makeRig({ enabled: true, supported: false })
    expect(rig.handlers.size).toBe(0)
    const control = await connect(rig, 'control')
    await expect(control.request('browserView.watch', { sessionId: 's1', tabId: 11 })).rejects.toMatchObject({
      code: 'host_unavailable',
    })
    expect(rig.calls).toEqual([])

    rig.controller.setSupported(true)
    expect(rig.handlers.size).toBe(1)
    const { watchId } = (await control.request('browserView.watch', { sessionId: 's1', tabId: 11 })) as {
      watchId: string
    }
    const events: Array<{ type?: string; payload: unknown }> = []
    control.subscribe(browserViewFramesTopic(watchId), event => events.push({ type: event.type, payload: event.payload }))
    await new Promise(resolve => setTimeout(resolve, 20))
    rig.controller.bridgeChanged()
    await vi.waitFor(() => expect(events.at(-1)).toEqual({ type: 'ended', payload: { reason: 'host_gone' } }))
    expect(actions(rig, 'stop')).toHaveLength(0)
    control.close()
  })

  it('acknowledges at most one frame per interval, so a busy page is held back', async () => {
    const pending: Array<{ run: () => void; at: number }> = []
    let clock = 1000
    const rig = makeRig({
      enabled: true,
      timers: { setTimer: (run, ms) => pending.push({ run, at: clock + ms }), now: () => clock },
    })
    const control = await connect(rig, 'control')
    await control.request('browserView.watch', { sessionId: 's1', tabId: 11 })
    rig.frame(1, 1)
    rig.frame(1, 2)
    await vi.waitFor(() => expect(actions(rig, 'ackFrame')).toHaveLength(1))
    expect(actions(rig, 'ackFrame')[0]!.payload).toEqual({ streamId: 1, seq: 1 })
    const due = pending.filter(timer => timer.at - clock === 100)
    expect(due).toHaveLength(1)
    clock += 100
    due[0]!.run()
    await vi.waitFor(() => expect(actions(rig, 'ackFrame')).toHaveLength(2))
    expect(actions(rig, 'ackFrame')[1]!.payload).toEqual({ streamId: 1, seq: 2 })
    control.close()
  })

  it('a watcher that fell behind gets the newest frame although the page paints no more', async () => {
    const pending: Array<{ run: () => void; ms: number }> = []
    const rig = makeRig({ enabled: true, timers: { setTimer: (run, ms) => pending.push({ run, ms }), now: () => 0 } })
    const control = await connect(rig, 'control')
    const { watchId } = await control.request<{ watchId: string }>('browserView.watch', { sessionId: 's1', tabId: 11 })
    const topic = browserViewFramesTopic(watchId)
    const sent: Array<{ form: string; payload: unknown }> = []
    let buffered = 0
    await rig.broker.subscribe(
      {
        conn: { ...narrow, connectionId: 'slow' },
        send: evt => sent.push({ form: evt.form, payload: evt.payload }),
        bufferedBytes: () => buffered,
      },
      topic,
    )
    buffered = 8 * 1024 * 1024
    rig.frame(1, 1)
    expect(sent.some(evt => (evt.payload as { seq?: number } | null)?.seq === 1)).toBe(false)
    // Still behind at the first check: it is checked again.
    const checks = () => pending.filter(timer => timer.ms === 250)
    expect(checks()).toHaveLength(1)
    checks()[0]!.run()
    expect(checks()).toHaveLength(2)
    buffered = 0
    checks()[1]!.run()
    await vi.waitFor(() => expect(sent.at(-1)).toMatchObject({ form: 'snapshot', payload: { seq: 1 } }))
    expect(checks()).toHaveLength(2)
    control.close()
  })

  it('an ended watch leaves no frames topic behind', async () => {
    const pending: Array<{ run: () => void; ms: number }> = []
    const rig = makeRig({ enabled: true, timers: { setTimer: (run, ms) => pending.push({ run, ms }), now: () => 0 } })
    const control = await connect(rig, 'control')
    const { watchId } = await control.request<{ watchId: string }>('browserView.watch', { sessionId: 's1', tabId: 11 })
    const topic = browserViewFramesTopic(watchId)
    control.subscribe(topic, () => undefined)
    await vi.waitFor(() => expect(rig.broker.subscribersOf(topic)).toHaveLength(1))
    rig.frame(1, 1)
    expect(rig.broker.seqOf(topic)).toBe(1)
    await control.request('browserView.unwatch', { watchId })
    for (const timer of pending.filter(t => t.ms === 60_000)) timer.run()
    expect(rig.broker.seqOf(topic)).toBe(0)
    control.close()
  })

  it('a switch read that lands after the desktop wrote it does not turn the view back on', async () => {
    let finishRead!: (value: boolean) => void
    const rig = makeRig({ readEnabled: () => new Promise(resolve => (finishRead = resolve)) })
    const desktop = await connect(rig)
    await desktop.request('browserView.setEnabled', { enabled: false })
    finishRead(true)
    const configs: unknown[] = []
    desktop.subscribe(BROWSER_VIEW_CONFIG_TOPIC, event => configs.push(event.payload))
    await vi.waitFor(() => expect(configs.length).toBeGreaterThan(0))
    expect(configs.at(-1)).toEqual({ supported: true, enabled: false })
    desktop.close()
  })

  it('a host full of streams is asked again, not reported as this device\'s limit', async () => {
    const rig = makeRig({ enabled: true, startError: 'too_many_streams' })
    const control = await connect(rig, 'control')
    await expect(control.request('browserView.watch', { sessionId: 's1', tabId: 11 })).rejects.toMatchObject({
      code: 'host_unavailable',
    })
    control.close()
  })

  it('refuses a third watch on one connection while two are still starting', async () => {
    let releaseStart!: () => void
    const gate = new Promise<void>(resolve => (releaseStart = resolve))
    const rig = makeRig({ enabled: true, startGate: gate })
    const control = await connect(rig, 'control')
    const one = control.request('browserView.watch', { sessionId: 's1', tabId: 11 })
    const two = control.request('browserView.watch', { sessionId: 's1', tabId: 12 })
    await vi.waitFor(() => expect(actions(rig, 'start')).toHaveLength(2))
    await expect(control.request('browserView.watch', { sessionId: 's1', tabId: 11 })).rejects.toMatchObject({
      code: 'conflict',
    })
    releaseStart()
    await expect(one).resolves.toMatchObject({ watchId: expect.any(String) })
    await expect(two).resolves.toMatchObject({ watchId: expect.any(String) })
    control.close()
  })

  it('a watch that ended before its watcher subscribed still says why', async () => {
    const rig = makeRig({ enabled: true })
    const control = await connect(rig, 'control')
    const { watchId } = (await control.request('browserView.watch', { sessionId: 's1', tabId: 11 })) as {
      watchId: string
    }
    rig.emit({ route: { capability: 'browserView', action: 'onEnded' }, payload: { streamId: 1, reason: 'tab_closed' } })
    const events: Array<{ type?: string; payload: unknown }> = []
    control.subscribe(browserViewFramesTopic(watchId), event => events.push({ type: event.type, payload: event.payload }))
    await vi.waitFor(() => expect(events).toEqual([{ type: 'ended', payload: { reason: 'tab_closed' } }]))
    control.close()
  })

  it('an older tab list does not overwrite a newer host event', async () => {
    let releaseList!: () => void
    const gate = new Promise<void>(resolve => (releaseList = resolve))
    const rig = makeRig({ enabled: true, listTabsGate: gate })
    const control = await connect(rig, 'control')
    const tabs: unknown[] = []
    control.subscribe(browserViewTabsTopic('s1'), event => tabs.push(event.payload))
    await vi.waitFor(() => expect(actions(rig, 'listTabs')).toHaveLength(1))
    rig.emit({
      route: { capability: 'browser', action: 'sessionTabListChanged' },
      payload: { sessionId: 's1', tabs: [TABS[1]] },
    })
    releaseList()
    await vi.waitFor(() => expect(tabs.at(-1)).toEqual({ sessionId: 's1', tabs: [TABS[1]] }))
    expect(tabs).not.toContainEqual({ sessionId: 's1', tabs: TABS })
    control.close()
  })

  it('a start that finishes after the bridge changed stops on the bridge that started it', async () => {
    let releaseStart!: () => void
    const gate = new Promise<void>(resolve => (releaseStart = resolve))
    const rig = makeRig({ enabled: true, startGate: gate })
    const control = await connect(rig, 'control')
    const pending = control.request('browserView.watch', { sessionId: 's1', tabId: 11 }).catch(error => error)
    await vi.waitFor(() => expect(actions(rig, 'start')).toHaveLength(1))
    const replacementCalls: Array<{ action: string; payload: unknown }> = []
    rig.replaceHost({
      request: async (route, payload) => {
        replacementCalls.push({ action: (route as { action: string }).action, payload })
        return { ok: true, result: { ok: true } }
      },
    })
    rig.controller.bridgeChanged()
    releaseStart()
    await vi.waitFor(() => expect(actions(rig, 'stop')).toEqual([{ action: 'stop', payload: { streamId: 1 } }]))
    expect(replacementCalls.filter(call => call.action === 'stop')).toHaveLength(0)
    await expect(pending).resolves.toMatchObject({ code: 'host_unavailable' })
    control.close()
  })

  it('a second device joining a stream that is still starting is not refused when the first leaves', async () => {
    const rig = makeRig({ enabled: true })
    const first = await connect(rig, 'control')
    const second = await connect(rig, 'control')
    const one = first.request('browserView.watch', { sessionId: 's1', tabId: 11 }).catch(error => error)
    const two = second.request('browserView.watch', { sessionId: 's1', tabId: 11 })
    first.close()
    await one
    await expect(two).resolves.toMatchObject({ watchId: expect.any(String) })
    // Exactly one stream is left running on the host, the second device's.
    await vi.waitFor(() => expect(actions(rig, 'start').length - actions(rig, 'stop').length).toBe(1))
    second.close()
  })
})
