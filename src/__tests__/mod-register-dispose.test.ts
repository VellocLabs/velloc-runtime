/**
 * The `dispose()` beside the name in the answers of `$.command.register`,
 * `$.tool.register` and `$.agent.register`, and a command spec's `aliases`,
 * `isHidden`, `isTerminalOnly` and `isWorkspaceFree` (F-25).
 *
 * The runtime cases load real module text through `ModWorkerHost` on a
 * MessageChannel; a mod reports through `$.ui.log`, which lands in `reports`.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { buildSlashCommandSummaries } from '../browser/worker/slashCommandSummaries'
import type { ChromiumPromptCommand } from '../runtime/CommandTypes'
import { ModRegisteredAgents, type ModAgentHost } from '../mods/modAgents'
import { ModCommandRegistry, modCommandSpecOf } from '../mods/modCommands'
import type { ModCall } from '../mods/ModInstance'
import { implementedNouns, serveNoun, type ModNounHost } from '../mods/modNouns'
import { ModRegisteredTools, keepDisposedModTools, wasModToolDisposed } from '../mods/modRegisteredTools'
import { ModRegistrations, REGISTRATION_DISPOSE_METHOD } from '../mods/modRegistrations'
import { ModRuntime, type ModModuleRef, type ModWorkerHandle } from '../mods/ModRuntime'
import { installModWorkerHost } from '../mods/ModWorkerHost'

let uniqueLoad = 0
const open: MessagePort[] = []
const runtimes: ModRuntime[] = []
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.dispose()
  for (const port of open.splice(0)) port.close()
})

function world(modules: Record<string, string>, host: Partial<ModNounHost> = {}) {
  const reports: string[] = []
  const refs: ModModuleRef[] = Object.keys(modules).map(plugin => ({
    plugin,
    path: `/plugins/${plugin}/hooks/register.js`,
  }))
  const runtime = new ModRuntime({
    modules: refs,
    readModule: async path =>
      `export function register(on) {\n${modules[path.split('/')[2]!]}\n}\n// load ${++uniqueLoad}`,
    openWorker: async (): Promise<ModWorkerHandle> => {
      const channel = new MessageChannel()
      open.push(channel.port1, channel.port2)
      installModWorkerHost(channel.port2)
      let settle!: (closed: { reason: 'closed' | 'crashed' }) => void
      const closed = new Promise<{ reason: 'closed' | 'crashed' }>(resolve => {
        settle = resolve
      })
      return { port: channel.port1, closed, close: () => settle({ reason: 'closed' }) }
    },
    session: { id: () => 'sess-dispose', cwd: () => '/work/project', ...host },
    report: line => reports.push(line),
  })
  runtimes.push(runtime)
  return { runtime, reports }
}

/** A `prompt.submit` hook that logs what `expr` resolves to, or how it failed. */
const logging = (expr: string): string => `
  on('prompt.submit', async ($, e, next) => {
    try {
      await $.ui.log(JSON.stringify(await (${expr})))
    } catch (error) {
      await $.ui.log('ERR ' + error.name + ': ' + error.message)
    }
    return next(e)
  })
`

function toolHostOver(registry: ModRegisteredTools): NonNullable<ModNounHost['tools']> {
  return {
    list: async () => registry.list().map(tool => ({ name: tool.name, description: '', mcp: true })),
    call: async () => ({}),
    check: async () => ({ decision: 'allow' as const }),
    register: (spec, plugin) => registry.register(spec, plugin),
    unregister: (name, plugin) => registry.unregister(name, plugin),
    forget: plugin => registry.forget(plugin),
  }
}

describe('ModRegistrations', () => {
  it('keeps the id of the same spec from the same module, and issues another for another spec', () => {
    const registrations = new ModRegistrations()
    const by = { plugin: 'p', seat: 's' }
    const first = registrations.landed('tool', { name: 'w', description: 'one' }, by)
    expect(registrations.landed('tool', { name: 'w', description: 'one' }, by)).toBe(first)
    const second = registrations.landed('tool', { name: 'w', description: 'two' }, by)
    expect(second).not.toBe(first)
    expect(registrations.standing(first)).toBeUndefined()
    expect(registrations.standing(second)).toMatchObject({ noun: 'tool', name: 'w', plugin: 'p' })
  })

  it('the ledger keeps a digest of a spec, not its text', () => {
    const registrations = new ModRegistrations()
    registrations.landed('agent', { name: 'runner', prompt: 'a long secret prompt' }, { plugin: 'p' })
    const standing = [
      ...(registrations as unknown as { standingByKey: Map<string, { specDigest: string }> }).standingByKey.values(),
    ]
    expect(standing).toHaveLength(1)
    expect(JSON.stringify(standing)).not.toContain('secret prompt')
  })

  it('a command name is the session\'s: another plugin taking it ends the first registration', () => {
    const registrations = new ModRegistrations()
    const first = registrations.landed('command', { name: 'hello' }, { plugin: 'p' })
    const taken = registrations.landed('command', { name: 'hello' }, { plugin: 'q' })
    expect(registrations.standing(first)).toBeUndefined()
    expect(registrations.standing(taken)).toMatchObject({ plugin: 'q' })
    // A tool or an agent type is its plugin's: the same name under two plugins stands twice.
    const mine = registrations.landed('agent', { name: 'runner' }, { plugin: 'p' })
    const theirs = registrations.landed('agent', { name: 'runner' }, { plugin: 'q' })
    expect(registrations.standing(mine)).toBeDefined()
    expect(registrations.standing(theirs)).toBeDefined()
  })

  it('a registration made at another load of its module no longer stands', () => {
    const loads = new Map<string, number>([['seat', 1]])
    const registrations = new ModRegistrations(seat => (seat === undefined ? undefined : loads.get(seat)))
    const spec = { name: 'w', description: 'same' }
    const before = registrations.landed('tool', spec, { plugin: 'p', seat: 'seat' })
    loads.set('seat', 2)
    expect(registrations.standing(before)).toBeUndefined()
    // The reloaded module registers the same spec: that is a new registration.
    const after = registrations.landed('tool', spec, { plugin: 'p', seat: 'seat' })
    expect(after).not.toBe(before)
    expect(registrations.standing(after)).toBeDefined()
    loads.delete('seat')
    expect(registrations.standing(after)).toBeUndefined()
  })

  it('settled waits for the registers of that name under way, failed ones too', async () => {
    const registrations = new ModRegistrations()
    const id = registrations.landed('command', { name: 'hello' }, { plugin: 'p' })
    const entry = registrations.standing(id)!
    let finish!: () => void
    let fail!: (error: Error) => void
    registrations.track('command', 'hello', 'p', new Promise<void>(resolve => (finish = resolve)))
    registrations.track('command', 'hello', 'p', new Promise<void>((_resolve, reject) => (fail = reject)))
    registrations.track('command', 'other', 'p', new Promise<void>(() => {}))
    let waited = false
    const waiting = registrations.settled(entry).then(() => (waited = true))
    await Promise.resolve()
    expect(waited).toBe(false)
    finish()
    await Promise.resolve()
    expect(waited).toBe(false)
    fail(new Error('refused'))
    await waiting
    expect(waited).toBe(true)
    registrations.drop(entry)
    expect(registrations.standing(id)).toBeUndefined()
  })
})

describe('a command spec', () => {
  it('takes aliases and the three flags, each checked', () => {
    expect(
      modCommandSpecOf({
        name: 'hello',
        description: 'Says hi.',
        aliases: ['hi', 'hey', 'hi', 'hello'],
        isHidden: true,
        isTerminalOnly: true,
        isWorkspaceFree: true,
      }),
    ).toEqual({
      name: 'hello',
      description: 'Says hi.',
      aliases: ['hi', 'hey'],
      isHidden: true,
      isTerminalOnly: true,
      isWorkspaceFree: true,
    })
    expect(modCommandSpecOf({ name: 'hello', description: 'x', aliases: [] })).toEqual({ name: 'hello', description: 'x' })
    expect(() => modCommandSpecOf({ name: 'hello', description: 'x', aliases: 'hi' })).toThrow(TypeError)
    expect(() => modCommandSpecOf({ name: 'hello', description: 'x', aliases: ['/hi'] })).toThrow(TypeError)
    expect(() =>
      modCommandSpecOf({ name: 'hello', description: 'x', aliases: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'] }),
    ).toThrow(/up to 8/)
    expect(() => modCommandSpecOf({ name: 'hello', description: 'x', aliases: ['HELP'] })).toThrow(/built-in/)
    for (const flag of ['isHidden', 'isTerminalOnly', 'isWorkspaceFree']) {
      expect(() => modCommandSpecOf({ name: 'hello', description: 'x', [flag]: false }), flag).toThrow(TypeError)
    }
  })
})

describe('ModCommandRegistry — aliases and unregister', () => {
  it('an alias finds its command; one another command holds, whatever its case, refuses the registration', () => {
    const registry = new ModCommandRegistry()
    registry.register({ name: 'hello', description: 'A', aliases: ['hi'] }, 'p', 'p')
    expect(registry.get('hi')?.name).toBe('hello')
    expect(registry.has('hi')).toBe(true)
    expect(registry.has('Hi')).toBe(false)
    expect(() => registry.register({ name: 'wave', description: 'B', aliases: ['HI'] }, 'q', 'q')).toThrow(/held by \/hello/)
    expect(() => registry.register({ name: 'wave', description: 'B', aliases: ['Hello'] }, 'q', 'q')).toThrow(/held by \/hello/)
    expect(registry.get('wave')).toBeUndefined()
    // Its own alias, registered again, is not another command's.
    registry.register({ name: 'hello', description: 'A2', aliases: ['hi'] }, 'p', 'p')
    expect(registry.get('hi')?.description).toBe('A2')
  })

  it('a name outranks an alias: a command later named as an alias takes the typed line', () => {
    const registry = new ModCommandRegistry()
    registry.register({ name: 'hello', description: 'A', aliases: ['hi'] }, 'p', 'p')
    registry.register({ name: 'hi', description: 'B' }, 'q', 'q')
    expect(registry.get('hi')?.name).toBe('hi')
    expect(registry.get('hello')?.name).toBe('hello')
  })

  it('unregister takes a command out only for the plugin that holds it', () => {
    let changed = 0
    const registry = new ModCommandRegistry(() => (changed += 1))
    registry.register({ name: 'hello', description: 'A', aliases: ['hi'] }, 'p', 'p')
    changed = 0
    expect(registry.unregister('hello', 'q')).toBe(false)
    expect(registry.unregister('hi', 'p')).toBe(false)
    expect(changed).toBe(0)
    expect(registry.unregister('hello', 'p')).toBe(true)
    expect(changed).toBe(1)
    expect(registry.has('hello')).toBe(false)
    expect(registry.has('hi')).toBe(false)
  })
})

describe('the tool and agent registries', () => {
  it('unregister drops one tool for its own plugin and marks it disposed', () => {
    const seen: string[][] = []
    const registry = new ModRegisteredTools(tools => seen.push(tools.map(tool => tool.name)))
    registry.register({ name: 'a', description: 'A', inputSchema: { type: 'object' } }, 'p')
    registry.register({ name: 'b', description: 'B', inputSchema: { type: 'object' } }, 'p')
    const [a, b] = registry.list()
    registry.unregister('a', 'q')
    expect(registry.list()).toHaveLength(2)
    registry.unregister('a', 'p')
    expect(registry.list().map(tool => tool.name)).toEqual(['mcp__p__b'])
    expect(seen.at(-1)).toEqual(['mcp__p__b'])
    expect(wasModToolDisposed(a!)).toBe(true)
    expect(wasModToolDisposed(b!)).toBe(false)
    // A plugin's tools forgotten with it are not disposed ones.
    registry.forget('p')
    expect(wasModToolDisposed(b!)).toBe(false)
  })

  it('a loop keeps a disposed tool it had, not one that went with its plugin, and takes a same-name re-register', () => {
    const registry = new ModRegisteredTools(() => {})
    registry.register({ name: 'a', description: 'A', inputSchema: { type: 'object' } }, 'p')
    registry.register({ name: 'b', description: 'B', inputSchema: { type: 'object' } }, 'p')
    registry.register({ name: 'c', description: 'C', inputSchema: { type: 'object' } }, 'q')
    let held = keepDisposedModTools([], registry.list())
    const [a] = held
    registry.unregister('a', 'p')
    registry.forget('q')
    held = keepDisposedModTools(held, registry.list())
    expect(held.map(tool => tool.name)).toEqual(['mcp__p__b', 'mcp__p__a'])
    // A loop that starts now never had it.
    expect(keepDisposedModTools([], registry.list()).map(tool => tool.name)).toEqual(['mcp__p__b'])
    registry.register({ name: 'a', description: 'A again', inputSchema: { type: 'object' } }, 'p')
    held = keepDisposedModTools(held, registry.list())
    expect(held.map(tool => tool.name)).toEqual(['mcp__p__b', 'mcp__p__a'])
    expect(held).not.toContain(a)
  })

  it('unregister drops one agent type by its plugin and name', () => {
    const seen: string[][] = []
    const registry = new ModRegisteredAgents(agents => seen.push(agents.map(agent => agent.name)))
    registry.register({ name: 'runner', description: 'Runs', prompt: 'Run.' }, 'lab')
    registry.register({ name: 'reader', description: 'Reads', prompt: 'Read.' }, 'lab')
    registry.unregister('runner', 'other')
    expect(registry.list()).toHaveLength(2)
    registry.unregister('runner', 'lab')
    expect(registry.list().map(agent => agent.name)).toEqual(['lab:reader'])
    expect(seen.at(-1)).toEqual(['lab:reader'])
  })
})

describe('dispose is not a noun method', () => {
  it('is not among the implemented calls', () => {
    for (const noun of ['command', 'tool', 'agent']) {
      expect(implementedNouns()).not.toContain(`${noun}.${REGISTRATION_DISPOSE_METHOD}`)
      expect(implementedNouns()).not.toContain(`${noun}.dispose`)
    }
  })

  it('rejects where the register call itself is refused to the session', async () => {
    const call = (noun: string): ModCall =>
      ({ plugin: 'p', noun, method: REGISTRATION_DISPOSE_METHOD, args: [1], context: {}, scope: undefined }) as unknown as ModCall
    const bare: ModNounHost = { id: () => 's', cwd: () => '/w' }
    const none = undefined as never
    await expect(serveNoun(call('command'), none, bare, () => {})).rejects.toMatchObject({ name: 'NotSupportedError' })
    await expect(serveNoun(call('agent'), none, bare, () => {})).rejects.toMatchObject({ name: 'NotSupportedError' })
    await expect(serveNoun(call('tool'), none, bare, () => {})).rejects.toMatchObject({ name: 'NotSupportedError' })
    // A session whose tools cannot be registered refuses the dispose as it does the register.
    const listing: ModNounHost = {
      ...bare,
      tools: { list: async () => [], call: async () => ({}), check: async () => ({ decision: 'allow' as const }) },
    }
    await expect(serveNoun(call('tool'), none, listing, () => {})).rejects.toThrow(/\$\.tool\.register is not available/)
  })

  it('an id that names nothing, or another plugin\'s registration, drops nothing', async () => {
    const registry = new ModCommandRegistry()
    const registrations = new ModRegistrations()
    const host: ModNounHost = {
      id: () => 's',
      cwd: () => '/w',
      registrations,
      commands: {
        register: (spec, plugin) => registry.register(spec, plugin, plugin).name,
        unregister: (name, plugin) => void registry.unregister(name, plugin),
        list: () => [],
        run: async () => ({}),
      },
    }
    registry.register({ name: 'hello', description: 'A' }, 'p', 'p')
    const id = registrations.landed('command', { name: 'hello', description: 'A' }, { plugin: 'p' })
    const dispose = (plugin: string, arg: unknown): Promise<unknown> =>
      serveNoun(
        { plugin, noun: 'command', method: REGISTRATION_DISPOSE_METHOD, args: [arg], context: {}, scope: undefined } as unknown as ModCall,
        undefined as never,
        host,
        () => {},
      )
    await expect(dispose('p', id + 1000)).resolves.toBeNull()
    await expect(dispose('p', undefined)).resolves.toBeNull()
    await expect(dispose('q', id)).resolves.toBeNull()
    expect(registry.has('hello')).toBe(true)
    await expect(dispose('p', id)).resolves.toBeNull()
    expect(registry.has('hello')).toBe(false)
    // Disposed twice: nothing left to take.
    await expect(dispose('p', id)).resolves.toBeNull()
  })
})

describe('$.command.register answers with dispose', () => {
  it('takes the command out of the roster; a spread does not copy it; no hook hears it', async () => {
    const { runtime, reports } = world({
      listener: `on('command.*', async ($, e, next) => { await $.ui.log('heard ' + next.event); return next(e) })`,
      p: logging(`(async () => {
        const registered = await $.command.register({ name: 'hello', description: 'Says hi.' })
        const before = (await $.command.list()).map(c => c.name)
        const shape = [Object.keys(registered), typeof registered.dispose, Object.keys({ ...registered })]
        const answered = await registered.dispose()
        const after = (await $.command.list()).map(c => c.name)
        await registered.dispose()
        return { before, shape, answered, after }
      })()`),
    })
    await runtime.ready
    await runtime.promptSubmit('hi')
    expect(reports.filter(line => line.startsWith('p: '))).toEqual([
      'p: {"before":["hello"],"shape":[["command"],"function",["command"]],"after":[]}',
    ])
    expect(reports.filter(line => line.startsWith('listener: '))).toEqual([
      'listener: heard command.register',
      'listener: heard command.list',
      'listener: heard command.list',
    ])
    expect(runtime.registeredCommand('hello')).toBeUndefined()
    expect(runtime.listRegisteredCommands()).toEqual([])
  })

  it('an old dispose drops nothing once the name has another spec; the same spec again keeps it', async () => {
    const { runtime, reports } = world({
      p: logging(`(async () => {
        const first = await $.command.register({ name: 'hello', description: 'first' })
        const second = await $.command.register({ name: 'hello', description: 'second' })
        await first.dispose()
        const kept = (await $.command.list()).map(c => c.description)
        const again = await $.command.register({ name: 'hello', description: 'second' })
        await second.dispose()
        const gone = (await $.command.list()).map(c => c.description)
        await again.dispose()
        return { kept, gone }
      })()`),
    })
    await runtime.ready
    await runtime.promptSubmit('hi')
    expect(reports).toEqual(['p: {"kept":["second"],"gone":[]}'])
  })

  it('waits for a register of the same name under way, then finds its own registration replaced', async () => {
    const { runtime, reports } = world({
      slow: `on('command.register', async ($, e, next) => {
        if (e.description === 'second') { await $.clock.sleep(40); await $.ui.log('second lands') }
        return next(e)
      })`,
      p: logging(`(async () => {
        const first = await $.command.register({ name: 'hello', description: 'first' })
        const second = $.command.register({ name: 'hello', description: 'second' })
        await first.dispose()
        await $.ui.log('disposed')
        await second
        return (await $.command.list()).map(c => c.description)
      })()`),
    })
    await runtime.ready
    await runtime.promptSubmit('hi')
    expect(reports).toEqual(['slow: second lands', 'p: disposed', 'p: ["second"]'])
  })

  it('a run under way ends as its hook answers, with the command already gone', async () => {
    const { runtime } = world({
      p: `
        let held
        on('session.start', async ($, e, next) => {
          held = await $.command.register({ name: 'last', description: 'Runs once.' })
          return next(e)
        })
        on('command.run', { command: 'last' }, async ($) => {
          await held.dispose()
          return { text: 'ran to its end, listed: ' + (await $.command.list()).length }
        })
      `,
    })
    await runtime.ready
    expect(runtime.registeredCommand('last')).toBeDefined()
    await expect(runtime.commandRun({ command: 'last', args: '' }, undefined)).resolves.toEqual({
      settled: true,
      result: { text: 'ran to its end, listed: 0' },
      unanswered: false,
    })
    expect(runtime.registeredCommand('last')).toBeUndefined()
  })
})

describe('$.tool.register and $.agent.register answer with dispose', () => {
  it('a tool leaves the session\'s list, and an old dispose drops nothing after another spec', async () => {
    const registry = new ModRegisteredTools(() => {})
    const { runtime, reports } = world(
      {
        listener: `on('tool.*', async ($, e, next) => { await $.ui.log('heard ' + next.event); return next(e) })`,
        weather: logging(`(async () => {
          const names = async () => (await $.tool.list()).map(t => t.name)
          const first = await $.tool.register({ name: 'weather', description: 'Weather.' })
          const shape = [Object.keys(first), typeof first.dispose, Object.keys({ ...first })]
          const second = await $.tool.register({ name: 'weather', description: 'Weather, hourly.' })
          await first.dispose()
          const kept = await names()
          await second.dispose()
          return { tool: first.tool, shape, kept, gone: await names() }
        })()`),
      },
      { tools: toolHostOver(registry) },
    )
    await runtime.ready
    await runtime.promptSubmit('hi')
    expect(reports.filter(line => line.startsWith('weather: '))).toEqual([
      'weather: {"tool":"mcp__weather__weather","shape":[["tool"],"function",["tool"]],"kept":["mcp__weather__weather"],"gone":[]}',
    ])
    expect(reports.filter(line => line.startsWith('listener: ') && !/tool\.(register|list)$/.test(line))).toEqual([])
    expect(registry.list()).toEqual([])
  })

  it('an agent type leaves the session, and an old dispose drops nothing after another spec', async () => {
    const registry = new ModRegisteredAgents(() => {})
    const agents: ModAgentHost = {
      register: (spec, plugin) => registry.register(spec, plugin),
      unregister: (name, plugin) => registry.unregister(name, plugin),
      forget: plugin => registry.forget(plugin),
      list: () => [],
      spawn: async () => ({ deny: 'unused' }),
      wait: async () => {
        throw new Error('unused')
      },
      call: async () => ({ deny: 'unused' }),
      limits: () => ({ concurrent: 1, depth: 1, isBackgroundEnabled: false }),
    }
    const listed: string[][] = []
    const { runtime, reports } = world(
      {
        lab: `
          let first
          on('session.start', async ($, e, next) => {
            first = await $.agent.register({ name: 'runner', description: 'Runs a spec', prompt: 'You run specs.' })
            return next(e)
          })
          on('prompt.submit', async ($, e, next) => {
            if (e.text === 'replace') await $.agent.register({ name: 'runner', description: 'Runs two specs', prompt: 'You run specs.' })
            await first.dispose()
            await $.ui.log(JSON.stringify([first.agent, Object.keys(first)]))
            return next(e)
          })
        `,
      },
      { agents },
    )
    await runtime.ready
    listed.push(registry.list().map(agent => agent.description))
    await runtime.promptSubmit('replace')
    listed.push(registry.list().map(agent => agent.description))
    expect(listed).toEqual([['Runs a spec'], ['Runs two specs']])
    expect(reports).toEqual(['lab: ["lab:runner",["agent"]]'])
  })

  it('an agent type registered once is taken out by its dispose', async () => {
    const registry = new ModRegisteredAgents(() => {})
    const agents: ModAgentHost = {
      register: (spec, plugin) => registry.register(spec, plugin),
      unregister: (name, plugin) => registry.unregister(name, plugin),
      forget: plugin => registry.forget(plugin),
      list: () => [],
      spawn: async () => ({ deny: 'unused' }),
      wait: async () => {
        throw new Error('unused')
      },
      call: async () => ({ deny: 'unused' }),
      limits: () => ({ concurrent: 1, depth: 1, isBackgroundEnabled: false }),
    }
    const { runtime } = world(
      {
        lab: `
          on('prompt.submit', async ($, e, next) => {
            const registered = await $.agent.register({ name: 'runner', description: 'Runs a spec', prompt: 'You run specs.' })
            await $.ui.log('registered')
            await registered.dispose()
            return next(e)
          })
        `,
      },
      { agents },
    )
    await runtime.ready
    await runtime.promptSubmit('hi')
    expect(registry.list()).toEqual([])
  })
})

describe('a tool call under way when its registration is disposed', () => {
  it('finishes with its hook\'s answer, and the tool is gone afterwards', async () => {
    const registry = new ModRegisteredTools(() => {})
    const { runtime } = world(
      {
        weather: `
          let held
          on('session.start', async ($, e, next) => {
            held = await $.tool.register({ name: 'weather', description: 'Weather.' })
            return next(e)
          })
          on('tool.call', { tool: 'mcp__weather__weather' }, async ($, e) => {
            await held.dispose()
            return { result: { listed: (await $.tool.list()).length } }
          })
        `,
      },
      { tools: toolHostOver(registry) },
    )
    await runtime.ready
    expect(registry.list().map(tool => tool.name)).toEqual(['mcp__weather__weather'])
    let coreRan = 0
    const settlement = await runtime.toolCall({ tool: 'mcp__weather__weather', tool_use_id: 'tu-1' }, async () => {
      coreRan += 1
      return { ref: 1, result: 'core' }
    })
    expect(settlement).toMatchObject({ settled: true, result: { result: { listed: 0 } } })
    expect(coreRan).toBe(0)
    expect(registry.list()).toEqual([])
  })
})

describe('a command\'s aliases and flags in a session', () => {
  const greeter = `
    on('session.start', async ($, e, next) => {
      await $.command.register({ name: 'hello', description: 'Says hi.', aliases: ['hi'] })
      await $.command.register({ name: 'secret', description: 'Unlisted.', isHidden: true })
      await $.command.register({ name: 'tui', description: 'Draws a screen.', isTerminalOnly: true, immediate: true })
      await $.command.register({ name: 'anywhere', description: 'Needs no folder.', isWorkspaceFree: true })
      return next(e)
    })
    on('command.run', ($, e) => ({ text: e.command + '(' + e.args + ')' }))
  `

  it('an alias runs the command, and command.run carries the registered name', async () => {
    const { runtime } = world({ greeter })
    await runtime.ready
    expect(runtime.registeredCommand('hi')).toMatchObject({ name: 'hello', aliases: ['hi'] })
    await expect(runtime.commandRun({ command: 'hi', args: 'max' }, undefined)).resolves.toMatchObject({
      settled: true,
      result: { text: 'hello(max)' },
    })
  })

  it('a hidden command is out of the picker, the help and $.command.list, and runs when typed', async () => {
    const { runtime, reports } = world({ greeter: greeter + logging('$.command.list().then(list => list.map(c => c.name))') })
    await runtime.ready
    const listed = runtime.listRegisteredCommands()
    expect(listed.find(command => command.name === 'secret')).toMatchObject({ isHidden: true })
    const summaries = buildSlashCommandSummaries({ isNexusHost: true, commands: [], modCommands: listed })
    expect(summaries.find(entry => entry.name === 'secret')).toMatchObject({ kind: 'mod', hidden: true })
    expect(summaries.find(entry => entry.name === 'hello')).not.toHaveProperty('hidden')
    await runtime.promptSubmit('hi')
    expect(reports).toEqual(['greeter: ["hello","anywhere"]'])
    await expect(runtime.commandRun({ command: 'secret', args: '' }, undefined)).resolves.toMatchObject({
      settled: true,
      result: { text: 'secret()' },
    })
  })

  it('a terminal-only command is not listed, never immediate, and refused to $.command.run', async () => {
    const { runtime, reports } = world({
      greeter: greeter + logging('$.command.list().then(list => list.map(c => c.name))'),
      caller: logging(`$.command.run({ command: 'tui' })`),
    })
    await runtime.ready
    // Its name stays reserved: the picker shows neither it nor a skill of that name.
    const skill = {
      type: 'prompt',
      name: 'tui',
      description: 'A skill also named tui',
      content: 'body',
      path: '/skills/tui/SKILL.md',
      loadedFrom: 'skills',
      source: 'project',
    } as ChromiumPromptCommand
    const summaries = buildSlashCommandSummaries({
      isNexusHost: true,
      commands: [skill],
      modCommands: runtime.listRegisteredCommands(),
    })
    expect(summaries.filter(entry => entry.name === 'tui')).toEqual([])
    expect(runtime.registeredCommand('tui')).toMatchObject({ isTerminalOnly: true })
    expect(runtime.isImmediateCommand('tui')).toBe(false)
    await runtime.promptSubmit('hi')
    expect(reports.sort()).toEqual([
      'caller: ERR NotSupportedError: $.command.run: /tui needs a terminal, which this session does not have',
      'greeter: ["hello","anywhere"]',
    ])
  })

  it('isWorkspaceFree is accepted and changes nothing', async () => {
    const { runtime } = world({ greeter })
    await runtime.ready
    expect(runtime.listRegisteredCommands().find(command => command.name === 'anywhere')).toEqual({
      name: 'anywhere',
      description: 'Needs no folder.',
      isWorkspaceFree: true,
      plugin: 'greeter',
    })
    await expect(runtime.commandRun({ command: 'anywhere', args: '' }, undefined)).resolves.toMatchObject({
      result: { text: 'anywhere()' },
    })
  })
})
