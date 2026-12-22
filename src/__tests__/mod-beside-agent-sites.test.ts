/**
 * The cells beside the prompt and a background agent's row (F-25): `BesidePrompt`,
 * a cell per hooking plugin held to `maxColumns`, `BesidePromptList`, their
 * order, and `AgentRow`, an agent's row drawn from the session's agent list.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { ModRuntime, type ModModuleRef, type ModWorkerHandle } from '../mods/ModRuntime'
import { installModWorkerHost } from '../mods/ModWorkerHost'
import { RENDER_SITES, renderMatcherSite, type RenderNode } from '../mods/modRender'
import { validateRenderTree } from '../mods/modRenderValidate'
import {
  besideClipPath,
  besideOrderProblem,
  besidePromptPropsOf,
  cellColumns,
  cellTreeProblem,
  fitCells,
  hearsBesideList,
  hooksBesidePrompt,
} from '../mods/besidePromptCells'
import { agentRowBodyText, agentRowPropsOf, agentRowRewrite, isAgentRowHidden } from '../mods/agentRowSite'
import type { ModAgentInfo } from '../mods/modAgents'
import { MODS_RENDER_SITES } from '../browser/runtimeProtocol'

const open: MessagePort[] = []
const runtimes: ModRuntime[] = []
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.dispose()
  for (const port of open.splice(0)) port.close()
})

const AGENTS: ModAgentInfo[] = [
  { id: 'subagent-a1', description: 'scan the logs', type: 'Explore', status: 'running' },
  { id: 'subagent-b2', description: 'write the tests', type: 'general-purpose', status: 'completed' },
]

let uniqueLoad = 0
function world(modules: Record<string, string>, list: () => readonly ModAgentInfo[] = () => AGENTS) {
  const reports: string[] = []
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
    session: { id: () => 'sess-beside', cwd: () => '/work/project', agents: { list } as never },
    report: line => reports.push(line),
    drawsComposer: true,
  })
  runtimes.push(runtime)
  return { runtime, reports }
}

function texts(node: RenderNode | undefined): string[] {
  if (node === undefined) return []
  if (typeof node === 'string') return [node]
  return 'children' in node && Array.isArray(node.children) ? node.children.flatMap(child => texts(child)) : []
}

const BESIDE_PROPS = { maxColumns: 20, floatRows: 30, floatColumns: 100, isWorking: false, view: {} }
/** A cell of `text`, drawn by a hook and given the gutter's room. */
const cell = (text: string) => `on('ui.render', { component: 'BesidePrompt' }, ($, e) => {
  const { Text } = $.ui.resolve(e)
  return Text({ children: ['${text}'] })
})`
const beside = (runtime: ModRuntime, props: Record<string, unknown> = BESIDE_PROPS) =>
  runtime.render({ component: 'BesidePrompt', requestId: 'beside', props: props as never })

describe('the cells beside the prompt, pure', () => {
  it('both sites and AgentRow are drawn sites; the list is heard by a hook naming it or a bare *', () => {
    for (const site of ['BesidePrompt', 'BesidePromptList', 'AgentRow']) expect(RENDER_SITES).toContain(site)
    expect([...MODS_RENDER_SITES]).toEqual([...RENDER_SITES])
    expect(renderMatcherSite({ component: 'BesidePrompt' })).toEqual({ component: 'BesidePrompt' })
    expect(renderMatcherSite({ component: 'AgentRow' })).toEqual({ component: 'AgentRow' })
    expect(hearsBesideList({ pattern: 'ui.render', matcher: { component: 'BesidePromptList' } })).toBe(true)
    expect(hearsBesideList({ pattern: '*' })).toBe(true)
    expect(hearsBesideList({ pattern: 'ui.render' })).toBe(false)
    expect(hearsBesideList({ pattern: 'ui.render', matcher: { component: 'BesidePrompt' } })).toBe(false)
    expect(hooksBesidePrompt({ component: 'BesidePrompt' })).toBe(true)
    expect(hooksBesidePrompt(undefined)).toBe(true)
    expect(hooksBesidePrompt({ component: 'Pane' })).toBe(false)
  })

  it('a cell holds Box and Text alone, with no hover or handler; anchor is its outermost floating Box\'s alone', () => {
    expect(cellTreeProblem({ type: 'Box', children: [{ type: 'Text', children: ['ok'] }] })).toBeNull()
    expect(cellTreeProblem({ type: 'Box', children: [{ type: 'Svg', props: { source: '<svg/>', alt: '' } }] })).toMatch(/Box and Text alone, not Svg/)
    expect(cellTreeProblem({ type: 'Box', children: [{ type: 'Button', props: { key: 'k' }, press: { plugin: 'p', handle: 1 } }] })).toMatch(/not Button/)
    expect(cellTreeProblem({ type: 'Text', props: { hover: { bold: true } }, children: ['x'] })).toMatch(/takes no hover/)
    expect(cellTreeProblem({ type: 'Box', props: { position: 'absolute', anchor: 'above', right: 0 } })).toBeNull()
    expect(cellTreeProblem({ type: 'Box', props: { anchor: 'above' } })).toMatch(/position: "absolute"/)
    expect(cellTreeProblem({ type: 'Box', props: { position: 'absolute', anchor: 'above', top: 1 } })).toMatch(/never set with top/)
    expect(
      cellTreeProblem({ type: 'Box', props: { position: 'absolute' }, children: [{ type: 'Box', props: { position: 'absolute', anchor: 'above' } }] }),
    ).toMatch(/outermost/)
    // Outside a cell, anchor refuses the tree.
    expect(validateRenderTree({ type: 'Box', props: { position: 'absolute', anchor: 'above' } })).toMatchObject({ ok: false, reason: expect.stringMatching(/BesidePrompt cell alone/) })
    expect(validateRenderTree({ type: 'Box', props: { position: 'absolute', anchor: 'above' } }, { anchors: true }).ok).toBe(true)
    expect(validateRenderTree({ type: 'Box', props: { position: 'absolute', anchor: 'below' } }, { anchors: true }).ok).toBe(false)
  })

  it('a cell measures in character cells; those past maxColumns are left out from the last, width 0 always fits', () => {
    expect(cellColumns({ type: 'Text', children: ['[ok]'] })).toBe(4)
    expect(cellColumns({ type: 'Text', children: ['宽'] })).toBe(2)
    expect(cellColumns({ type: 'Box', props: { width: 6 }, children: [{ type: 'Text', children: ['a'] }] })).toBe(6)
    expect(cellColumns({ type: 'Box', props: { paddingX: 1, borderStyle: 'round' }, children: [{ type: 'Text', children: ['ab'] }] })).toBe(6)
    expect(cellColumns({ type: 'Box', children: [{ type: 'Text', children: ['ab'] }, { type: 'Box', props: { position: 'absolute' }, children: ['far wider than the cell'] }] })).toBe(2)
    const tree = (text: string) => ({ type: 'Text' as const, children: [text] })
    const cells = [
      { plugin: 'a', tree: tree('aaaa') },
      { plugin: 'b', tree: tree('bbbb') },
      { plugin: 'z', tree: { type: 'Box' as const, props: { width: 0 } } },
      { plugin: 'c', tree: tree('cccc') },
    ]
    expect(fitCells(cells, 14).map(each => each.plugin)).toEqual(['a', 'b', 'z', 'c'])
    expect(fitCells(cells, 13).map(each => each.plugin)).toEqual(['a', 'b', 'z'])
    expect(fitCells(cells, 4).map(each => each.plugin)).toEqual(['a', 'z'])
    expect(fitCells(cells, 0).map(each => each.plugin)).toEqual(['z'])
  })

  it('clips the cells\' floats to the thread and clear of the composer', () => {
    expect(besideClipPath(
      { left: 1000, top: 800, width: 100, height: 18 },
      744,
      { left: 0, top: 0, right: 1700 },
    )).toBe('polygon(-1000px -800px, 700px -800px, 700px -56px, 100px -56px, 100px 18px, 0px 18px, 0px -56px, -1000px -56px)')
  })

  it('an order names plugins it was handed, each once; props are the gutter\'s', () => {
    expect(besideOrderProblem(['a', 'b'], { plugins: ['b'] })).toBeNull()
    expect(besideOrderProblem(['a', 'b'], { plugins: ['c'] })).toMatch(/not one it was handed/)
    expect(besidePromptPropsOf(BESIDE_PROPS)).toEqual(BESIDE_PROPS)
    expect(besidePromptPropsOf({ ...BESIDE_PROPS, maxColumns: 0 })).toEqual({ ...BESIDE_PROPS, maxColumns: 0 })
    expect(besidePromptPropsOf({ ...BESIDE_PROPS, maxColumns: -1 })).toBeUndefined()
    expect(besidePromptPropsOf({ columns: 80 })).toBeUndefined()
  })
})

describe('the cells beside the prompt through the runtime', () => {
  it("asks each hooking plugin once for its own cell, in its own slot, with the room it has", async () => {
    const { runtime, reports } = world({
      meter: `on('ui.render', { component: 'BesidePrompt' }, ($, e) => {
        const { Text } = $.ui.resolve(e)
        return Text({ children: [e.plugin + ' ' + e.props.maxColumns] })
      })`,
      dot: cell('*'),
    })
    await runtime.ready
    const drawn = await beside(runtime)
    expect(drawn.kind).toBe('tree')
    if (drawn.kind !== 'tree') return
    expect(drawn.sections?.map(section => section.plugin)).toEqual(['meter', 'dot'])
    expect(texts(drawn.sections![0]!.tree)).toEqual(['meter 20'])
    expect(texts(drawn.sections![1]!.tree)).toEqual(['*'])
    expect(drawn.plugins).toEqual(['meter', 'dot'])
    expect(reports).toEqual([])
    expect(runtime.renderSites()).toContainEqual({ plugin: 'meter', component: 'BesidePrompt' })
  })

  it('keeps within maxColumns: a cell that does not fit is left out, from the last', async () => {
    const { runtime } = world({ first: cell('[first]'), second: cell('[second]') })
    await runtime.ready
    const roomy = await beside(runtime, { ...BESIDE_PROPS, maxColumns: 16 })
    expect(roomy.kind === 'tree' && roomy.sections?.map(section => section.plugin)).toEqual(['first', 'second'])
    const tight = await beside(runtime, { ...BESIDE_PROPS, maxColumns: 10 })
    expect(tight.kind === 'tree' && tight.sections?.map(section => section.plugin)).toEqual(['first'])
    expect(await beside(runtime, { ...BESIDE_PROPS, maxColumns: 3 })).toEqual({ kind: 'engine' })
  })

  it("an invalid cell skips that hook alone: its plugin's other hook draws, the others stand", async () => {
    const { runtime, reports } = world({
      dot: cell('*'),
      pushy: `on('ui.render', { component: 'BesidePrompt' }, async ($, e, next) => {
          await next(e)
          const { Text } = $.ui.resolve(e)
          return Text({ children: ['fallback'] })
        })
        on('ui.render', { component: 'BesidePrompt' }, ($, e) => {
          const { Box, Button } = $.ui.resolve(e)
          return Box({ children: [Button({ key: 'k', label: 'Press', onPress: () => {} })] })
        })`,
      wide: `on('ui.render', { component: 'BesidePrompt' }, ($, e) => {
        const { Box } = $.ui.resolve(e)
        return Box({ position: 'absolute', anchor: 'above', top: 1 })
      })`,
    })
    await runtime.ready
    const drawn = await beside(runtime)
    expect(drawn.kind === 'tree' && drawn.sections?.map(section => section.plugin)).toEqual(['dot', 'pushy'])
    expect(drawn.kind === 'tree' && texts(drawn.sections![1]!.tree)).toEqual(['fallback'])
    expect(reports).toContain('pushy: ui.render (BesidePrompt) refused: a BesidePrompt cell holds Box and Text alone, not Button; the gutter was drawn without it')
    expect(reports.some(line => line.startsWith('wide: ui.render (BesidePrompt) refused: anchor is never set with top'))).toBe(true)
    // Asked again, the same refusals are not reported a second time.
    const before = reports.length
    await beside(runtime)
    expect(reports.slice(before).filter(line => line.includes('ui.render (BesidePrompt) refused'))).toEqual([])
  })

  it('a floating Box anchored above is drawn in its cell; next(e) draws no cell', async () => {
    const { runtime } = world({
      card: `on('ui.render', { component: 'BesidePrompt' }, ($, e) => {
        const { Box, Text } = $.ui.resolve(e)
        return Box({ children: [Text({ children: ['o'] }), Box({ position: 'absolute', anchor: 'above', right: 0, borderStyle: 'round', children: [Text({ children: ['above the band'] })] })] })
      })`,
      quiet: `on('ui.render', { component: 'BesidePrompt' }, ($, e, next) => next(e))`,
    })
    await runtime.ready
    const drawn = await beside(runtime, { ...BESIDE_PROPS, maxColumns: 1 })
    expect(drawn.kind === 'tree' && drawn.sections?.map(section => section.plugin)).toEqual(['card'])
    expect(drawn.kind === 'tree' && texts(drawn.tree)).toEqual(['o', 'above the band'])
    const passing = world({ quiet: `on('ui.render', { component: 'BesidePrompt' }, ($, e, next) => next(e))` })
    await passing.runtime.ready
    expect(await beside(passing.runtime)).toEqual({ kind: 'engine' })
  })

  it('BesidePromptList reorders and hides the cells; a tree of its own is passed over; a stranger is refused', async () => {
    const two = { left: cell('L'), right: cell('R') }
    const ordered = world({
      ...two,
      order: `on('ui.render', { component: 'BesidePromptList' }, ($, e, next) => next({ ...e, props: { plugins: [...e.props.plugins].reverse() } }))`,
    })
    await ordered.runtime.ready
    const first = await beside(ordered.runtime)
    expect(first.kind === 'tree' && first.sections?.map(section => section.plugin)).toEqual(['right', 'left'])
    expect(first.kind === 'tree' && texts(first.tree)).toEqual(['R', 'L'])

    const hidden = world({
      ...two,
      hide: `on('ui.render', { component: 'BesidePromptList' }, ($, e, next) => next({ ...e, props: { plugins: e.props.plugins.filter(name => name !== 'left') } }))`,
    })
    await hidden.runtime.ready
    const second = await beside(hidden.runtime)
    expect(second.kind === 'tree' && second.sections?.map(section => section.plugin)).toEqual(['right'])

    const own = world({
      ...two,
      painter: `on('ui.render', { component: 'BesidePromptList' }, ($, e) => {
        const { Text } = $.ui.resolve(e)
        return Text({ children: ['mine'] })
      })`,
    })
    await own.runtime.ready
    const third = await beside(own.runtime)
    expect(third.kind === 'tree' && texts(third.tree)).toEqual(['L', 'R'])

    const closed = world({ ...two, shut: `on('ui.render', { component: 'BesidePromptList' }, () => ({ type: 'engine', ref: 0 }))` })
    await closed.runtime.ready
    expect(await beside(closed.runtime)).toEqual({ kind: 'engine' })

    const strange = world({
      ...two,
      bad: `on('ui.render', { component: 'BesidePromptList' }, ($, e, next) => next({ ...e, props: { plugins: ['hail'] } }))`,
    })
    await strange.runtime.ready
    const fourth = await beside(strange.runtime)
    expect(fourth.kind === 'tree' && fourth.sections?.map(section => section.plugin)).toEqual(['left', 'right'])
    expect(strange.reports.some(line => line.includes('ui.render (BesidePromptList) refused') && line.includes('not one it was handed'))).toBe(true)
  })

  it('is not drawn for props that are not the gutter\'s, nor for the list asked by itself', async () => {
    const { runtime } = world({ dot: cell('*') })
    await runtime.ready
    expect(await beside(runtime, { columns: 4 })).toEqual({ kind: 'engine' })
    expect(await runtime.render({ component: 'BesidePrompt', requestId: 'other', props: BESIDE_PROPS as never })).toEqual({ kind: 'engine' })
    expect(await runtime.render({ component: 'BesidePromptList', requestId: 'beside', props: { plugins: ['dot'] } as never })).toEqual({ kind: 'engine' })
  })
})

describe('an agent row, pure', () => {
  it("fills the props from the session's agent list, the client's columns alone kept", () => {
    expect(agentRowPropsOf(AGENTS, 'subagent-a1', { columns: 40, status: 'forged' })).toEqual({
      ...AGENTS[0],
      label: 'scan the logs',
      rowIds: ['subagent-a1', 'subagent-b2'],
      columns: 40,
      isHidden: false,
    })
    expect(agentRowPropsOf(AGENTS, 'subagent-zz', {})).toBeUndefined()
  })

  it('label, body and isHidden alone may change; body drops escapes but a link\'s text', () => {
    const raised = agentRowPropsOf(AGENTS, 'subagent-a1', {})!
    expect(agentRowRewrite(raised, undefined)).toEqual({ ok: true })
    expect(agentRowRewrite(raised, { ...raised })).toEqual({ ok: true })
    expect(agentRowRewrite(raised, { ...raised, label: 'now: reading' })).toEqual({ ok: true, rewrite: { label: 'now: reading' } })
    expect(agentRowRewrite(raised, { ...raised, isHidden: true })).toEqual({ ok: true, rewrite: { isHidden: true } })
    expect(agentRowRewrite(raised, { ...raised, status: 'failed' })).toEqual({ ok: false, reason: 'status is read-only' })
    expect(agentRowRewrite(raised, { ...raised, rowIds: [] })).toEqual({ ok: false, reason: 'rowIds is read-only' })
    expect(agentRowRewrite(raised, { ...raised, isHidden: 'yes' })).toMatchObject({ ok: false })
    expect(agentRowRewrite(raised, { ...raised, label: 'x'.repeat(1001) })).toMatchObject({ ok: false })
    expect(agentRowBodyText('\x1b[1mbold\x1b[0m \x1b]8;;https://example.com\x07link\x1b]8;;\x07\x07!')).toBe('bold link!')
    expect(agentRowRewrite(raised, { ...raised, body: '\x1b[31mred\x1b[0m' })).toEqual({ ok: true, rewrite: { body: 'red' } })
    expect(isAgentRowHidden({ body: '' })).toBe(true)
    expect(isAgentRowHidden({ label: '' })).toBe(false)
  })
})

describe('an agent row through the runtime', () => {
  const row = (runtime: ModRuntime, id = 'subagent-a1') => runtime.render({ component: 'AgentRow', requestId: id, props: { columns: 40 } as never })

  it("draws a hook's tree on the agent's row, from props the runtime filled", async () => {
    const { runtime, reports } = world({
      rows: `on('ui.render', { component: 'AgentRow' }, ($, e) => {
        const { Text } = $.ui.resolve(e)
        return Text({ color: 'cyan', children: [e.props.type + ': ' + e.props.label + ' (' + e.props.status + ', ' + e.props.rowIds.length + ')'] })
      })`,
    })
    await runtime.ready
    const drawn = await row(runtime)
    expect(drawn.kind).toBe('tree')
    expect(drawn.kind === 'tree' && texts(drawn.tree)).toEqual(['Explore: scan the logs (running, 2)'])
    expect(reports).toEqual([])
    // No agent by that id: nothing is asked, the card draws its own.
    expect(await row(runtime, 'subagent-zz')).toEqual({ kind: 'engine' })
  })

  it('next(e) leaves the row as it is; a label rewrite changes its words; isHidden from the last next stands under a tree', async () => {
    const passing = world({ quiet: `on('ui.render', { component: 'AgentRow' }, ($, e, next) => next(e))` })
    await passing.runtime.ready
    expect(await row(passing.runtime)).toEqual({ kind: 'engine' })

    const relabel = world({ words: `on('ui.render', { component: 'AgentRow' }, ($, e, next) => next({ ...e, props: { ...e.props, label: 'busy: ' + e.props.label } }))` })
    await relabel.runtime.ready
    expect(await row(relabel.runtime)).toEqual({ kind: 'engine', rewrite: { label: 'busy: scan the logs' } })

    const hider = world({
      hide: `on('ui.render', { component: 'AgentRow' }, async ($, e, next) => {
        await next({ ...e, props: { ...e.props, isHidden: e.props.status === 'running' } })
        const { Text } = $.ui.resolve(e)
        return Text({ children: ['mine'] })
      })`,
    })
    await hider.runtime.ready
    expect(await row(hider.runtime)).toMatchObject({ kind: 'tree', rewrite: { isHidden: true } })
    expect(await row(hider.runtime, 'subagent-b2')).not.toHaveProperty('rewrite')
  })

  it("a session whose agent list cannot be read draws the card's own row", async () => {
    const { runtime } = world({ rows: `on('ui.render', { component: 'AgentRow' }, ($, e) => $.ui.resolve(e).Text({ children: ['x'] }))` },
        () => { throw new Error('gone') })
    await runtime.ready
    expect(await row(runtime)).toEqual({ kind: 'engine' })
  })

  it('an invalid tree or a read-only prop change skips that hook: the row draws its own', async () => {
    const { runtime, reports } = world({
      broken: `on('ui.render', { component: 'AgentRow' }, ($, e) => $.ui.resolve(e).Box({ position: 'absolute', anchor: 'above' }))`,
    })
    await runtime.ready
    expect(await row(runtime)).toEqual({ kind: 'engine' })
    expect(reports.some(line => line.startsWith('broken: ui.render (AgentRow) refused:') && line.includes('BesidePrompt cell alone'))).toBe(true)

    const forger = world({ forge: `on('ui.render', { component: 'AgentRow' }, ($, e, next) => next({ ...e, props: { ...e.props, status: 'completed' } }))` })
    await forger.runtime.ready
    expect(await row(forger.runtime)).toEqual({ kind: 'engine' })
    expect(forger.reports).toContain('hooks: ui.render (AgentRow) props refused: status is read-only; the engine drew the original')
  })
})
