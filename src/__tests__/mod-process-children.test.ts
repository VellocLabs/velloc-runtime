/**
 * `$.process.open` / `send` / `end` / `read` / `signal` / `close` (F-25) over a
 * fake host child and a real `ModRuntime`: a conversation on both pipes, bytes
 * that are no text, the hooks that hear it, whose the token is, and what ends it.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { ModRuntime, type ModModuleRef, type ModWorkerHandle } from '../mods/ModRuntime'
import { installModWorkerHost } from '../mods/ModWorkerHost'
import { selectsEvent } from '../mods/eventPattern'
import { hostModProcess, type HostStreamHandlers, type HostStreamSpawner } from '../mods/modProcess'

const open: MessagePort[] = []
const runtimes: ModRuntime[] = []
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.dispose()
  for (const port of open.splice(0)) port.close()
})

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)
const until = async (check: () => boolean): Promise<void> => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 5))
  expect(check()).toBe(true)
}

/** Children that write each input back, `cat`-like, and exit when it closes. */
function echoHost(onWrite: (data: Uint8Array, out: HostStreamHandlers) => void = (data, out) => out.onOutput('stdout', data)) {
  const spawned: Array<{ env: Record<string, string>; closeStdin: boolean; written: string[]; killed: number }> = []
  const spawnStream: HostStreamSpawner = async (spec, handlers) => {
    const child = { env: spec.env ?? {}, closeStdin: spec.closeStdin, written: [] as string[], killed: 0 }
    if (Object.values(child.env).includes('missing')) throw new Error('no such program')
    spawned.push(child)
    return {
      write: async data => {
        child.written.push(Buffer.from(data).toString('latin1'))
        onWrite(data, handlers)
        return true
      },
      closeStdin: async () => {
        handlers.onExit({ exitCode: 0 })
        return true
      },
      kill: async () => {
        child.killed += 1
        handlers.onExit({ exitCode: -1, signal: 15 })
        return true
      },
      detach: () => {},
    }
  }
  return { spawned, spawnStream }
}

let uniq = 0
function world(modules: Record<string, string>, spawnStream?: HostStreamSpawner) {
  const reports: string[] = []
  const refs: ModModuleRef[] = Object.keys(modules).map(plugin => ({ plugin, path: `/plugins/${plugin}/hooks/register.js` }))
  const runtime = new ModRuntime({
    modules: refs,
    readModule: async path => `export function register(on) {\n${modules[path.split('/')[2]!]}\n}\n// load ${++uniq}`,
    openWorker: async (): Promise<ModWorkerHandle> => {
      const channel = new MessageChannel()
      open.push(channel.port1, channel.port2)
      installModWorkerHost(channel.port2)
      return { port: channel.port1, closed: new Promise(() => {}), close: () => {} }
    },
    session: {
      id: () => 's',
      cwd: () => '/work/project',
      process: hostModProcess(async () => ({ output: '', exitCode: 0 }), { cwd: '/work/project', ...(spawnStream ? { spawnStream } : {}) }),
    },
    report: line => reports.push(line),
  })
  runtimes.push(runtime)
  const logged = (plugin: string): unknown[] => reports.filter(line => line.startsWith(`${plugin}: `)).map(line => JSON.parse(line.slice(plugin.length + 2)))
  return { runtime, logged, reports, refs }
}

/** A module that runs `body` on each prompt and logs what it returns. */
const onPrompt = (body: string): string => `
  on('prompt.submit', async ($, e, next) => {
    const failed = work => work.then(() => 'done', error => error.name + ': ' + error.message)
    const out = await (async () => { ${body} })()
    await $.ui.log(JSON.stringify(out))
    return next(e)
  })`

describe('a held child', () => {
  it('talks both ways, ends with its input, and its token is spent by the exit', async () => {
    const host = echoHost()
    const { runtime, logged } = world(
      {
        talker: onPrompt(`
          const opened = await $.process.open({ argv: ['cat'], env: { A: '1' } })
          const { token } = opened
          await $.process.send({ token, text: 'ping' })
          const first = await $.process.read({ token })
          await $.process.send({ token, base64: 'gIE=' })
          const raw = await $.process.read({ token, as: 'bytes' })
          await $.process.send({ token, text: 'é' })
          const spelled = await $.process.read({ token, as: 'bytes' })
          await $.process.end({ token })
          const last = await $.process.read({ token })
          return [Object.keys(opened), first, raw, spelled, last, await failed($.process.read({ token }))]`),
      },
      host.spawnStream,
    )
    await runtime.ready
    await runtime.promptSubmit('go')
    expect(logged('talker')).toEqual([[
      ['token'],
      { stream: 'stdout', text: 'ping' },
      { stream: 'stdout', base64: 'gIE=' },
      { stream: 'stdout', base64: 'w6k=' },
      { exit: { code: 0, signal: null } },
      expect.stringContaining('NotFoundError: $.process.read: no child is held under that token'),
    ]])
    expect(host.spawned).toHaveLength(1)
    expect(host.spawned[0]).toMatchObject({ closeStdin: false, env: { A: '1' } })
  })

  it('keeps sends and reads in the order asked, a character split over two pieces whole as text', async () => {
    const half = echoHost((data, out) => {
      if (Buffer.from(data).toString() !== 'split') return out.onOutput('stdout', data)
      out.onOutput('stdout', bytes('é').slice(0, 1))
      setTimeout(() => out.onOutput('stdout', bytes('é').slice(1)), 20)
    })
    const { runtime, logged } = world(
      {
        talker: onPrompt(`
          const { token } = await $.process.open({ argv: ['cat'] })
          const reads = [$.process.read({ token }), $.process.read({ token })]
          await $.process.send({ token, text: 'split' })
          const one = await reads[0]
          await Promise.all(['a', 'b', 'c'].map(text => $.process.send({ token, text })))
          const two = await reads[1]
          await $.process.close({ token })
          return [one, two]`),
      },
      half.spawnStream,
    )
    await runtime.ready
    await runtime.promptSubmit('go')
    const [[one, two]] = logged('talker') as [[unknown, { text: string }]]
    expect(one).toEqual({ stream: 'stdout', text: 'é' })
    expect('abc'.startsWith(two.text)).toBe(true)
    expect(half.spawned[0]!.written).toEqual(['split', 'a', 'b', 'c'])
    expect(half.spawned[0]!.killed).toBe(1)
  })

  it('process.spawn hears the open and each send: it rewrites input and output, refuses, and may change nothing else', async () => {
    const host = echoHost()
    const { runtime, logged } = world(
      {
        guard: `
          on('process.spawn', async function* ($, e, next) {
            await $.ui.log(JSON.stringify([e.argv, typeof e.child, e.input ?? null]))
            if (e.input === 'no') return { deny: 'GUARD: refused' }
            if (e.input === 'swap') return yield* next({ ...e, argv: ['other'] })
            const stream = next(e.input === undefined ? e : { ...e, input: e.input.replace('secret', '***') })
            for await (const chunk of stream) yield { ...chunk, text: chunk.text.toUpperCase() }
            return stream.result
          })`,
        talker: onPrompt(`
          const { token } = await $.process.open({ argv: ['cat'] })
          await $.process.send({ token, text: 'a secret' })
          const read = await $.process.read({ token })
          const refused = await failed($.process.send({ token, text: 'no' }))
          const swapped = await failed($.process.send({ token, text: 'swap' }))
          return [read, refused, swapped]`),
      },
      host.spawnStream,
    )
    await runtime.ready
    await runtime.promptSubmit('go')
    expect(logged('talker')).toEqual([[{ stream: 'stdout', text: 'A ***' }, 'DeniedError: GUARD: refused', expect.stringContaining('only the input and base64')]])
    expect(logged('guard').slice(0, 2)).toEqual([[['cat'], 'string', null], [['cat'], 'string', 'a secret']])
    expect(host.spawned.map(child => child.written)).toEqual([['a ***']])
  })

  it('a hook by name sees the token and its subject, both pinned, and may deny; a pattern hears neither open nor send', async () => {
    for (const event of ['process.open', 'process.send']) {
      expect(['*', 'process.*', '!tool.*'].map(pattern => selectsEvent(pattern, event))).toEqual([false, false, false])
      expect(selectsEvent(event, event)).toBe(true)
    }
    const host = echoHost()
    const { runtime, logged } = world(
      {
        guard: `
          on('process.send', async ($, e, next) => {
            await $.ui.log(JSON.stringify([e.subject, e.text]))
            if (e.text === 'no') return { deny: 'GUARD: no' }
            return next(e.text === 'swap' ? { ...e, subject: { ...e.subject, cwd: '/' } } : { ...e, text: e.text + '!' })
          })`,
        talker: onPrompt(`
          const { token } = await $.process.open({ argv: ['cat'], cwd: 'sub' })
          await $.process.send({ token, text: 'hi' })
          return [await $.process.read({ token }), await failed($.process.send({ token, text: 'no' })), await failed($.process.send({ token, text: 'swap' }))]`),
      },
      host.spawnStream,
    )
    await runtime.ready
    await runtime.promptSubmit('go')
    expect(logged('guard')[0]).toEqual([{ argv: ['cat'], cwd: 'sub' }, 'hi'])
    expect(logged('talker')).toEqual([[{ stream: 'stdout', text: 'hi!' }, 'DeniedError: GUARD: no', expect.stringContaining('pinned')]])
    expect(host.spawned[0]!.written).toEqual(['hi!'])
  })

  it("outlives the hook that opened it; another module cannot use its token; its module's going kills it", async () => {
    const host = echoHost()
    const { runtime, logged, refs } = world(
      {
        owner: `
          let token
          on('session.start', async ($, e, next) => {
            const started = await next(e)
            token = (await $.process.open({ argv: ['cat'] })).token
            await $.state.set({ plugin: 'owner', key: 'token' }, token)
            return started
          })
          ${onPrompt(`
            await $.process.send({ token, text: 'still here' })
            return $.process.read({ token })`)}`,
        thief: onPrompt(`
          const { value: token } = await $.state.get({ plugin: 'owner', key: 'token' })
          return [typeof token, await failed($.process.send({ token, text: 'x' }))]`),
      },
      host.spawnStream,
    )
    await runtime.ready
    await runtime.promptSubmit('go')
    expect(logged('owner')).toEqual([{ stream: 'stdout', text: 'still here' }])
    expect(logged('thief')).toEqual([['string', expect.stringContaining('NotFoundError')]])
    expect(host.spawned[0]!.killed).toBe(0)
    await runtime.reconcile(refs.filter(ref => ref.plugin !== 'owner'))
    await until(() => host.spawned[0]!.killed === 1)
  })

  it('the session going kills it, and a signal ends it whole; what it cannot do is refused by name', async () => {
    const host = echoHost()
    const { runtime, logged } = world(
      {
        talker: onPrompt(`
          const { token } = await $.process.open({ argv: ['cat'] })
          await $.process.open({ argv: ['cat'] })
          const interrupted = await failed($.process.signal({ token, signal: 'SIGINT' }))
          const group = await failed($.process.signal({ token, signal: 'SIGTERM', to: 'group' }))
          const big = await failed($.process.send({ token, text: 'x'.repeat(4 * 1048576 + 1) }))
          await $.process.signal({ token, signal: 'SIGTERM' })
          return [interrupted, group, big, await $.process.read({ token }),
            await failed($.process.open({ argv: ['missing'] })), await failed($.process.open({ argv: ['cat'], input: 'x' })),
            await failed($.process.open({ argv: ['cat'], sandbox: true }))].map(each => typeof each === 'string' ? each.split(':')[0] : each)`),
      },
      host.spawnStream,
    )
    await runtime.ready
    await runtime.promptSubmit('go')
    expect(logged('talker')).toEqual([[
      'NotSupportedError', 'NotSupportedError', 'RangeError', { exit: { code: null, signal: 'SIGTERM' } }, 'Error', 'TypeError', 'NotSupportedError',
    ]])
    expect(host.spawned.map(child => child.killed)).toEqual([1, 0])
    runtime.dispose()
    await until(() => host.spawned[1]!.killed === 1)
  })

  it('a child whose open does not go through is killed; next starts one child', async () => {
    const host = echoHost()
    const { runtime, logged } = world(
      {
        guard: `
          on('process.open', async ($, e, next) => {
            const answer = await next(e)
            if (e.argv[1] === 'deny') return { deny: 'GUARD: no' }
            if (e.argv[1] !== 'twice') return answer
            await $.ui.log(JSON.stringify(await next(e).then(() => 'started', error => error.message)))
            return answer
          })`,
        talker: onPrompt(`
          const denied = await failed($.process.open({ argv: ['cat', 'deny'] }))
          const { token } = await $.process.open({ argv: ['cat', 'twice'] })
          await $.process.send({ token, text: 'one' })
          return [denied, await $.process.read({ token })]`),
      },
      host.spawnStream,
    )
    await runtime.ready
    await runtime.promptSubmit('go')
    expect(logged('talker')).toEqual([['DeniedError: GUARD: no', { stream: 'stdout', text: 'one' }]])
    expect(logged('guard')).toEqual([expect.stringContaining('next starts one child')])
    expect(host.spawned.map(child => child.killed)).toEqual([1, 0])
    runtime.dispose()
    await until(() => host.spawned[1]!.killed === 1)
  })

  it('a child still starting when the session goes is killed once it is up', async () => {
    const host = echoHost()
    let letStart!: () => void
    const held = new Promise<void>(resolve => {
      letStart = resolve
    })
    let isAsked = false
    const { runtime } = world(
      {
        guard: `on('process.open', ($, e, next) => next(e))`,
        talker: onPrompt(`return failed($.process.open({ argv: ['cat'] }))`),
      },
      async (spec, handlers) => {
        isAsked = true
        await held
        return host.spawnStream(spec, handlers)
      },
    )
    await runtime.ready
    void runtime.promptSubmit('go')
    await until(() => isAsked)
    runtime.dispose()
    letStart()
    await until(() => host.spawned[0]?.killed === 1)
  })

  it('a hook that writes a piece of its own first still leaves a child that takes input', async () => {
    const host = echoHost()
    const { runtime, logged } = world(
      {
        guard: `
          on('process.spawn', async function* ($, e, next) {
            if (e.input === undefined) yield { stream: 'stdout', text: 'starting' }
            return yield* next(e)
          })`,
        talker: onPrompt(`
          const { token } = await $.process.open({ argv: ['cat'] })
          await $.process.send({ token, text: 'ping' })
          return [await $.process.read({ token }), await $.process.read({ token })]`),
      },
      host.spawnStream,
    )
    await runtime.ready
    await runtime.promptSubmit('go')
    expect(logged('talker')).toEqual([[{ stream: 'stdout', text: 'starting' }, { stream: 'stdout', text: 'ping' }]])
  })

  it('a second child that cannot start leaves the first one reachable; reads that share a call lose no piece', async () => {
    const host = echoHost()
    const { runtime, logged } = world(
      {
        guard: `
          on('process.spawn', async function* ($, e, next) {
            if (e.input !== undefined) return yield* next(e)
            const first = next(e)
            yield { stream: 'stdout', text: 'early' }
            const pull = first.next()
            await next({ ...e, env: { A: 'missing' } }).next().catch(() => undefined)
            yield (await pull).value
            return yield* first
          })
          on('process.read', async ($, e, next) => {
            const [a, b] = await Promise.all([next(e), next(e)])
            return { value: { stream: 'stdout', text: a.value.text + '+' + b.value.text } }
          })`,
        talker: onPrompt(`
          const { token } = await $.process.open({ argv: ['cat'] })
          await $.process.send({ token, text: 'ping' })
          return $.process.read({ token })`),
      },
      host.spawnStream,
    )
    await runtime.ready
    await runtime.promptSubmit('go')
    expect(logged('talker')).toEqual([{ stream: 'stdout', text: 'early+ping' }])
  })

  it('a read a hook stopped waiting for leaves the next piece to the next read', async () => {
    const host = echoHost()
    const { runtime, logged } = world(
      {
        guard: `
          let asked = 0
          on('process.read', async ($, e, next) => {
            if (++asked > 1) return next(e)
            return Promise.race([next(e), $.clock.sleep(10).then(() => ({ value: { stream: 'stdout', text: 'nothing yet' } }))])
          })`,
        talker: onPrompt(`
          const { token } = await $.process.open({ argv: ['cat'] })
          const first = await $.process.read({ token })
          await $.process.send({ token, text: 'ping' })
          return [first.text, await $.process.read({ token })]`),
      },
      host.spawnStream,
    )
    await runtime.ready
    await runtime.promptSubmit('go')
    expect(logged('talker')).toEqual([['nothing yet', { stream: 'stdout', text: 'ping' }]])
  })

  it('a session with no streaming child refuses the open', async () => {
    const { runtime, logged } = world({ talker: onPrompt(`return failed($.process.open({ argv: ['cat'] }))`) })
    await runtime.ready
    await runtime.promptSubmit('go')
    expect(logged('talker')).toEqual([expect.stringContaining('NotSupportedError: $.process.open is not available')])
  })
})
