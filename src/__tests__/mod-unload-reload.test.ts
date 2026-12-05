/**
 * A plugin turned off, a module reloaded, and hooks added late (F-25). Turning a plugin off raises `session.end`
 * with reason `unload` for that plugin alone, its `$` answering until its hook returns; a reload raises no
 * `session.end`, stops the old copy's repeating timers at once and lets its hooks in flight settle before its
 * other waits end; a module may add hooks while its own `session.start` hook runs.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { ModDispatcher } from '../mods/ModDispatcher'
import { ModInstance } from '../mods/ModInstance'
import { ModRuntime, type ModModuleRef, type ModWorkerHandle } from '../mods/ModRuntime'
import { installModWorkerHost } from '../mods/ModWorkerHost'

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

async function until(check: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting')
    await sleep(5)
  }
}

const open: MessagePort[] = []
const runtimes: ModRuntime[] = []
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.dispose()
  for (const port of open.splice(0)) port.close()
})

type Worker = ModWorkerHandle & { closedCalls: number }

/** A slot over mutable module texts, keyed by plugin name. */
function world(initial: Record<string, string>, options: { endTimeoutMs?: number } = {}) {
  const texts = new Map<string, string>()
  const pathOf = (plugin: string): string => `/plugins/${plugin}/hooks/register.js`
  const refOf = (plugin: string): ModModuleRef => ({ plugin, path: pathOf(plugin) })
  const write = (plugin: string, body: string): void => {
    texts.set(pathOf(plugin), `export function register(on) {\n${body}\n}\n// ${plugin} of unload-reload`)
  }
  for (const [plugin, body] of Object.entries(initial)) write(plugin, body)
  const reports: string[] = []
  const workers: Record<string, Worker[]> = {}
  const runtime = new ModRuntime({
    modules: Object.keys(initial).map(refOf),
    readModule: async path => {
      const text = texts.get(path)
      if (text === undefined) throw new Error('ENOENT')
      return text
    },
    openWorker: async (plugin): Promise<ModWorkerHandle> => {
      const channel = new MessageChannel()
      open.push(channel.port1, channel.port2)
      installModWorkerHost(channel.port2)
      let settle!: (closed: { reason: 'closed' | 'crashed' }) => void
      const closed = new Promise<{ reason: 'closed' | 'crashed' }>(resolve => {
        settle = resolve
      })
      const worker: Worker = {
        port: channel.port1,
        closed,
        closedCalls: 0,
        close: () => {
          worker.closedCalls += 1
          settle({ reason: 'closed' })
        },
      }
      ;(workers[plugin] ??= []).push(worker)
      return worker
    },
    session: { id: () => 'sess-unload', cwd: () => '/work/project' },
    report: line => reports.push(line),
    ...(options.endTimeoutMs !== undefined ? { endTimeoutMs: options.endTimeoutMs } : {}),
  })
  runtimes.push(runtime)
  /** The lines `plugin` logged, without its name. */
  const said = (plugin: string): string[] =>
    reports.filter(line => line.startsWith(`${plugin}: `)).map(line => line.slice(plugin.length + 2))
  return { runtime, reports, workers, said, refOf, pathOf, write }
}

/** Tags the prompt, registers `/name`, and at `session.end` logs the reason
 *  with the session id `$` answered. */
const member = (name: string): string => `
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: '${name}', description: 'From ${name}.' })
    return next(e)
  })
  on('prompt.submit', ($, e, next) => next({ ...e, text: e.text + ' [${name}]' }))
  on('session.end', async ($, e, next) => {
    await $.ui.log('ending ' + e.reason)
    await $.clock.sleep(40)
    const id = await $.session.id()
    const got = await next(e)
    await $.ui.log('ended ' + JSON.stringify({ reason: e.reason, id, got }))
    return got
  })
`

describe('a plugin turned off hears session.end with reason unload', () => {
  it('it alone hears it, and its $ still answers inside the hook', async () => {
    const w = world({ a: member('a'), b: member('b') })
    await w.runtime.ready
    const outcome = await w.runtime.reconcile([w.refOf('a')])
    expect(outcome.removed).toEqual([w.pathOf('b')])
    expect(w.said('b')).toEqual([
      'ending unload',
      'ended {"reason":"unload","id":"sess-unload","got":{"sessionId":"sess-unload"}}',
      `the hooks module was removed (${w.pathOf('b')})`,
    ])
    // The plugin that stays heard nothing, and goes on.
    expect(w.said('a')).toEqual([])
    expect(w.workers.b![0]!.closedCalls).toBe(1)
    expect(w.workers.a![0]!.closedCalls).toBe(0)
    expect(await w.runtime.promptSubmit('hi')).toMatchObject({ text: 'hi [a]' })
  })

  it('its other hooks and its commands are gone before the hook runs; its worker closes after', async () => {
    const w = world({ a: member('a'), b: member('b') })
    await w.runtime.ready
    expect(w.runtime.listRegisteredCommands().map(c => c.name)).toEqual(['a', 'b'])
    const reconciled = w.runtime.reconcile([w.refOf('a')])
    await until(() => w.said('b').includes('ending unload'))
    // The hook is still running.
    expect(w.said('b').some(line => line.startsWith('ended'))).toBe(false)
    expect(w.workers.b![0]!.closedCalls).toBe(0)
    expect(w.runtime.listRegisteredCommands().map(c => c.name)).toEqual(['a'])
    expect(await w.runtime.promptSubmit('hi')).toMatchObject({ text: 'hi [a]' })
    await reconciled
    expect(w.workers.b![0]!.closedCalls).toBe(1)
  })

  it('a hook that hangs there does not hold the switch: it is unloaded at the bound', async () => {
    const w = world(
      { a: member('a'), stuck: `on('session.end', () => new Promise(() => {}))` },
      { endTimeoutMs: 60 },
    )
    await w.runtime.ready
    const startedAt = Date.now()
    await w.runtime.reconcile([w.refOf('a')])
    expect(Date.now() - startedAt).toBeLessThan(1_000)
    expect(w.reports).toContain(
      'stuck: its session.end hook did not finish within 60ms of being turned off; it is unloaded without waiting',
    )
    expect(w.workers.stuck![0]!.closedCalls).toBe(1)
  })

  it('a hook it added at session.start, admitted only after the switch, stays out of the chain', async () => {
    const w = world({
      // The judge takes its time, so the late hook is admitted while b's
      // session.end hook runs.
      guard: `on('plugin.register', async ($, e, next) => { await $.clock.sleep(150); return next(e) })`,
      b: `
        on('session.start', ($, e, next) => {
          on('prompt.submit', ($, e, next) => next({ ...e, text: e.text + ' [late b]' }))
          return next(e)
        })
        on('session.end', async ($, e, next) => {
          await $.ui.log('ending ' + e.reason)
          await $.clock.sleep(400)
          return next(e)
        })
      `,
    })
    await w.runtime.ready
    const reconciled = w.runtime.reconcile([w.refOf('guard')])
    await until(() => w.said('b').includes('ending unload'))
    await sleep(250)
    expect(await w.runtime.promptSubmit('hi')).toMatchObject({ text: 'hi' })
    await reconciled
    expect(await w.runtime.promptSubmit('again')).toMatchObject({ text: 'again' })
  })

  it('a plugin with no session.end hook is removed at once', async () => {
    const w = world({ a: member('a'), plain: `on('prompt.submit', ($, e, next) => next(e))` })
    await w.runtime.ready
    await w.runtime.reconcile([w.refOf('a')])
    expect(w.workers.plain![0]!.closedCalls).toBe(1)
    expect(w.said('a')).toEqual([])
  })

  it('every plugin turned off: each hears unload, then the workers close', async () => {
    const w = world({ a: member('a'), b: member('b') })
    await w.runtime.ready
    await w.runtime.end('unload')
    for (const plugin of ['a', 'b']) {
      expect(w.said(plugin)).toContain('ending unload')
      expect(w.said(plugin).some(line => line.startsWith('ended {"reason":"unload"'))).toBe(true)
      expect(w.workers[plugin]![0]!.closedCalls).toBe(1)
    }
  })

  it('the slot going away is still reason other, for every plugin', async () => {
    const w = world({ a: member('a'), b: member('b') })
    await w.runtime.ready
    await w.runtime.end('other')
    expect(w.said('a')).toContain('ending other')
    expect(w.said('b')).toContain('ending other')
  })
})

describe('a reload', () => {
  it('raises no session.end, for the reloaded plugin or any other', async () => {
    const w = world({ a: member('a'), b: member('b') })
    await w.runtime.ready
    w.write('b', member('b2'))
    const outcome = await w.runtime.reload()
    expect(outcome.reloaded).toEqual([w.pathOf('b')])
    expect(w.reports).toContain('b: the hooks module was reloaded (generation 2)')
    expect(w.reports.filter(line => line.includes('ending'))).toEqual([])
    expect(await w.runtime.promptSubmit('hi')).toMatchObject({ text: 'hi [a] [b2]' })
  })

  /** Ticks every 15 ms from `session.start`; its prompt hook says it holds,
   *  books a late timer, sleeps, then tags the prompt. */
  const timers = (tag: string): string => `
    on('session.start', async ($, e, next) => {
      $.clock.every(15, () => { void $.ui.log('tick ${tag}') })
      return next(e)
    })
    on('prompt.submit', async ($, e, next) => {
      $.clock.after(500, () => { void $.ui.log('late ${tag}') })
      await $.ui.log('held ${tag}')
      await $.clock.sleep(250)
      await $.ui.log('released ${tag}')
      return next({ ...e, text: e.text + ' [${tag}]' })
    })
  `
  const count = (lines: string[], line: string): number => lines.filter(said => said === line).length

  it('the old copy\'s every timers stop at the reload; the new copy\'s run', async () => {
    const w = world({ a: timers('v1') })
    await w.runtime.ready
    await until(() => count(w.said('a'), 'tick v1') >= 2)
    w.write('a', timers('v2'))
    await w.runtime.reload()
    // Nothing of the old copy was in flight: it is gone with the reload.
    expect(w.workers.a![0]!.closedCalls).toBe(1)
    const ticks = count(w.said('a'), 'tick v1')
    await until(() => count(w.said('a'), 'tick v2') >= 3)
    expect(count(w.said('a'), 'tick v1')).toBe(ticks)
  })

  it('a hook in flight settles first: every stops at once, sleep and after end once it has settled', async () => {
    const w = world({ a: timers('v1') })
    await w.runtime.ready
    const pending = w.runtime.promptSubmit('hi')
    await until(() => w.said('a').includes('held v1'))
    w.write('a', `on('prompt.submit', ($, e, next) => next({ ...e, text: e.text + ' [v2]' }))`)
    await w.runtime.reload()
    expect(w.reports).toContain('a: the hooks module was reloaded (generation 2)')
    // The old copy stays while its hook runs, without its repeating timer.
    expect(w.workers.a![0]!.closedCalls).toBe(0)
    const ticks = count(w.said('a'), 'tick v1')
    // Its sleep ends as it would have: the hook finishes and answers.
    expect(await pending).toMatchObject({ text: 'hi [v1]' })
    expect(w.said('a')).toContain('released v1')
    expect(count(w.said('a'), 'tick v1')).toBe(ticks)
    // Settled: the old copy goes, and the timer it booked never fires.
    await until(() => w.workers.a![0]!.closedCalls === 1)
    await sleep(350)
    expect(w.said('a')).not.toContain('late v1')
    expect(await w.runtime.promptSubmit('again')).toMatchObject({ text: 'again [v2]' })
  })

  it('a hook in flight of the replaced copy cannot leave a command behind it', async () => {
    const w = world({
      a: `
        on('prompt.submit', async ($, e, next) => {
          await $.ui.log('held')
          await $.clock.sleep(150)
          try {
            await $.command.register({ name: 'stale', description: 'From the old copy.' })
            await $.ui.log('registered')
          } catch (error) {
            await $.ui.log('refused: ' + error.name)
          }
          return next(e)
        })
      `,
    })
    await w.runtime.ready
    const pending = w.runtime.promptSubmit('hi')
    await until(() => w.said('a').includes('held'))
    w.write('a', `
      on('session.start', async ($, e, next) => {
        await $.command.register({ name: 'fresh', description: 'From the new copy.' })
        return next(e)
      })
    `)
    await w.runtime.reload()
    await pending
    expect(w.said('a')).toContain('refused: InvalidStateError')
    expect(w.runtime.listRegisteredCommands().map(c => c.name)).toEqual(['fresh'])
  })

  it('a plugin switched off while its old copy still settles takes that copy with it', async () => {
    const w = world({ a: timers('v1') })
    await w.runtime.ready
    const pending = w.runtime.promptSubmit('hi')
    pending.catch(() => undefined)
    await until(() => w.said('a').includes('held v1'))
    w.write('a', `on('prompt.submit', ($, e, next) => next(e))`)
    await w.runtime.reload()
    expect(w.workers.a![0]!.closedCalls).toBe(0)
    await w.runtime.reconcile([])
    expect(w.workers.a!.map(worker => worker.closedCalls)).toEqual([1, 1])
  })
})

describe('hooks added while the module\'s own session.start hook runs', () => {
  it('join the chain, a .catch chained on one included', async () => {
    const w = world({
      a: `
        on('session.start', async ($, e, next) => {
          on('prompt.submit', ($, e, next) => next({ ...e, text: e.text + ' [late]' }))
          await $.clock.sleep(5)
          on('prompt.submit', () => { throw new Error('kaboom') }).catch(($, e, next) => next({ ...e, text: e.text + ' [caught]' }))
          return next(e)
        })
      `,
    })
    await w.runtime.ready
    await until(() => w.runtime.status()[0]?.events?.includes('prompt.submit') === true)
    expect(w.runtime.status()[0]!.events).toEqual(['session.start', 'prompt.submit'])
    expect(await w.runtime.promptSubmit('hi')).toMatchObject({ text: 'hi [late] [caught]' })
  })

  it('on() anywhere else still throws, and engine.create cannot be added late', async () => {
    const w = world({
      a: `
        on('session.start', async ($, e, next) => {
          try { on('engine.create', () => ({})) } catch (error) { await $.ui.log('refused: ' + error.message) }
          return next(e)
        })
        on('prompt.submit', async ($, e, next) => {
          try { on('tool.call', ($, e, next) => next(e)) } catch (error) { await $.ui.log('refused: ' + error.message) }
          return next(e)
        })
      `,
    })
    await w.runtime.ready
    await w.runtime.promptSubmit('hi')
    expect(w.said('a')).toEqual([
      'refused: on("engine.create") is registered in register(): the fold that builds $ has run',
      'refused: on() was called after register() returned',
    ])
    expect(w.runtime.dispatcher.hasHooksFor('tool.call')).toBe(false)
  })

  it('one on an event this engine does not raise is reported and left out; the others join', async () => {
    const w = world({
      a: `
        on('session.start', ($, e, next) => {
          on('session.never', ($, e, next) => next(e))
          on('prompt.submit', ($, e, next) => next({ ...e, text: e.text + ' [late]' }))
          return next(e)
        })
      `,
    })
    await w.runtime.ready
    await until(() => w.runtime.dispatcher.hasHooksFor('prompt.submit'))
    expect(w.reports.some(line => line.startsWith('a: a hook added at session.start was not registered — '))).toBe(true)
    expect(w.runtime.status()[0]!.state).toBe('loaded')
    expect(await w.runtime.promptSubmit('hi')).toMatchObject({ text: 'hi [late]' })
  })

  it('a hooksAdded frame with no session.start hook of the module running is reported and dropped', async () => {
    const dispatcher = new ModDispatcher()
    const channel = new MessageChannel()
    open.push(channel.port1, channel.port2)
    const reports: string[] = []
    let admitted = 0
    const instance = new ModInstance({
      key: 'acme', plugin: 'acme', tier: 'user', generation: 1,
      peer: channel.port1, dispatcher, serveCall: async () => null,
      report: line => reports.push(line),
      admitAdded: async hooks => {
        admitted += 1
        return hooks
      },
    })
    // A worker that loads with one hook, then claims to add another.
    channel.port2.onmessage = (event: MessageEvent) => {
      if ((event.data as { type?: string }).type !== 'mod.load') return
      channel.port2.postMessage({ type: 'mod.loaded', generation: 1, hooks: [{ hookId: '1', pattern: 'session.start', hasCatch: false }] })
      channel.port2.postMessage({ type: 'mod.hooksAdded', generation: 1, hooks: [{ hookId: '2', pattern: 'tool.call', hasCatch: false }] })
    }
    channel.port2.start()
    await instance.load('unused', {})
    await until(() => reports.length > 0)
    expect(reports).toEqual(['hooks added outside its own session.start hook were not registered'])
    expect(admitted).toBe(0)
    expect(dispatcher.hasHooksFor('tool.call')).toBe(false)
  })

  it('are judged at plugin.register with what the module now hooks', async () => {
    const w = world({
      guard: `on('plugin.register', ($, e, next) => e.uses.events.includes('tool.call') ? { refuse: 'no tool hooks' } : next(e))`,
      a: `
        on('session.start', ($, e, next) => {
          on('tool.call', ($, e, next) => next(e))
          return next(e)
        })
      `,
    })
    await w.runtime.ready
    await until(() => w.reports.some(line => line.includes('the hooks it added at session.start were not registered')))
    expect(w.reports).toContain(
      'a: the hooks it added at session.start were not registered — guard refused it at plugin.register — no tool hooks',
    )
    expect(w.runtime.dispatcher.hasHooksFor('tool.call')).toBe(false)
    expect(w.runtime.status().map(row => [row.plugin, row.state])).toEqual([['guard', 'loaded'], ['a', 'loaded']])
  })
})
