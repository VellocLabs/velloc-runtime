import { describe, expect, it, vi } from 'vitest'
import type { RuntimeFs } from '../utils/fs/runtimeFs'
import { createMessagePortTransport } from '../browser/runtimeTransport'
import {
  CapabilityRegistry,
  ConnectionHub,
  TopicBroker,
  type ConnectionInfo,
  type RuntimeContext,
} from '../browser/runtimeHub'
import { connectRuntime, type RuntimeConnection } from '../browser/runtimeClient'
import { registerComposerHintTopic } from '../browser/runtimeHub/composerHintCapability'
import { holdComposerHintView } from '../browser/webview/composerHintView'
import { ComposerHintBoard } from '../composerHint/hintBoard'
import { hintStateOfPayload, hintTopic, sessionOfHintTopic } from '../composerHint/hintProtocol'

// The hint topic (F-46): readable only for a session the connection may see,
// a snapshot of the shown hint on subscribe, the state on every change, and
// the page's shared store.

function makeRig() {
  const registry = new CapabilityRegistry()
  const broker = new TopicBroker()
  const board = new ComposerHintBoard()
  const topic = registerComposerHintTopic(broker, board)
  const context: RuntimeContext = {
    fs: {} as RuntimeFs,
    host: null,
    homeDir: '/h',
    publish: (id, payload, opts) => broker.publish(id, payload, opts),
    connections: () => hub.list(),
    webUiBridge: { homeDir: '/h', fs: {} as RuntimeFs, broadcastEvent: vi.fn(), directBridge: null },
  }
  const hub = new ConnectionHub({ registry, broker, context, runtimeVersion: 'ht', bootstrap: () => undefined })
  return { broker, board, topic, hub }
}

async function connect(rig: ReturnType<typeof makeRig>, scopeCeiling?: 'control' | 'observe'): Promise<RuntimeConnection> {
  const channel = new MessageChannel()
  rig.hub.attach(createMessagePortTransport(channel.port1))
  return connectRuntime({
    transport: createMessagePortTransport(channel.port2),
    client: { clientId: 'c', kind: 'desktop-shell' },
    ...(scopeCeiling ? { scopeCeiling } : {}),
  })
}

const narrow: ConnectionInfo = {
  connectionId: 'n',
  clientId: 'n',
  kind: 'mobile',
  scope: { mode: 'observe', sessions: ['s1'] },
  transport: 'websocket',
  connectedAt: 0,
}

describe('hint topic', () => {
  it('names one session and refuses an id with a slash', () => {
    expect(sessionOfHintTopic(hintTopic('s1'))).toBe('s1')
    expect(sessionOfHintTopic('hint/a/b')).toBeNull()
    expect(sessionOfHintTopic('hint/')).toBeNull()
    expect(sessionOfHintTopic('turn/s1')).toBeNull()
    expect(() => hintTopic('a/b')).toThrow(RangeError)
    expect(() => hintTopic('')).toThrow(RangeError)
  })

  it('is readable only for a session the connection may see, and never on a capped port', () => {
    const rig = makeRig()
    expect(rig.broker.authorize(hintTopic('s1'), narrow)).not.toBe('forbidden')
    expect(rig.broker.authorize(hintTopic('s2'), narrow)).toBe('forbidden')
    expect(rig.broker.authorize(hintTopic('s1'), { ...narrow, delegated: true })).toBe('forbidden')
  })

  it('an observe connection gets the shown hint as its snapshot and each change after it', async () => {
    const rig = makeRig()
    rig.board.show('s1', 'run the tests')
    const observer = await connect(rig, 'observe')
    const seen: unknown[] = []
    observer.subscribe(hintTopic('s1'), event => {
      seen.push(event.payload)
    })
    await vi.waitFor(() => expect(seen).toHaveLength(1))
    expect(seen[0]).toEqual({ sessionId: 's1', text: 'run the tests' })
    rig.board.show('s2', 'for another session')
    rig.board.personWrote('s1', 'something else')
    await vi.waitFor(() => expect(seen).toHaveLength(2))
    expect(seen[1]).toEqual({ sessionId: 's1', text: null })
    rig.board.show('s1', 'commit it')
    await vi.waitFor(() => expect(seen).toHaveLength(3))
    expect(seen[2]).toEqual({ sessionId: 's1', text: 'commit it' })
    observer.close()
  })

  it('after dispose a change is no longer published', async () => {
    const rig = makeRig()
    const observer = await connect(rig)
    const seen: unknown[] = []
    observer.subscribe(hintTopic('s1'), event => {
      seen.push(event.payload)
    })
    await vi.waitFor(() => expect(seen).toHaveLength(1))
    expect(seen[0]).toEqual({ sessionId: 's1', text: null })
    rig.topic.dispose()
    rig.board.show('s1', 'run the tests')
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(seen).toHaveLength(1)
    observer.close()
  })
})

describe('hint state payload', () => {
  it('reads a published state and treats an empty or missing line as none', () => {
    expect(hintStateOfPayload({ sessionId: 's1', text: 'run the tests' }, 's1')).toEqual({
      sessionId: 's1',
      text: 'run the tests',
    })
    expect(hintStateOfPayload({ sessionId: 's1', text: '' }, 's1')).toEqual({ sessionId: 's1', text: null })
    expect(hintStateOfPayload({ sessionId: 's1', text: 7 }, 's1')).toEqual({ sessionId: 's1', text: null })
    expect(hintStateOfPayload({ sessionId: 's1' }, 's1')).toEqual({ sessionId: 's1', text: null })
  })

  it('answers null for another session or a payload that is not a state', () => {
    expect(hintStateOfPayload({ sessionId: 's2', text: 'x y' }, 's1')).toBeNull()
    expect(hintStateOfPayload('state', 's1')).toBeNull()
    expect(hintStateOfPayload(['s1'], 's1')).toBeNull()
    expect(hintStateOfPayload(null, 's1')).toBeNull()
  })
})

describe('the page store', () => {
  function fakeConnection() {
    const handlers = new Map<string, (event: { payload: unknown }) => void>()
    const subscribe = vi.fn((topic: string, handler: (event: { payload: unknown }) => void) => {
      handlers.set(topic, handler)
      return () => {
        handlers.delete(topic)
      }
    })
    return { connection: { subscribe } as never, handlers, subscribe }
  }
  const state = (text: string | null) => ({ sessionId: 's1', text })

  it('readers of one session share one subscription; a late reader gets the latest state', () => {
    const { connection, handlers, subscribe } = fakeConnection()
    const first: unknown[] = []
    const late: unknown[] = []
    const releaseFirst = holdComposerHintView(connection, 's1', value => first.push(value))
    handlers.get(hintTopic('s1'))!({ payload: state('run the tests') })
    const releaseLate = holdComposerHintView(connection, 's1', value => late.push(value))
    expect(subscribe).toHaveBeenCalledTimes(1)
    expect(late).toEqual([state('run the tests')])
    handlers.get(hintTopic('s1'))!({ payload: { sessionId: 'other', text: 'not ours' } })
    handlers.get(hintTopic('s1'))!({ payload: state(null) })
    expect(first).toEqual([state('run the tests'), state(null)])
    expect(late).toEqual([state('run the tests'), state(null)])
    releaseFirst()
    expect(handlers.has(hintTopic('s1'))).toBe(true)
    releaseLate()
    expect(handlers.has(hintTopic('s1'))).toBe(false)
  })
})
