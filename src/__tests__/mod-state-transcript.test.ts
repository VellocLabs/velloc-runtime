/**
 * `$.state` values kept with the conversation, and the engine's own values
 * (F-25): a `lasts: "transcript"` value joins the transcript as a `state:kept`
 * row, comes back (ahead of `session.start`) in a runtime opened over the rows
 * a fork or a resume holds, is put back by a rewind, survives a compaction, is
 * gone after a clear and stops coming back after a plain write; the engine's
 * values read, redraw their readers, and are told to the hooks naming them.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { ModRuntime, type ModModuleRef, type ModWorkerHandle } from '../mods/ModRuntime'
import { installModWorkerHost } from '../mods/ModWorkerHost'
import { KEPT_ROW_NAME, KEPT_VALUE_MAX_CHARS, keptSetsOf, type ModKeptSet } from '../mods/modKeptState'
import { ModEngineState, type ModEngineStateHost } from '../mods/modEngineState'
import { ModStateStore } from '../mods/modState'
import type { ModUses } from '../mods/modScan'
import type { ModUiEvent } from '../mods/modUi'
import { keptStateRows } from '../engine/keptStateRows'
import type { RuntimeConfig } from '../runtime/interfaces/RuntimeConfig'
import { pluginScopeOf, pluginsOf, rulesOf } from '../browser/runtime/modEngineFacts'

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

async function until(check: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting')
    await sleep(5)
  }
}

let uniqueLoad = 0
const open: MessagePort[] = []
const runtimes: ModRuntime[] = []
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.dispose()
  for (const port of open.splice(0)) port.close()
})

type WorldOptions = {
  keptState?: readonly ModKeptSet[]
  engineState?: ModEngineStateHost
  uses?: Record<string, ModUses>
  stateStore?: ModStateStore
}

function world(modules: Record<string, string>, options: WorldOptions = {}) {
  const reports: string[] = []
  const ui: ModUiEvent[] = []
  const refs: ModModuleRef[] = Object.keys(modules).map(plugin => ({ plugin, path: `/plugins/${plugin}/hooks/register.js` }))
  const runtime = new ModRuntime({
    modules: refs,
    readModule: async path => `export function register(on) {\n${modules[path.split('/')[2]!]}\n}\n// load ${++uniqueLoad}`,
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
    ...(options.uses ? { scan: async (ref: ModModuleRef) => options.uses![ref.plugin]! } : {}),
    session: { id: () => 'sess-kept', cwd: () => '/work/project' },
    report: line => reports.push(line),
    onUiChanged: event => ui.push(event),
    ...(options.keptState ? { keptState: options.keptState } : {}),
    ...(options.engineState ? { engineState: options.engineState } : {}),
    ...(options.stateStore ? { stateStore: options.stateStore } : {}),
  })
  runtimes.push(runtime)
  return { runtime, reports, ui }
}

const LIST = { plugin: 'todo', key: 'list' }

/** `turn.start` with text `v` writes `v` kept; `plain:v` writes `v` without `lasts`. */
const WRITER = `
  on('turn.start', async ($, e, next) => {
    if (e.text.startsWith('plain:')) await $.state.set({ plugin: 'todo', key: 'list' }, e.text.slice(6))
    else await $.state.set({ plugin: 'todo', key: 'list' }, e.text, { lasts: 'transcript' })
    return next(e)
  })
  on('session.start', async ($, e, next) => {
    const held = await $.state.get({ plugin: 'todo', key: 'list' })
    await $.ui.log('start ' + JSON.stringify(held.value) + ' v' + held.version)
    return next(e)
  })
  on('state.set', { plugin: 'todo', key: 'list' }, async ($, e, next) => {
    await $.ui.log('set ' + JSON.stringify(e.value) + ' by ' + next.origin.plugin + (e.lasts ? ' kept' : ''))
    return next(e)
  })
`

let rowId = 0
/** The rows a turn's end appends for `sets`, as the transcript holds them. */
function rowsFor(sets: readonly ModKeptSet[]): unknown[] {
  return sets.map(set => ({
    type: 'system',
    subtype: 'informational',
    uuid: `kept-${++rowId}`,
    message: '',
    modName: KEPT_ROW_NAME,
    modData: set,
  }))
}

const prompt = (text: string) => ({ type: 'user', uuid: `p-${++rowId}`, message: { role: 'user', content: text } })

async function turn(runtime: ModRuntime, text: string): Promise<unknown[]> {
  await runtime.turnStart({ text, turnId: `t-${++rowId}` })
  return [prompt(text), ...rowsFor(runtime.keptStateRows())]
}

describe('lasts: "transcript"', () => {
  it('joins once per turn as a text-less state:kept row; the last write decides', async () => {
    const { runtime, reports } = world({ todo: WRITER })
    await runtime.ready
    await runtime.turnStart({ text: 'a', turnId: 't1' })
    expect(reports, JSON.stringify(reports)).toContain('todo: set "a" by todo kept')
    expect(runtime.keptStateRows()).toEqual([{ plugin: 'todo', values: [{ key: 'list', value: 'a' }] }])
    // Nothing changed since it joined: nothing joins.
    expect(runtime.keptStateRows()).toEqual([])
    // A plain write stops it coming back: the set joins empty.
    await runtime.turnStart({ text: 'plain:b', turnId: 't2' })
    expect(runtime.keptStateRows()).toEqual([{ plugin: 'todo', values: [] }])
    expect(runtime.state.get(LIST).value).toBe('b')
  })

  it('the engine makes the row: a notice with no text, named state:kept, the set as its data', () => {
    const config = { createUUID: () => 'row-1', createTimestamp: () => '2026-12-05T00:00:00.000Z' } as unknown as RuntimeConfig
    const [row] = keptStateRows(config, [{ plugin: 'todo', values: [{ key: 'list', value: [1] }] }])
    expect(row).toMatchObject({
      type: 'system',
      message: '',
      uuid: 'row-1',
      modName: 'state:kept',
      modData: { plugin: 'todo', values: [{ key: 'list', value: [1] }] },
    })
    expect(keptSetsOf([row])).toEqual([{ plugin: 'todo', values: [{ key: 'list', value: [1] }] }])
  })

  it('a resume and a fork bring it back ahead of session.start, raised by the engine at a new version', async () => {
    const first = world({ todo: WRITER })
    await first.runtime.ready
    const rows = [...(await turn(first.runtime, 'one')), ...(await turn(first.runtime, 'two'))]
    const forkCut = rows.slice(0, 2)

    // A resume: a runtime opened over the whole conversation.
    const resumed = world({ todo: WRITER }, { keptState: keptSetsOf(rows) })
    await resumed.runtime.ready
    expect(resumed.reports.filter(line => line.startsWith('todo: '))).toEqual([
      'todo: set "two" by engine kept',
      'todo: start "two" v1',
    ])
    // Brought back, it has joined already: nothing joins at the next turn's end.
    expect(resumed.runtime.keptStateRows()).toEqual([])

    // A fork at the first turn: the copy holds the rows up to the cut.
    const forked = world({ todo: WRITER }, { keptState: keptSetsOf(forkCut) })
    await forked.runtime.ready
    expect(forked.reports).toContain('todo: start "one" v1')
  })

  it('a rewind puts back what stood at that point; nothing beyond it stays kept', async () => {
    const { runtime, reports } = world({ todo: WRITER })
    await runtime.ready
    const one = await turn(runtime, 'one')
    const two = await turn(runtime, 'two')
    expect(runtime.state.get(LIST).value).toBe('two')
    await runtime.keptStateReset(one)
    expect(runtime.state.get(LIST)).toMatchObject({ value: 'one' })
    expect(reports).toContain('todo: set "one" by engine kept')
    // The rewound conversation holds "one": nothing new joins.
    expect(runtime.keptStateRows()).toEqual([])
    expect(keptSetsOf([...one, ...two])).toEqual([{ plugin: 'todo', values: [{ key: 'list', value: 'two' }] }])
  })

  it('a compaction carries it: the boundary and summary after the row leave it standing', async () => {
    const first = world({ todo: WRITER })
    await first.runtime.ready
    const rows = [
      ...(await turn(first.runtime, 'kept')),
      { type: 'system', subtype: 'compact_boundary', uuid: 'fold', message: 'Conversation compacted' },
      { type: 'user', uuid: 'summary', isCompactSummary: true, message: { role: 'user', content: 'summary' } },
      prompt('after'),
    ]
    const resumed = world({ todo: WRITER }, { keptState: keptSetsOf(rows) })
    await resumed.runtime.ready
    expect(resumed.reports).toContain('todo: start "kept" v1')
  })

  it('a clear starts without it: nothing stays kept, and the new conversation brings nothing back', async () => {
    const { runtime } = world({ todo: WRITER })
    await runtime.ready
    await turn(runtime, 'one')
    await runtime.keptStateReset([])
    expect(runtime.keptStateRows()).toEqual([])
    const after = await turn(runtime, 'plain:loose')
    expect(keptSetsOf(after)).toEqual([])
    const reopened = world({ todo: WRITER }, { keptState: keptSetsOf(after) })
    await reopened.runtime.ready
    expect(reopened.reports).toContain('todo: start undefined v0')
  })

  it('stops coming back after a later plain write', async () => {
    const first = world({ todo: WRITER })
    await first.runtime.ready
    const rows = [...(await turn(first.runtime, 'one')), ...(await turn(first.runtime, 'plain:two'))]
    expect(keptSetsOf(rows)).toEqual([{ plugin: 'todo', values: [] }])
    const resumed = world({ todo: WRITER }, { keptState: keptSetsOf(rows) })
    await resumed.runtime.ready
    expect(resumed.reports).toContain('todo: start undefined v0')
  })

  it('a kept set of a plugin with no module loaded is left alone: nothing joins for it, and its rows stay', async () => {
    const store = new ModStateStore()
    const { ModDispatcher } = await import('../mods/ModDispatcher')
    const { restoreKeptSets } = await import('../mods/modStateRaises')
    await restoreKeptSets(
      { dispatcher: new ModDispatcher(), store, report: () => {}, isLoaded: () => false },
      [{ plugin: 'todo', values: [{ key: 'list', value: 'kept' }] }],
    )
    expect(store.get(LIST).value).toBeUndefined()
    expect(store.takeKeptChanges()).toEqual([])
  })

  it("the owner's hook may rewrite, unkeep or deny the value coming back", async () => {
    const sets: ModKeptSet[] = [{ plugin: 'todo', values: [{ key: 'a', value: 1 }, { key: 'b', value: 2 }, { key: 'c', value: 3 }] }]
    const { runtime } = world(
      {
        todo: `
          on('state.set', { plugin: 'todo', key: 'a' }, ($, e, next) => next({ ...e, value: 10 }))
          on('state.set', { plugin: 'todo', key: 'b' }, ($, e, next) => { const { lasts, ...rest } = e; return next(rest) })
          on('state.set', { plugin: 'todo', key: 'c' }, () => ({ deny: 'stale' }))
        `,
      },
      { keptState: sets },
    )
    await runtime.ready
    expect(runtime.state.get({ plugin: 'todo', key: 'a' }).value).toBe(10)
    expect(runtime.state.get({ plugin: 'todo', key: 'b' }).value).toBe(2)
    expect(runtime.state.get({ plugin: 'todo', key: 'c' }).value).toBeUndefined()
    // "a" landed rewritten and kept; "b" landed and is no longer kept.
    expect(runtime.keptStateRows()).toEqual([{ plugin: 'todo', values: [{ key: 'a', value: 10 }] }])
  })

  it('refuses a lasts the module does not spell as a literal, a wrong lasts, and one past the size limit', async () => {
    const uses = (kept: Array<{ plugin: string; key: string }>): ModUses => ({
      events: ['turn.start'],
      calls: ['state.set', 'ui.log'],
      state: { reads: [], writes: [LIST], ...(kept.length > 0 ? { kept } : {}) },
    })
    const TRY = `
      on('turn.start', async ($, e, next) => {
        const options = e.text === 'big' ? { lasts: 'transcript' } : { lasts: e.text }
        const value = e.text === 'big' ? 'x'.repeat(${KEPT_VALUE_MAX_CHARS + 1}) : 1
        await $.state.set({ plugin: $.plugin.name, key: 'list' }, value, options).then(
          () => $.ui.log('written'),
          err => $.ui.log(err.name + ': ' + err.message),
        )
        return next(e)
      })
    `
    const { runtime, reports } = world({ todo: TRY, other: TRY }, { uses: { todo: uses([LIST]), other: uses([]) } })
    await runtime.ready
    await runtime.turnStart({ text: 'transcript', turnId: 't1' })
    expect(reports).toContain('todo: written')
    expect(reports.some(line => line.startsWith('other: TypeError: $.state.set: lasts must be written as a literal'))).toBe(true)
    await runtime.turnStart({ text: 'forever', turnId: 't2' })
    expect(reports).toContain('todo: TypeError: $.state.set: lasts must be "transcript"')
    await runtime.turnStart({ text: 'big', turnId: 't3' })
    expect(reports.some(line => line.startsWith('todo: RangeError: $.state.set: a kept value holds at most'))).toBe(true)
  })
})

function engineHost(values: Record<string, unknown>) {
  const listeners = new Set<() => void>()
  const host: ModEngineStateHost = {
    read: key => values[key],
    watch: listener => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
  return {
    values,
    host,
    fire: () => {
      for (const listener of [...listeners]) listener()
    },
  }
}

const BAND_PROPS = {
  hasSurvey: false,
  isWorking: false,
  maxRows: 6,
  bodyColumns: 80,
  scroll: { offset: 0, bodyRows: 6 },
  view: {},
}

describe('the engine\'s own values', () => {
  it('versions move only when a value changes, and a value the host does not serve reads undefined', () => {
    const fake = engineHost({ mode: 'default' })
    const moved: string[] = []
    const engine = new ModEngineState(fake.host, key => moved.push(key))
    expect(engine.get('mode')).toEqual({ value: 'default', version: 0 })
    expect(engine.get('focus')).toEqual({ value: undefined, version: 0 })
    fake.fire()
    expect(moved).toEqual([])
    fake.values.mode = 'plan'
    fake.fire()
    expect(moved).toEqual(['mode'])
    expect(engine.get('mode')).toEqual({ value: 'plan', version: 1 })
  })

  it('reads one, redraws a drawing that read it, tells the hook naming it, and refuses a write', async () => {
    const fake = engineHost({ mode: 'default' })
    const { runtime, reports, ui } = world(
      {
        watcher: `
          on('ui.render', { component: 'AbovePrompt' }, async ($, e) => {
            const { value } = await $.state.get({ plugin: 'engine', key: 'mode' })
            const { Text } = $.ui.resolve(e)
            return Text({ children: ['mode ' + value] })
          })
          on('state.set', { plugin: 'engine', key: 'mode' }, async ($, e, next) => {
            await $.ui.log('heard mode ' + e.previous + ' -> ' + e.value + ' by ' + next.origin.plugin)
            return next(e)
          })
          on('state.set', { plugin: 'engine' }, async ($, e, next) => {
            await $.ui.log('no key named, heard ' + e.key)
            return next(e)
          })
          on('state.set', async ($, e, next) => {
            await $.ui.log('no matcher, heard ' + e.plugin)
            return next(e)
          })
          on('turn.start', async ($, e, next) => {
            await $.state.set({ plugin: 'engine', key: 'mode' }, 'x').then(() => $.ui.log('wrote'), err => $.ui.log(err.name))
            return next(e)
          })
        `,
      },
      { engineState: fake.host },
    )
    await runtime.ready
    await runtime.render({ component: 'AbovePrompt', requestId: 'band', props: BAND_PROPS })
    ui.length = 0
    fake.values.mode = 'plan'
    fake.fire()
    await until(() => reports.some(line => line.includes('heard mode')))
    expect(reports).toContain('watcher: heard mode undefined -> plan by engine')
    expect(reports.some(line => line.includes('no key named') || line.includes('no matcher'))).toBe(false)
    expect(ui.some(event => event.kind === 'stale')).toBe(true)
    fake.values.mode = 'acceptEdits'
    fake.fire()
    await until(() => reports.some(line => line.includes('-> acceptEdits')))
    expect(reports).toContain('watcher: heard mode plan -> acceptEdits by engine')
    await runtime.turnStart({ text: 'go', turnId: 't1' })
    expect(reports).toContain('watcher: NotAllowedError')
  })

  it('a mod refused the state.get is not told', async () => {
    const fake = engineHost({ mode: 'default' })
    const { runtime, reports } = world(
      {
        guard: `
          on('state.get', { plugin: 'engine', key: 'mode' }, ($, e, next) =>
            next.origin.plugin === 'spy' ? { deny: 'not yours' } : next(e))
        `,
        spy: `
          on('state.set', { plugin: 'engine', key: 'mode' }, async ($, e, next) => {
            await $.ui.log('spy heard ' + e.value)
            return next(e)
          })
        `,
        friend: `
          on('state.set', { plugin: 'engine', key: 'mode' }, async ($, e, next) => {
            await $.ui.log('friend heard ' + e.value)
            return next(e)
          })
        `,
      },
      { engineState: fake.host },
    )
    await runtime.ready
    fake.values.mode = 'plan'
    fake.fire()
    await until(() => reports.includes('friend: friend heard plan'))
    await sleep(50)
    expect(reports.some(line => line.startsWith('spy: spy heard'))).toBe(false)
  })

  it('where the session serves no engine values, each reads undefined at version 0', async () => {
    const { runtime, reports } = world({
      reader: `
        on('session.start', async ($, e, next) => {
          for (const key of ['mode', 'rules', 'servers', 'focus', 'plugins']) {
            const read = await $.state.get({ plugin: 'engine', key })
            await $.ui.log(key + ' ' + String(read.value) + ' v' + read.version)
          }
          return next(e)
        })
      `,
    })
    await runtime.ready
    expect(reports.filter(line => line.startsWith('reader: '))).toEqual([
      'reader: mode undefined v0',
      'reader: rules undefined v0',
      'reader: servers undefined v0',
      'reader: focus undefined v0',
      'reader: plugins undefined v0',
    ])
  })

  it('the host facts: rules with their sources, plugin scopes and failed modules', () => {
    expect(
      rulesOf({
        mode: 'default',
        allowRuleBook: { userSettings: ['Bash(npm test)'] },
        denyRuleBook: { projectSettings: ['Read(.env)'] },
        extraWorkspaceRoots: new Map([['/extra', { path: '/extra', source: 'session' }]]),
        ruleLists: { allow: ['Bash(npm test)', 'Bash(git status)'], deny: [], ask: [] },
      } as never),
    ).toEqual({
      rules: [
        { behavior: 'allow', rule: 'Bash(npm test)', source: 'userSettings' },
        { behavior: 'deny', rule: 'Read(.env)', source: 'projectSettings' },
        { behavior: 'allow', rule: 'Bash(git status)', source: 'session' },
      ],
      directories: [{ path: '/extra', source: 'session' }],
    })
    expect(['user:/h', 'project:/p', 'marketplace:x', 'dev:/d', undefined].map(pluginScopeOf)).toEqual([
      'user',
      'project',
      'user',
      'session',
      'builtin',
    ])
    expect(
      pluginsOf({
        plugins: () => [{ name: 'notes', source: 'user:/h' }],
        statuses: () => [
          { plugin: 'notes', state: 'failed' },
          { plugin: 'clock', state: 'loaded' },
        ],
      }),
    ).toEqual([
      { name: 'notes', scope: 'user', state: 'failed' },
      { name: 'clock', scope: 'builtin', state: 'enabled' },
    ])
  })
})
