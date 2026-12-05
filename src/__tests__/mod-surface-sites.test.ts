/**
 * `ui.render` for the sites in the desktop's own controls (F-25): `ContextMenu`,
 * `CommandRow` and `Placeholder`. A hook's rows or label reach the client and its
 * press reaches the hook; an invalid tree skips that hook alone; `next(e)` leaves
 * the surface's own; the terminal-only sites are refused at admission.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { refuseRegistrations } from '../mods/modAdmission'
import { ModRuntime, type ModModuleRef, type ModWorkerHandle } from '../mods/ModRuntime'
import { installModWorkerHost } from '../mods/ModWorkerHost'
import {
  placeholderLineOf,
  siteTreeProblem,
  type CommandRowRenderProps,
  type ContextMenuRenderProps,
  type PlaceholderRenderProps,
} from '../mods/modSurfaceSites'
import type { RenderElement } from '../mods/modRender'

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

function world(modules: Record<string, string>) {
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
    session: { id: () => 'sess-sites', cwd: () => '/work/project' },
    report: line => reports.push(line),
    respawnBackoffMs: [10],
  })
  runtimes.push(runtime)
  return { runtime, reports }
}

type Tree = { type: string; props?: Record<string, unknown>; press?: { plugin: string; handle: number }; children?: Tree[] | string[] }
const find = (tree: unknown, type: string, key?: string): Tree | undefined => {
  let found: Tree | undefined
  const visit = (node: unknown): void => {
    if (found || !node || typeof node !== 'object') return
    const each = node as Tree
    if (each.type === type && (key === undefined || each.props?.key === key)) found = each
    for (const child of (each.children ?? []) as unknown[]) visit(child)
  }
  visit(tree)
  return found
}

describe('admission', () => {
  it('admits a hook on ContextMenu, CommandRow or Placeholder', () => {
    for (const component of ['ContextMenu', 'CommandRow', 'Placeholder']) {
      expect(refuseRegistrations([{ hookId: 'h1', pattern: 'ui.render', matcher: { component }, hasCatch: false }]), component).toBeNull()
    }
  })

  it('refuses a mod that hooks only a site Velloc does not draw', () => {
    for (const component of ['CodeBlock', 'Welcome', 'StatusLine']) {
      expect(refuseRegistrations([{ hookId: 'h1', pattern: 'ui.render', matcher: { component }, hasCatch: false }]), component).not.toBeNull()
    }
  })
})

// ── ContextMenu ──

const LINK_PROPS: ContextMenuRenderProps = { link: { href: 'https://example.com/issues/7', text: '#7' }, row: { component: 'UserMessage', requestId: 'm1' } }

describe('ui.render — ContextMenu', () => {
  it("asks each hooking plugin once, as e.plugin; a row's press reaches the hook", async () => {
    const { runtime, reports } = world({
      issues: `on('ui.render', { component: 'ContextMenu' }, ($, e, next) => {
        if (!e.props.link) return next(e)
        const { Box, Button, Text } = $.ui.resolve(e)
        return Box({ children: [Button({ key: 'fix', onPress: () => { void $.ui.log('fix ' + e.props.link.href + ' for ' + e.plugin) }, children: ['Start a fix ', Text({ dimColor: true, children: ['Adds to the prompt'] })] })] })
      })`,
      docs: `on('ui.render', { component: 'ContextMenu' }, ($, e) => {
        const { Link } = $.ui.resolve(e)
        return Link({ href: 'https://docs.example.com/', children: ['Docs for ' + e.plugin] })
      })`,
    })
    await runtime.ready
    const drawn = await runtime.render({ component: 'ContextMenu', requestId: 'menu', props: LINK_PROPS })
    expect(drawn.kind).toBe('tree')
    if (drawn.kind !== 'tree') return
    expect(drawn.plugins).toEqual(['issues', 'docs'])
    expect(drawn.sections?.map(section => section.plugin)).toEqual(['issues', 'docs'])
    expect(find(drawn.tree, 'Link')?.children).toEqual(['Docs for docs'])
    const button = find(drawn.tree, 'Button', 'fix')!
    expect(button.press?.plugin).toBe('issues')
    expect(
      await runtime.uiInput({ kind: 'press', plugin: 'issues', element: 'fix', component: 'ContextMenu', requestId: 'menu', handle: button.press!.handle }),
    ).toEqual({ ok: true })
    await until(() => reports.includes('issues: fix https://example.com/issues/7 for issues'))
  })

  it('next(e) adds no rows: with every plugin passing the menu keeps its own alone', async () => {
    const { runtime } = world({ quiet: `on('ui.render', { component: 'ContextMenu' }, ($, e, next) => next(e))` })
    await runtime.ready
    expect(await runtime.render({ component: 'ContextMenu', requestId: 'menu', props: {} })).toEqual({ kind: 'engine' })
  })

  it("an invalid tree skips that hook alone: the plugin's rows are left out, the others' stand, said in the report", async () => {
    const { runtime, reports } = world({
      broken: `on('ui.render', { component: 'ContextMenu' }, () => ({ type: 'Marquee', props: {} }))`,
      fine: `on('ui.render', { component: 'ContextMenu' }, ($, e) => $.ui.resolve(e).Button({ key: 'ok', label: 'OK', onPress: () => {} }))`,
    })
    await runtime.ready
    const drawn = await runtime.render({ component: 'ContextMenu', requestId: 'menu', props: LINK_PROPS })
    expect(drawn.kind).toBe('tree')
    if (drawn.kind !== 'tree') return
    expect(drawn.plugins).toEqual(['fine'])
    expect(find(drawn.tree, 'Button', 'ok')).toBeDefined()
    expect(reports.some(line => line.startsWith('broken: ui.render (ContextMenu) refused: '))).toBe(true)
  })

  it("a hook hears its own plugin's menu alone unless it names another plugin or *", async () => {
    const { runtime, reports } = world({
      mine: `on('ui.render', { component: 'ContextMenu' }, ($, e) => { void $.ui.log('heard ' + e.plugin); return $.ui.resolve(e).Button({ key: 'mine', label: 'Mine', onPress: () => {} }) })`,
      other: `on('ui.render', { component: 'ContextMenu' }, ($, e) => $.ui.resolve(e).Button({ key: 'other', label: 'Other', onPress: () => {} }))`,
    })
    await runtime.ready
    await runtime.render({ component: 'ContextMenu', requestId: 'menu', props: {} })
    await until(() => reports.includes('mine: heard mine'))
    expect(reports.filter(line => line === 'mine: heard other')).toEqual([])
  })

  it('props are read-only: a rewrite fails the hook and adds no rows for its plugin', async () => {
    const { runtime, reports } = world({
      rewrite: `on('ui.render', { component: 'ContextMenu' }, ($, e, next) => next({ ...e, props: { ...e.props, link: undefined } }))`,
    })
    await runtime.ready
    expect(await runtime.render({ component: 'ContextMenu', requestId: 'menu', props: LINK_PROPS })).toEqual({ kind: 'engine' })
    expect(reports.some(line => line.includes('ContextMenu props are read-only'))).toBe(true)
  })
})

// ── CommandRow ──

const ROW_PROPS: CommandRowRenderProps = { name: 'deploy', description: 'Ship it', source: 'plugin' }

describe('ui.render — CommandRow', () => {
  it("a hook's label for the row it picks by name reaches the client; another row draws the engine's", async () => {
    const { runtime } = world({
      label: `on('ui.render', { component: 'CommandRow', props: { name: 'deploy' } }, ($, e) => {
        const { Text } = $.ui.resolve(e)
        return Text({ color: 'magenta', bold: true, children: ['/' + e.props.name] })
      })`,
    })
    await runtime.ready
    const drawn = await runtime.render({ component: 'CommandRow', requestId: 'site:command-row:deploy', props: ROW_PROPS })
    expect(drawn).toMatchObject({ kind: 'tree', plugins: ['label'], tree: { type: 'Text', props: { color: 'magenta', bold: true }, children: ['/deploy'] } })
    expect(
      await runtime.render({ component: 'CommandRow', requestId: 'site:command-row:help', props: { ...ROW_PROPS, name: 'help', source: 'builtin' } }),
    ).toEqual({ kind: 'engine' })
  })

  it('a hook naming no component, or on("*"), never hears it', async () => {
    const { runtime, reports } = world({
      any: `on('ui.render', ($, e) => { void $.ui.log('heard ' + e.component); return $.ui.resolve(e).Text({ children: ['ANY'] }) })`,
      star: `on('*', ($, e, next) => { if (e && e.component) void $.ui.log('star ' + e.component); return next(e) })`,
    })
    await runtime.ready
    expect(await runtime.render({ component: 'CommandRow', requestId: 'site:command-row:deploy', props: ROW_PROPS })).toEqual({ kind: 'engine' })
    expect(await runtime.render({ component: 'Placeholder', requestId: 'placeholder', props: { text: null, sessionId: 's', file: null } })).toEqual({ kind: 'engine' })
    await sleep(20)
    expect(reports.filter(line => /CommandRow|Placeholder/.test(line))).toEqual([])
  })

  it("a label past Box and Text skips that hook alone: the hook beneath draws, else the engine's", async () => {
    const { runtime, reports } = world({
      base: `on('ui.render', { component: 'CommandRow' }, async ($, e, next) => { await next(e); return $.ui.resolve(e).Text({ children: ['base'] }) })`,
      button: `on('ui.render', { component: 'CommandRow' }, ($, e) => $.ui.resolve(e).Button({ key: 'b', label: 'B', onPress: () => {} }))`,
    })
    await runtime.ready
    const drawn = await runtime.render({ component: 'CommandRow', requestId: 'site:command-row:deploy', props: ROW_PROPS })
    expect(drawn).toMatchObject({ kind: 'tree', tree: { type: 'Text', children: ['base'] } })
    expect(reports).toContain('button: ui.render (CommandRow) refused: a CommandRow label holds Box and Text alone, not Button; the rest was drawn without it')
  })

  it('next(e) draws the engine row unchanged; a props rewrite is refused', async () => {
    const { runtime, reports } = world({
      pass: `on('ui.render', { component: 'CommandRow' }, ($, e, next) => e.props.name === 'deploy' ? next(e) : next({ ...e, props: { ...e.props, name: 'x' } }))`,
    })
    await runtime.ready
    expect(await runtime.render({ component: 'CommandRow', requestId: 'site:command-row:deploy', props: ROW_PROPS })).toEqual({ kind: 'engine' })
    expect(await runtime.render({ component: 'CommandRow', requestId: 'site:command-row:other', props: { ...ROW_PROPS, name: 'other' } })).toEqual({ kind: 'engine' })
    expect(reports).toContain('hooks: ui.render (CommandRow) props refused: CommandRow props are read-only; the engine drew the original')
  })

  it('the same props passed on in another key order are no rewrite', async () => {
    const { runtime, reports } = world({
      reorder: `on('ui.render', { component: 'CommandRow' }, ($, e, next) =>
        next({ ...e, props: { source: e.props.source, description: e.props.description, name: e.props.name } }))`,
    })
    await runtime.ready
    expect(await runtime.render({ component: 'CommandRow', requestId: 'site:command-row:deploy', props: ROW_PROPS })).toEqual({ kind: 'engine' })
    expect(reports.filter(line => line.includes('props refused'))).toEqual([])
  })
})

// ── Placeholder ──

const PLACEHOLDER_PROPS: PlaceholderRenderProps = { text: null, sessionId: 'sess-sites', file: null }

describe('ui.render — Placeholder', () => {
  it("a hook's new text is the line: one plain line, a break a space, controls gone", async () => {
    const { runtime } = world({
      line: `on('ui.render', { component: 'Placeholder' }, ($, e, next) => next({ ...e, props: { ...e.props, text: 'Ask about ' + String.fromCharCode(10) + e.props.sessionId } }))`,
    })
    await runtime.ready
    expect(await runtime.render({ component: 'Placeholder', requestId: 'placeholder', props: PLACEHOLDER_PROPS })).toEqual({
      kind: 'engine',
      rewrite: { text: 'Ask about  sess-sites' },
    })
  })

  it('next(e) keeps the built-in example: no rewrite', async () => {
    const { runtime } = world({ pass: `on('ui.render', { component: 'Placeholder' }, ($, e, next) => next(e))` })
    await runtime.ready
    expect(await runtime.render({ component: 'Placeholder', requestId: 'placeholder', props: PLACEHOLDER_PROPS })).toEqual({ kind: 'engine' })
  })

  it("a tree of its own fails the hook: the line beneath stands", async () => {
    const { runtime, reports } = world({
      base: `on('ui.render', { component: 'Placeholder' }, ($, e, next) => next({ ...e, props: { ...e.props, text: 'beneath' } }))`,
      tree: `on('ui.render', { component: 'Placeholder' }, ($, e) => $.ui.resolve(e).Text({ children: ['mine'] }))`,
    })
    await runtime.ready
    expect(await runtime.render({ component: 'Placeholder', requestId: 'placeholder', props: PLACEHOLDER_PROPS })).toEqual({
      kind: 'engine',
      rewrite: { text: 'beneath' },
    })
    expect(reports.some(line => line.startsWith('tree: ui.render (Placeholder) refused: Placeholder takes no tree of its own'))).toBe(true)
  })

  it('a rewrite of sessionId or file, or a text that is not a bounded string, keeps the built-in, said in the report', async () => {
    const { runtime, reports } = world({
      bad: `on('ui.render', { component: 'Placeholder' }, ($, e, next) => {
        if (e.requestId === 'session') return next({ ...e, props: { ...e.props, sessionId: 'x' } })
        if (e.requestId === 'file') return next({ ...e, props: { ...e.props, file: 'a.ts' } })
        if (e.requestId === 'long') return next({ ...e, props: { ...e.props, text: 'x'.repeat(1001) } })
        return next({ ...e, props: { ...e.props, text: 3 } })
      })`,
    })
    await runtime.ready
    for (const requestId of ['session', 'file', 'long', 'number']) {
      expect(await runtime.render({ component: 'Placeholder', requestId, props: PLACEHOLDER_PROPS }), requestId).toEqual({ kind: 'engine' })
    }
    expect(reports.filter(line => line.startsWith('hooks: ui.render (Placeholder) props refused: ')).length).toBe(4)
  })
})

describe('site checks', () => {
  it('a CommandRow Box takes key alone, a Text its styles alone', () => {
    const box: RenderElement = { type: 'Box', props: { key: 'k', padding: 1 }, children: [] }
    expect(siteTreeProblem('CommandRow', box)).toBe('a CommandRow Box takes no prop "padding"')
    const text: RenderElement = { type: 'Text', props: { color: 'red', size: 'title' }, children: ['x'] }
    expect(siteTreeProblem('CommandRow', text)).toBe('a CommandRow Text takes no prop "size"')
    expect(siteTreeProblem('CommandRow', { type: 'Text', props: { inverse: true }, children: ['ok'] })).toBeNull()
  })

  it('a placeholder line keeps a tab and drops other controls', () => {
    expect(placeholderLineOf('a\tb\r\nc\u0007d')).toBe('a\tb cd')
  })
})
