/**
 * A plugin's own `ui.render` sites (F-25): a component another hook draws with
 * `$.ui.render` — drawn by its owner, wrapped by a second plugin, an empty Box
 * with no hook — and a row a plugin names in its own `$.session.append`, drawn
 * at the address its name spells, its text's first line, dim, beneath. The
 * scan reads the names as literals, and a module that does not is refused.
 */
import { afterEach, describe, expect, it } from 'vitest'
import type * as TS from 'typescript'
import { loadTypeScript } from '../mods/modCompiler'
import { ModRuntime, type ModModuleRef, type ModWorkerHandle } from '../mods/ModRuntime'
import { installModWorkerHost } from '../mods/ModWorkerHost'
import type { ModNounHost } from '../mods/modNouns'
import { scanModuleUses, unreadNamesProblem, declaredUsesOf } from '../mods/modScan'
import {
  holdPropElements,
  placeHeldElements,
  rowDataProblem,
  rowFallbackTree,
  rowNameProblem,
} from '../mods/modPluginSites'
import { describeAppendRow, applyAppendRewrite, type StoredRow } from '../mods/sessionAppendEvent'
import type { ModConversationHost, SessionAppendArgs } from '../mods/sessionNouns'

let tsModule: typeof TS | undefined
const ts = async (): Promise<typeof TS> => (tsModule ??= await loadTypeScript())

let uniq = 0
const open: MessagePort[] = []
const runtimes: ModRuntime[] = []
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.dispose()
  for (const port of open.splice(0)) port.close()
})

function world(
  modules: Record<string, string>,
  options: { host?: Partial<ModNounHost>; scanned?: typeof TS } = {},
) {
  const reports: string[] = []
  const refs: ModModuleRef[] = Object.keys(modules).map(plugin => ({ plugin, path: `/plugins/${plugin}/hooks/register.js` }))
  const source = (path: string): string => `export function register(on) {\n${modules[path.split('/')[2]!]}\n}`
  const runtime = new ModRuntime({
    modules: refs,
    readModule: async path => `${source(path)}\n// load ${++uniq}`,
    ...(options.scanned
      ? { scan: async (ref: ModModuleRef, text: string) => scanModuleUses(options.scanned!, [{ path: ref.path, text }]) }
      : {}),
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
    session: { id: () => 'sess-components', cwd: () => '/work/project', ...options.host },
    report: line => reports.push(line),
  })
  runtimes.push(runtime)
  return { runtime, reports }
}

const BAND_PROPS = {
  hasSurvey: false,
  isWorking: false,
  maxRows: 6,
  bodyColumns: 80,
  scroll: { offset: 0, bodyRows: 6 },
  view: {},
}

/** The strings a tree holds, in order. */
function textsOf(node: unknown): string[] {
  if (typeof node === 'string') return [node]
  if (!node || typeof node !== 'object') return []
  const children = (node as { children?: unknown[] }).children
  return Array.isArray(children) ? children.flatMap(textsOf) : []
}

/** A band drawn by `host`, which places the `notes` card it asks for. */
const HOST = `
  on('ui.render', { component: 'AbovePrompt' }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const card = await $.ui.render({ plugin: 'notes', component: 'card', props: { title: 'Plan', body: Text({ children: ['from host'] }) } })
    return Box({ children: [card] })
  })
`
const NOTES = `
  on('ui.render', { plugin: 'notes', component: 'card' }, ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    return Box({ children: [Text({ children: ['card ' + e.props.title + ' ' + e.requestId] }), e.props.body] })
  })
`
const DECO = `
  on('ui.render', { plugin: 'notes', component: 'card' }, async ($, e, next) => {
    const { Box } = $.ui.resolve(e)
    return Box({ children: ['[', await next(e), ']'] })
  })
`

describe('$.ui.render — a plugin component', () => {
  it('is drawn by its owner and placed in the caller\'s tree, the caller\'s element from props in place', async () => {
    const { runtime } = world({ host: HOST, notes: NOTES })
    await runtime.ready
    const drawn = await runtime.render({ component: 'AbovePrompt', requestId: 'band', props: BAND_PROPS })
    expect(drawn.kind).toBe('tree')
    expect(textsOf((drawn as { tree: unknown }).tree)).toEqual(['card Plan band', 'from host'])
  })

  it('is wrapped by a second plugin naming it, the owner\'s hook beneath', async () => {
    const { runtime } = world({ notes: NOTES, deco: DECO, host: HOST })
    await runtime.ready
    const drawn = await runtime.render({ component: 'AbovePrompt', requestId: 'band', props: BAND_PROPS })
    expect(textsOf((drawn as { tree: unknown }).tree)).toEqual(['[', 'card Plan band', 'from host', ']'])
  })

  it('resolves to an empty Box where no hook draws it, and a hook not naming plugin never hears it', async () => {
    const { runtime } = world({
      host: HOST,
      stray: `on('ui.render', { component: 'card' }, ($, e) => $.ui.resolve(e).Text({ children: ['stray'] }))`,
    })
    await runtime.ready
    const drawn = await runtime.render({ component: 'AbovePrompt', requestId: 'band', props: BAND_PROPS })
    expect((drawn as { tree: unknown }).tree).toMatchObject({ type: 'Box', children: [{ type: 'Box', children: [] }] })
  })

  it('refuses a hook that places an element from props twice: the card is drawn empty', async () => {
    const { runtime, reports } = world({
      host: HOST,
      notes: `on('ui.render', { plugin: 'notes', component: 'card' }, ($, e) => $.ui.resolve(e).Box({ children: [e.props.body, e.props.body] }))`,
    })
    await runtime.ready
    const drawn = await runtime.render({ component: 'AbovePrompt', requestId: 'band', props: BAND_PROPS })
    expect(textsOf((drawn as { tree: unknown }).tree)).toEqual([])
    expect(reports.some(line => line.includes('notes: ui.render (notes.card) refused: it places an element from props twice'))).toBe(true)
  })

  it('drops the trees an overtaken drawing asked for, once it settles', async () => {
    const { runtime } = world({
      notes: NOTES,
      host: `
        let asks = 0
        on('ui.render', { component: 'AbovePrompt' }, async ($, e) => {
          const { Box, Text } = $.ui.resolve(e)
          if (++asks === 1) await new Promise(resolve => setTimeout(resolve, 50))
          const card = await $.ui.render({ plugin: 'notes', component: 'card', props: { title: 'T' + asks, body: Text({ children: ['b'] }) } })
          return Box({ children: [card] })
        })
      `,
    })
    await runtime.ready
    const first = runtime.render({ component: 'AbovePrompt', requestId: 'band', props: BAND_PROPS })
    const second = await runtime.render({ component: 'AbovePrompt', requestId: 'band', props: BAND_PROPS })
    expect(second.kind).toBe('tree')
    expect(await first).toEqual({ kind: 'engine' })
    const held = (runtime as unknown as { componentTrees: Map<string, unknown[]> }).componentTrees
    expect(held.size).toBe(0)
  })

  it('rejects outside a ui.render hook', async () => {
    const { runtime, reports } = world({
      host: `on('prompt.submit', async ($, e, next) => {
        try { await $.ui.render({ plugin: 'notes', component: 'card', props: {} }) } catch (error) { await $.ui.log('refused: ' + error.name) }
        return next(e)
      })`,
    })
    await runtime.ready
    await runtime.promptSubmit('go')
    expect(reports).toContain('host: refused: InvalidStateError')
  })
})

describe('the scan — names written as literals', () => {
  it('reads append names and render sites, and lists a name it cannot read', async () => {
    const uses = scanModuleUses(await ts(), [
      {
        path: '/p/hooks/register.ts',
        text: `export function register(on) {
          on('prompt.submit', async ($, e, next) => {
            await $.session.append({ message: { type: 'system', name: 'notes.recap', content: [] } })
            await $.ui.render({ plugin: 'notes', component: 'card', props: {} })
            const name = 'notes.' + e.text
            await $.session.append({ message: { type: 'system', name, content: [] } })
            return next(e)
          })
        }`,
      },
    ])
    expect(uses.named).toEqual({
      appends: ['notes.recap'],
      renders: [{ plugin: 'notes', component: 'card' }],
      unread: ['session.append'],
    })
    expect(declaredUsesOf(uses)).not.toHaveProperty('named')
    expect(unreadNamesProblem(uses)).toContain('not written as a string literal')
  })

  it('refuses at admission a module whose $.ui.render names its component with a variable', async () => {
    const { runtime, reports } = world(
      {
        host: `on('ui.render', { component: 'AbovePrompt' }, async ($, e) => {
          const component = 'card'
          return $.ui.render({ plugin: 'notes', component, props: {} })
        })`,
      },
      { scanned: await ts() },
    )
    await runtime.ready
    expect(reports.some(line => line.includes('$.ui.render gives plugin or component that is not written as a string literal'))).toBe(true)
    expect(runtime.renderSites()).toEqual([])
  })
})

describe('$.session.append — a named row', () => {
  function engineHalf() {
    let runtime!: ModRuntime
    const stored: StoredRow[] = []
    const conversation: ModConversationHost = {
      compact: async () => ({ skip: 'none here' }),
      send: async () => ({ isDelivered: false, reason: 'none here' }),
      append: async (args: SessionAppendArgs, raise) => {
        const { name, data } = args.message
        const row: StoredRow = {
          type: 'system',
          uuid: `r${stored.length + 1}`,
          message: String(args.message.content[0]?.text ?? ''),
          ...(name !== undefined ? { modName: name } : {}),
          ...(data !== undefined ? { modData: data } : {}),
        }
        const outcome = await runtime.appendNote(row, raise)
        if ('deny' in outcome) return { deny: outcome.deny }
        stored.push(outcome.row)
        const described = describeAppendRow(outcome.row)!
        return { message: described.message, uuid: described.uuid }
      },
      load: async () => ({ skip: 'none here' }),
    }
    return { conversation, stored, bind: (r: ModRuntime) => (runtime = r) }
  }

  it('stores the name and data; a name under another plugin, or one the module does not spell, is refused', async () => {
    const half = engineHalf()
    const { runtime, reports } = world(
      {
        notes: `on('prompt.submit', async ($, e, next) => {
          const kept = await $.session.append({ message: { type: 'system', name: 'notes.recap', content: [{ type: 'text', text: 'Recap\\nmore' }], data: { n: 2 } } })
          await $.ui.log('kept ' + JSON.stringify(kept))
          for (const args of [
            { message: { type: 'system', name: 'other.recap', content: [] } },
            { message: { type: 'system', name: 'notes.' + 'later', content: [] } },
          ]) {
            try { await $.session.append(args) } catch (error) { await $.ui.log('refused: ' + error.message) }
          }
          return next(e)
        })`,
      },
      { host: { conversation: half.conversation }, scanned: await ts() },
    )
    half.bind(runtime)
    await runtime.ready
    await runtime.promptSubmit('go')
    expect(half.stored).toEqual([{ type: 'system', uuid: 'r1', message: 'Recap\nmore', modName: 'notes.recap', modData: { n: 2 } }])
    expect(reports.find(line => line.startsWith('notes: kept'))).toContain('"name":"notes.recap","content":[{"type":"text","text":"Recap\\nmore"}],"data":{"n":2}')
    expect(reports).toContain('notes: refused: $.session.append: message.name "other.recap" is not under notes')
    expect(reports).toContain('notes: refused: $.session.append: message.name "notes.later" is not written as a string literal at a call of this module')
  })

  it('is drawn by its plugin\'s hook, wrapped by another naming the plugin, and falls back to the dim first line', async () => {
    const { runtime } = world({
      notes: `on('ui.render', { plugin: 'notes', component: 'recap' }, ($, e) =>
        $.ui.resolve(e).Text({ children: ['RECAP ' + e.props.text.length + ' ' + e.props.data.n + ' ' + e.requestId] }))`,
      deco: `on('ui.render', { plugin: 'notes' }, async ($, e, next) => $.ui.resolve(e).Box({ children: ['>', await next(e)] }))`,
    })
    await runtime.ready
    const drawn = await runtime.renderRow({ uuid: 'u1', name: 'notes.recap', text: 'Recap\nmore', data: { n: 2 } })
    expect(textsOf((drawn as { tree: unknown }).tree)).toEqual(['>', 'RECAP 10 2 row:u1'])

    const unhooked = await runtime.renderRow({ uuid: 'u2', name: 'other.recap', text: 'x' })
    expect(unhooked).toEqual({ kind: 'engine' })
  })

  it('a row whose data is refused is drawn without it, and the drop is reported once', async () => {
    const { runtime, reports } = world({
      notes: `on('ui.render', { plugin: 'notes', component: 'recap' }, ($, e) =>
        $.ui.resolve(e).Text({ children: ['RECAP'] }))`,
    })
    await runtime.ready
    const bad = { f: Infinity }
    await runtime.renderRow({ uuid: 'u9', name: 'notes.recap', text: 'Recap', data: bad })
    await runtime.renderRow({ uuid: 'u9', name: 'notes.recap', text: 'Recap', data: bad })
    expect(reports.filter(line => line.includes('a row\'s data was left out'))).toHaveLength(1)
  })

  it('next(e) beneath every hook is the text\'s first line, dim, control characters dropped', async () => {
    const { runtime } = world({
      notes: `on('ui.render', { plugin: 'notes', component: 'recap' }, async ($, e, next) => $.ui.resolve(e).Box({ children: [await next(e)] }))`,
    })
    await runtime.ready
    const drawn = await runtime.renderRow({ uuid: 'u1', name: 'notes.recap', text: 'Fir\u0007st\r\nsecond' })
    expect((drawn as { tree: unknown }).tree).toMatchObject({
      type: 'Box',
      children: [{ type: 'Text', props: { dimColor: true }, children: ['First'] }],
    })
  })
})

describe('the rules', () => {
  it('row names, data bounds, the fallback line', () => {
    expect(rowNameProblem('notes.recap', 'notes')).toBeNull()
    expect(rowNameProblem('notes.Recap', 'notes')).toMatch(/lowercase letter/)
    expect(rowNameProblem('notes.constructor', 'notes')).toMatch(/every object has/)
    expect(rowNameProblem('notes.' + 'a'.repeat(65), 'notes')).toMatch(/lowercase letter/)
    expect(rowDataProblem({ a: [1, 'x', null, true] })).toBeNull()
    expect(rowDataProblem({ f: Infinity })).toMatch(/not finite/)
    expect(rowDataProblem(new Date())).toMatch(/plain JSON/)
    expect(rowDataProblem('x'.repeat(100_001))).toMatch(/longer than/)
    expect(rowFallbackTree('one\ntwo')).toEqual({ type: 'Text', props: { dimColor: true }, children: ['one'] })
  })

  it('an element from props is held as an engine node and put back where it was placed', () => {
    const element = { type: 'Text', props: {}, children: ['x'] }
    const held = holdPropElements({ title: 'T', body: element, list: [element] })
    expect(held.props).toEqual({ title: 'T', body: { type: 'engine', ref: 1_000_000 }, list: [{ type: 'engine', ref: 1_000_001 }] })
    const tree = { type: 'Box', children: [{ type: 'engine', ref: 1_000_000 }] }
    expect(placeHeldElements(tree, held.placed)).toEqual({ tree: { type: 'Box', children: [element] } })
    expect(placeHeldElements({ type: 'Box', children: [{ type: 'engine', ref: 3 }] }, held.placed)).toEqual({
      problem: 'it holds an engine node no caller handed it',
    })
  })

  it('plain data shaped like an element stays the caller\'s own', () => {
    const held = holdPropElements({ item: { type: 'Box', id: 3 } })
    expect(held.placed.size).toBe(0)
    expect(held.props).toEqual({ item: { type: 'Box', id: 3 } })
    const withChildren = holdPropElements({ item: { type: 'Text', children: ['x'] } })
    expect(withChildren.placed.size).toBe(1)
  })

  it('a hook on session.append rewrites a named row\'s data, or leaves it out, the name pinned', () => {
    const row: StoredRow = { type: 'system', uuid: 'r1', message: 'Recap', modName: 'notes.recap', modData: { n: 1 } }
    const described = describeAppendRow(row)!
    expect(described.message).toMatchObject({ type: 'system', name: 'notes.recap', data: { n: 1 } })
    const rewrite = (message: Record<string, unknown>) =>
      applyAppendRewrite(row, described, { ...described, message: { ...described.message, ...message } })
    expect(rewrite({ data: { n: 2 } })).toEqual({ row: { ...row, modData: { n: 2 } } })
    expect(rewrite({ data: undefined })).toEqual({ row: { type: 'system', uuid: 'r1', message: 'Recap', modName: 'notes.recap' } })
    expect(rewrite({ name: 'notes.other' })).toEqual({ refused: 'message.name is pinned' })
  })
})
