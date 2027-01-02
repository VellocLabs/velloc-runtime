/**
 * A page is gone, the host stops serving its port, and the port says nothing (P-3): the
 * runtime notices by asking, goes on over the window's port, and runs no change twice.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isRepeatableRead } from '../browser/bridge/movableCalls'
import { BridgeRequestRouter } from '../browser/worker/BridgeRequestRouter'
import { PortMessageRouter } from '../browser/worker/PortMessageRouter'
import { watchPage } from '../browser/worker/pageGoneWatch'

type Sent = { id: string; route: { capability: string; action: string }; payload: Record<string, unknown> }

/** A port whose host answers what `answers` accepts, until it is silent. */
class FakePort extends EventTarget {
  readonly sent: Sent[] = []
  silent = false
  closed = false
  constructor(private readonly answers: (request: Sent) => boolean = () => true) {
    super()
  }
  start(): void {}
  close(): void {
    this.closed = true
  }
  postMessage(text: string): void {
    const request = JSON.parse(text) as Sent
    this.sent.push(request)
    if (!this.silent && (isQuestion(request) || this.answers(request))) queueMicrotask(() => this.answer(request))
  }
  answer({ id, route }: Sent): void {
    const data = JSON.stringify({ hostBridge: true, direction: 'response', id, route, ok: true, result: {} })
    this.dispatchEvent(new MessageEvent('message', { data }))
  }
  get calls(): string[] {
    return this.sent.filter(request => !isQuestion(request)).map(request => request.id)
  }
}

const isQuestion = (request: Sent) => request.id.startsWith('host-port-')
const asPort = (port: FakePort) => port as unknown as MessagePort

function call(id: string, capability: string, action: string, payload: Record<string, unknown> = {}) {
  return { id, route: { namespace: 'nexus', capability, action }, payload } as never
}

const read = (id: string) => call(id, 'fs', 'stat', { path: 'C:/a.txt' })
const write = (id: string) => call(id, 'fs', 'writeFile', { path: 'C:/a.txt', content: 'x' })
const query = (id: string) => call(id, 'sqlite', 'query', { path: 'C:/a.db', sql: 'SELECT 1' })
const insert = (id: string) => call(id, 'sqlite', 'execute', { path: 'C:/a.db', sql: 'INSERT INTO t VALUES (1)' })

function setup(hostAnswers?: (request: Sent) => boolean) {
  const changed = vi.fn()
  const portDead = vi.fn()
  const router = new BridgeRequestRouter({
    getSessionWorker: () => undefined,
    listSessionIds: () => [].values(),
    onDirectTransportChanged: changed,
    onHostPortDead: portDead,
  })
  const host = new FakePort(hostAnswers)
  router.setHostPort(asPort(host), { fromRuntimeHost: true })
  const ask = (request: never) => router.getDirectTransport()!.request(request) as Promise<{ ok: boolean; error?: { code: string } }>
  return { router, host, ask, changed, portDead }
}

const failed = { ok: false, error: { code: 'transport_disposed' } }

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe("a gone runtime host page's port", () => {
  it('is used on while the host answers on it', async () => {
    const { router, host, ask } = setup()
    const spare = new FakePort()
    router.setHostPort(asPort(spare))
    router.pagePortGone(asPort(host))
    await vi.advanceTimersByTimeAsync(60_000)

    await expect(ask(write('w'))).resolves.toMatchObject({ ok: true })
    expect(host.calls).toEqual(['w'])
    expect(spare.calls).toEqual([])
  })

  it('gives way to the spare port of the window: reads run again there, changes fail and do not', async () => {
    const { router, host, ask, portDead } = setup()
    const spare = new FakePort()
    router.setHostPort(asPort(spare))
    host.silent = true
    const sent = [read('r'), query('q'), write('w'), insert('i')].map(ask)
    router.pagePortGone(asPort(host))
    await vi.advanceTimersByTimeAsync(10_000)

    const [readFile, rows, wrote, inserted] = await Promise.all(sent)
    expect([readFile, rows]).toMatchObject([{ ok: true }, { ok: true }])
    expect([wrote, inserted]).toMatchObject([failed, failed])
    expect(spare.calls).toEqual(['r', 'q'])
    expect(host.closed).toBe(true)
    expect(portDead).toHaveBeenCalledTimes(1)
  })

  it('runs an older read before a change asked for during the silence', async () => {
    const { router, host, ask } = setup()
    const spare = new FakePort()
    router.setHostPort(asPort(spare))
    host.silent = true
    void ask(read('r'))
    router.pagePortGone(asPort(host))
    void ask(insert('i'))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(spare.calls).toEqual(['r', 'i'])
  })

  it.each([
    ['a stream', 'shell', 'spawn', { command: 'x' }],
    ['a read of an open stream', 'model', 'rawStreamRead', { streamId: 's' }],
    ['a statement on an open database', 'sqlite', 'execute', { handle: 'h', sql: 'x' }],
  ])('%s belongs to its port: it is not held, and the next port never gets it', async (_name, capability, action, payload) => {
    const { router, host, ask } = setup()
    host.silent = true
    router.pagePortGone(asPort(host))
    const asked = ask(call('s', capability, action, payload))
    expect(host.calls).toEqual(['s'])
    const next = new FakePort()
    router.setHostPort(asPort(next), { fromRuntimeHost: true })
    await vi.advanceTimersByTimeAsync(10_000)

    await expect(asked).resolves.toMatchObject(failed)
    expect(next.calls).toEqual([])
  })

  it('runs a change asked for during the silence once, on the next port', async () => {
    const { router, host, ask } = setup()
    const spare = new FakePort()
    router.setHostPort(asPort(spare))
    host.silent = true
    router.pagePortGone(asPort(host))
    const asked = ask(insert('i'))
    await vi.advanceTimersByTimeAsync(10_000)

    await expect(asked).resolves.toMatchObject({ ok: true })
    expect(host.calls).toEqual([])
    expect(spare.calls).toEqual(['i'])
  })

  it('sends a call held for a slow answer once, where it was asked', async () => {
    const { router, host, ask } = setup()
    host.silent = true
    router.pagePortGone(asPort(host))
    const asked = ask(insert('i'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(host.calls).toEqual([])
    host.silent = false
    host.answer(host.sent[0])

    await expect(asked).resolves.toMatchObject({ ok: true })
    expect(host.calls).toEqual(['i'])
  })

  it('without a spare port its calls fail, and the next page is taken', async () => {
    const { router, host, ask, changed } = setup()
    host.silent = true
    const sent = [ask(read('r')), ask(write('w'))]
    router.pagePortGone(asPort(host))
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(Promise.all(sent)).resolves.toMatchObject([failed, failed])
    expect(changed).toHaveBeenLastCalledWith(null)
    expect(router.getDirectTransport()).toBeNull()

    const next = new FakePort()
    router.setHostPort(asPort(next), { fromRuntimeHost: true })
    await expect(ask(write('w2'))).resolves.toMatchObject({ ok: true })
    expect(next.calls).toEqual(['w2'])
  })

  it('ends what still waits on it after the next page took over', async () => {
    const { router, host, ask } = setup()
    host.silent = true
    const sent = [ask(read('r')), ask(write('w'))]
    router.pagePortGone(asPort(host))
    const held = ask(insert('i'))
    const next = new FakePort()
    router.setHostPort(asPort(next), { fromRuntimeHost: true })
    await expect(held).resolves.toMatchObject({ ok: true })
    expect(next.calls).toEqual(['i'])
    await vi.advanceTimersByTimeAsync(10_000)

    await expect(Promise.all(sent)).resolves.toMatchObject([{ ok: true }, failed])
    expect(next.calls).toEqual(['i', 'r'])
  })

  it('a long call goes on over a replaced port while the host answers on it', async () => {
    const { router, host, ask } = setup(() => false)
    const running = ask(write('long'))
    router.pagePortGone(asPort(host))
    router.setHostPort(asPort(new FakePort()), { fromRuntimeHost: true })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(host.closed).toBe(false)
    host.answer(host.sent[0])

    await expect(running).resolves.toMatchObject({ ok: true })
    expect(host.closed).toBe(true)
  })

  it('held back for a running turn, it is dropped', () => {
    const router = new BridgeRequestRouter({
      getSessionWorker: () => undefined,
      listSessionIds: () => [].values(),
      onDirectTransportChanged: () => {},
      hasLiveTurn: () => true,
    })
    router.setHostPort(asPort(new FakePort()))
    const waiting = new FakePort()
    router.setHostPort(asPort(waiting), { fromRuntimeHost: true })
    router.pagePortGone(asPort(waiting))
    expect(waiting.closed).toBe(true)
  })
})

describe('the page that sent a host port', () => {
  it.each([{ owner: 'runtime-host' }, {}])('is watched, so its end reaches the port (%o)', owner => {
    const page = { postMessage: vi.fn() } as unknown as MessagePort
    let die = () => {}
    const locks = { request: async (_name: string, granted: () => void) => void (die = granted) }
    watchPage(page, 'velloc-page-alive:11111111-2222-3333-4444-555555555555', () => {}, locks as never)
    const hostBridgePortGone = vi.fn()
    const router = new PortMessageRouter({ setHostBridgePort: vi.fn(), runtimeHostSaid: vi.fn(), hostBridgePortGone } as never)
    const port = asPort(new FakePort())
    router.handle(page, { data: { type: 'bridge.setPort', ...owner }, ports: [port] } as unknown as MessageEvent)
    expect(hostBridgePortGone).not.toHaveBeenCalled()
    die()
    expect(hostBridgePortGone).toHaveBeenCalledWith(port)
  })
})

describe('which calls may run twice', () => {
  it.each([
    ['a file read', read('a'), true],
    ['a file write', write('a'), false],
    ['a file watch', call('a', 'fs', 'watch', { path: 'C:/a' }), false],
    ['a query of a file', query('a'), true],
    ['a query that may write', call('a', 'sqlite', 'query', { path: 'C:/a.db', mode: 'rw', sql: 'x' }), false],
    ['a query of an open handle', call('a', 'sqlite', 'query', { handle: 'h', sql: 'x' }), false],
    ['a database change', insert('a'), false],
    ['the list of kept shells', call('a', 'shell', 'persistentList'), true],
    ['a command', call('a', 'shell', 'spawnBackground', { command: 'x' }), false],
  ])('%s', (_name, request, twice) => {
    expect(isRepeatableRead(request as never)).toBe(twice)
  })
})
