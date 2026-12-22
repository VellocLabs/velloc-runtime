/**
 * What a theme's scene and the underlay raise (F-25): `ui.pointer`, a click
 * on the bare backdrop heard by the theme's plugin alone; a scene held to
 * its limits; `Underlay`, a layer per hooking plugin, validated, and
 * `UnderlayList`, their order.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { ModRuntime, type ModModuleRef, type ModWorkerHandle } from '../mods/ModRuntime'
import { installModWorkerHost } from '../mods/ModWorkerHost'
import { RAISED_EVENTS } from '../mods/modAdmission'
import { RENDER_SITES, renderMatcherSite, type RenderNode } from '../mods/modRender'
import { THEME_IMAGE_GROUND_REFUSED } from '../mods/modTheme'
import {
  SCENE_MAX_FILTER_TAGS,
  SCENE_MAX_LINKED_PARTS,
  SCENE_MAX_TAG_DEPTH,
  sceneLimitProblem,
  sceneTreeProblem,
} from '../mods/sceneLimits'
import {
  hearsUnderlayList,
  hooksUnderlay,
  underlayOrderProblem,
  underlayPropsOf,
  underlayTreeProblem,
} from '../mods/underlayLayers'
import { MODS_ACTION_SCOPES, MODS_RENDER_SITES, isModsUiPointerPayload } from '../browser/runtimeProtocol'

const open: MessagePort[] = []
const runtimes: ModRuntime[] = []
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.dispose()
  for (const port of open.splice(0)) port.close()
})

let uniqueLoad = 0
function world(modules: Record<string, string>, watch = false) {
  const reports: string[] = []
  const events: { kind: string; stale?: unknown }[] = []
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
    session: { id: () => 'sess-scene', cwd: () => '/work/project' },
    report: line => reports.push(line),
    ...(watch ? { onUiChanged: (event: unknown) => events.push(event as { kind: string; stale?: unknown }) } : {}),
    drawsComposer: true,
  })
  runtimes.push(runtime)
  const logs = (plugin: string) =>
    reports.filter(line => line.startsWith(`${plugin}: {`)).map(line => JSON.parse(line.slice(plugin.length + 2)) as Record<string, unknown>)
  const stale = () => events.filter(e => e.kind === 'stale').map(e => e.stale)
  return { runtime, reports, logs, stale }
}

function texts(node: RenderNode | undefined): string[] {
  if (node === undefined) return []
  if (typeof node === 'string') return [node]
  return 'children' in node && Array.isArray(node.children) ? node.children.flatMap(child => texts(child)) : []
}

const HEARS_POINTER = `on('ui.pointer', async ($, e, next) => { await $.ui.log(JSON.stringify(e)); return next(e) })`
const sets = (attributes: string) => `on('session.start', async ($, e, next) => { await $.theme.set(${attributes}); return next(e) })`

describe('ui.pointer', () => {
  it('is a raised event', () => {
    expect(RAISED_EVENTS).toContain('ui.pointer')
    expect(MODS_ACTION_SCOPES.uiPointer).toBe('control')
  })

  it("reaches the hooks of the plugin that set the theme alone, with the scene and the place in steps of 1/64", async () => {
    const { runtime, logs, reports } = world({
      tide: `${sets("{ backdrop: { scene: 'lagoon' } }")}\n${HEARS_POINTER}`,
      other: HEARS_POINTER,
    })
    await runtime.ready
    await runtime.uiPointer({ x: 0.3, y: 0.7 })
    expect(logs('tide')).toEqual([
      { surface: 'desktop', component: 'Backdrop', requestId: 'backdrop', scene: 'lagoon', type: 'click', x: 19 / 64, y: 45 / 64 },
    ])
    expect(logs('other')).toEqual([])
    // A place past an edge is held to it.
    await runtime.uiPointer({ x: 4, y: -1 })
    expect(logs('tide')[1]).toMatchObject({ x: 1, y: 0 })
    expect(reports.filter(line => line.includes('failed'))).toEqual([])
  })

  it('a hook that answers without passing it on changes nothing', async () => {
    const { runtime, reports } = world({
      tide: `${sets("{ backdrop: { scene: 'lagoon' } }")}
        on('ui.pointer', async ($, e) => { await $.ui.log('heard'); return { denied: true } })`,
    })
    await runtime.ready
    await expect(runtime.uiPointer({ x: 0.5, y: 0.5 })).resolves.toBeUndefined()
    expect(reports).toContain('tide: heard')
    expect(runtime.uiSnapshot().theme).toMatchObject({ plugin: 'tide', requestId: 'backdrop' })
  })

  it('is not raised over a still ground, or with no theme', async () => {
    const ground = world({ look: `${sets("{ backdrop: { color: '#102030' } }")}\n${HEARS_POINTER}` })
    await ground.runtime.ready
    await ground.runtime.uiPointer({ x: 0.5, y: 0.5 })
    expect(ground.logs('look')).toEqual([])
    const none = world({ look: HEARS_POINTER })
    await none.runtime.ready
    await none.runtime.uiPointer({ x: 0.5, y: 0.5 })
    expect(none.logs('look')).toEqual([])
  })

  it('the action takes a session and a place from 0 to 1, and nothing else', () => {
    expect(isModsUiPointerPayload({ sessionId: 's', x: 0, y: 1 })).toBe(true)
    expect(isModsUiPointerPayload({ sessionId: 's', x: 1.2, y: 0 })).toBe(false)
    expect(isModsUiPointerPayload({ sessionId: 's', x: Number.NaN, y: 0 })).toBe(false)
    expect(isModsUiPointerPayload({ sessionId: '', x: 0, y: 0 })).toBe(false)
    expect(isModsUiPointerPayload({ sessionId: 's', x: 0, y: 0, plugin: 'tide' })).toBe(false)
  })
})

describe('$.theme.set through the runtime', () => {
  it('refuses a picture ground with its reason and sets nothing; holds sound and style on the standing theme', async () => {
    const { runtime, logs } = world({
      look: `on('session.start', async ($, e, next) => {
        const set = await $.theme.set({
          backdrop: { color: '#101820' },
          sound: { cues: { done: { layers: [{ wave: 'bell', notes: ['E5'] }] } } },
          style: { Text: { fontSize: 17 } },
        })
        const image = await $.theme.set({ backdrop: { image: { source: 'art/harbour.jpg' } } }).catch(err => err.name + ': ' + err.message)
        const loud = await $.theme.set({ sound: { ambience: { layers: [{ wave: 'pink', drone: true, gain: 2 }] } } }).catch(err => err.message)
        await $.ui.log(JSON.stringify({ set, image, loud }))
        return next(e)
      })`,
    }, true)
    await runtime.ready
    const [got] = logs('look')
    expect(got!.set).toEqual({ isDrawn: true, requestId: 'theme' })
    expect(got!.image).toBe(`TypeError: $.theme.set: ${THEME_IMAGE_GROUND_REFUSED}`)
    expect(got!.loud).toBe('$.theme.set: sound.ambience.layers[0].gain must be from 0 to 1')
    // The refused sets left the first theme standing, whole.
    expect(runtime.uiSnapshot().theme).toEqual({
      plugin: 'look',
      requestId: 'theme',
      backdrop: { color: '#101820' },
      sound: { cues: { done: { layers: [{ wave: 'bell', notes: ['E5'] }] } } },
      style: { Text: { fontSize: 17 } },
    })
  })
})

describe('a scene\'s limits', () => {
  const svg = (inner: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">${inner}</svg>`

  it('passes a plain scene, self-closing tags and comments included', () => {
    expect(sceneLimitProblem(svg('<!-- sky --><g><rect width="2" height="2"/><path d="M0 0h4"/></g>'))).toBeNull()
    expect(sceneLimitProblem(svg(`<defs>${'<pattern id="p"/>'.repeat(SCENE_MAX_LINKED_PARTS)}</defs>`))).toBeNull()
  })

  it('refuses tags nested too deep, too many filter tags, and too many patterns, masks, clip paths and markers', () => {
    const deep = SCENE_MAX_TAG_DEPTH
    expect(sceneLimitProblem(svg('<g>'.repeat(deep) + '</g>'.repeat(deep)))).toMatch(/nests its tags 129 deep, past 128/)
    expect(sceneLimitProblem(svg('<g>'.repeat(deep - 1) + '</g>'.repeat(deep - 1)))).toBeNull()
    expect(sceneLimitProblem(svg(`<filter>${'<feOffset dx="1"/>'.repeat(SCENE_MAX_FILTER_TAGS + 1)}</filter>`))).toMatch(/513 filter tags, past 512/)
    expect(sceneLimitProblem(svg('<mask/><clipPath/><marker/>' + '<pattern/>'.repeat(SCENE_MAX_LINKED_PARTS - 2)))).toMatch(
      /257 patterns, masks, clip paths and markers, past 256/,
    )
  })

  it('refuses tag depth times links, brackets nested too deep, and bracket depth times custom properties', () => {
    // 60 levels over 80 linked uses: 62 deep times 80 links.
    const linked = '<use href="#a"/>'.repeat(80)
    const ids = Array.from({ length: 80 }, (_, index) => `<circle id="c${index}" r="1"/>`).join('')
    expect(sceneLimitProblem(svg(ids + '<g>'.repeat(60) + linked + '</g>'.repeat(60)))).toMatch(/tag depth \(62\) times its links \(80\) is past 4096/)
    // Fewer ids than links: the ids are what count.
    expect(sceneLimitProblem(svg('<circle id="a" r="1"/>' + '<g>'.repeat(60) + linked + '</g>'.repeat(60)))).toBeNull()
    expect(sceneLimitProblem(svg(`<style>a{width:${'calc('.repeat(129)}1px${')'.repeat(129)}}</style>`))).toMatch(/nests its brackets 130 deep/)
    const properties = Array.from({ length: 300 }, (_, index) => `--p${index}:1px;`).join('')
    expect(sceneLimitProblem(svg(`<style>a{${properties}width:${'calc('.repeat(8)}1px${')'.repeat(8)}}</style>`))).toMatch(
      /bracket depth \(9\) times its custom properties \(300\) is past 2048/,
    )
  })

  it('scans a source of unclosed tags or comments in linear time, and an open comment keeps the rest', () => {
    const started = performance.now()
    expect(sceneLimitProblem('<a'.repeat(100_000))).toBeNull()
    expect(sceneLimitProblem('<a "'.repeat(50_000))).toBeNull()
    expect(sceneLimitProblem('<!--'.repeat(100_000))).toBeNull()
    expect(performance.now() - started).toBeLessThan(2_000)
    const deep = '<g>'.repeat(SCENE_MAX_TAG_DEPTH + 1)
    expect(sceneLimitProblem(svg(`<!--${deep}-->`))).toBeNull()
    expect(sceneLimitProblem(svg(`<!-- a --><!--${deep}`))).toMatch(/nests its tags/)
  })

  it('finds the first Svg past them in a tree', () => {
    const fine = { type: 'Svg', props: { source: svg('<g/>'), alt: '' } }
    const heavy = { type: 'Svg', props: { source: svg('<feFlood/>'.repeat(600)), alt: '' } }
    expect(sceneTreeProblem({ type: 'Box', children: [fine] })).toBeNull()
    expect(sceneTreeProblem({ type: 'Box', children: [fine, { type: 'Box', children: [heavy] }] })).toMatch(/filter tags/)
  })

  it('a Backdrop hook drawing a blurred Box is refused', async () => {
    const { runtime, reports } = world({
      tide: `${sets("{ backdrop: { scene: 'lagoon' } }")}
        on('ui.render', { component: 'Backdrop' }, ($, e) => {
          const { Box } = $.ui.resolve(e)
          return h(Box, { position: 'absolute', blur: 1, backgroundColor: '#fff' })
        })`,
    })
    await runtime.ready
    const drawn = await runtime.render({
      component: 'Backdrop',
      requestId: 'backdrop',
      props: { scene: 'lagoon', plugin: 'tide', glass: { blur: 16, opacity: 0.6 } },
    })
    expect(drawn).toEqual({ kind: 'engine' })
    expect(reports.some(line => line.includes('a Backdrop takes no blur'))).toBe(true)
  })

  it("a Backdrop hook's scene past them is refused, and nothing is drawn of it", async () => {
    const { runtime, reports } = world({
      tide: `${sets("{ backdrop: { scene: 'lagoon' } }")}
        on('ui.render', { component: 'Backdrop' }, ($, e) => {
          const { Svg } = $.ui.resolve(e)
          return h(Svg, { source: '<svg xmlns="http://www.w3.org/2000/svg">' + '<feFlood/>'.repeat(600) + '</svg>', alt: 'a storm' })
        })`,
    })
    await runtime.ready
    const drawn = await runtime.render({
      component: 'Backdrop',
      requestId: 'backdrop',
      props: { scene: 'lagoon', plugin: 'tide', glass: { blur: 16, opacity: 0.6 } },
    })
    expect(drawn).toEqual({ kind: 'engine' })
    expect(reports.some(line => /^tide: ui\.render \(Backdrop\) refused: the scene holds 600 filter tags, past 512/.test(line))).toBe(true)
  })
})

const UNDERLAY_PROPS = { columns: 80, rows: 24, isWorking: false, view: {} }
const layer = (color: string) => `on('ui.render', { component: 'Underlay' }, ($, e) => {
  const { Box, Text } = $.ui.resolve(e)
  return Box({ height: 2, backgroundColor: '${color}', children: [Text({ children: [e.plugin + ' ' + e.props.columns + 'x' + e.props.rows] })] })
})`
const underlay = (runtime: ModRuntime) => runtime.render({ component: 'Underlay', requestId: 'underlay', props: UNDERLAY_PROPS as never })

describe('the underlay, pure', () => {
  it('both sites are drawn sites, and the list is heard by the hooks naming it or a bare *', () => {
    expect(RENDER_SITES).toContain('Underlay')
    expect(RENDER_SITES).toContain('UnderlayList')
    expect([...MODS_RENDER_SITES]).toEqual([...RENDER_SITES])
    expect(renderMatcherSite({ component: 'Underlay' })).toEqual({ component: 'Underlay' })
    expect(hearsUnderlayList({ pattern: 'ui.render', matcher: { component: 'UnderlayList' } })).toBe(true)
    expect(hearsUnderlayList({ pattern: '*' })).toBe(true)
    expect(hearsUnderlayList({ pattern: 'ui.render' })).toBe(false)
    expect(hearsUnderlayList({ pattern: 'ui.render', matcher: { component: 'Underlay' } })).toBe(false)
    expect(hooksUnderlay({ component: 'Underlay' })).toBe(true)
    expect(hooksUnderlay(undefined)).toBe(true)
    expect(hooksUnderlay({ component: 'Pane' })).toBe(false)
  })

  it('a layer holds Box and Text alone, with no hover and no handler', () => {
    expect(underlayTreeProblem({ type: 'Box', props: { height: 2 }, children: [{ type: 'Text', children: ['rain'] }] })).toBeNull()
    expect(underlayTreeProblem({ type: 'Box', children: [{ type: 'Svg', props: { source: '<svg/>', alt: '' } }] })).toMatch(/Box and Text alone, not Svg/)
    expect(underlayTreeProblem({ type: 'Box', children: [{ type: 'Button', props: { key: 'k' }, press: { plugin: 'p', handle: 1 } }] })).toMatch(/not Button/)
    expect(underlayTreeProblem({ type: 'Box', props: { hover: { backgroundColor: '#fff' } } })).toMatch(/takes no hover/)
    expect(underlayTreeProblem({ type: 'Text', props: { hover: { bold: true } }, children: ['x'] })).toMatch(/takes no hover/)
  })

  it('an order names plugins it was handed, each once at most; props are a box in cells', () => {
    expect(underlayOrderProblem(['a', 'b'], { plugins: ['b', 'a'] })).toBeNull()
    expect(underlayOrderProblem(['a', 'b'], { plugins: [] })).toBeNull()
    expect(underlayOrderProblem(['a', 'b'], { plugins: ['c'] })).toMatch(/not one it was handed/)
    expect(underlayOrderProblem(['a', 'b'], { plugins: ['a', 'a'] })).toMatch(/named twice/)
    expect(underlayOrderProblem(['a', 'b'], { plugins: ['a'], extra: 1 })).toMatch(/only plugins may change/)
    expect(underlayOrderProblem(['a'], undefined)).toMatch(/not an object/)
    expect(underlayPropsOf(UNDERLAY_PROPS)).toEqual(UNDERLAY_PROPS)
    expect(underlayPropsOf({ ...UNDERLAY_PROPS, view: { agentId: 'a1' }, extra: 1 })).toEqual({ ...UNDERLAY_PROPS, view: { agentId: 'a1' } })
    expect(underlayPropsOf({ ...UNDERLAY_PROPS, columns: 0 })).toBeUndefined()
    expect(underlayPropsOf({ title: 'a pane' })).toBeUndefined()
  })
})

describe('the underlay through the runtime', () => {
  it("draws each hooking plugin's layer, asked once for each with its own name, as one section each", async () => {
    const { runtime, reports } = world({ rain: layer('#203040'), snow: layer('#f0f0f0') })
    await runtime.ready
    const drawn = await underlay(runtime)
    expect(drawn.kind).toBe('tree')
    if (drawn.kind !== 'tree') return
    expect(drawn.sections?.map(section => section.plugin).sort()).toEqual(['rain', 'snow'])
    for (const section of drawn.sections ?? []) expect(texts(section.tree)).toEqual([`${section.plugin} 80x24`])
    expect([...(drawn.plugins ?? [])].sort()).toEqual(['rain', 'snow'])
    expect(drawn.tree).toMatchObject({ type: 'Box', children: drawn.sections!.map(section => section.tree) })
    expect(reports).toEqual([])
    expect(runtime.renderSites()).toContainEqual({ plugin: 'rain', component: 'Underlay' })
  })

  it("a layer holding anything but Box and Text, or a hover, is refused with its reason, and the rest is drawn", async () => {
    const { runtime, reports } = world({
      rain: layer('#203040'),
      pushy: `on('ui.render', { component: 'Underlay' }, ($, e) => {
        const { Box, Button } = $.ui.resolve(e)
        return Box({ children: [Button({ key: 'k', label: 'Press', onPress: () => {} })] })
      })`,
      glow: `on('ui.render', { component: 'Underlay' }, ($, e) => {
        const { Box } = $.ui.resolve(e)
        return Box({ height: 1, hover: { backgroundColor: '#ffffff' } })
      })`,
    })
    await runtime.ready
    const drawn = await underlay(runtime)
    expect(drawn.kind).toBe('tree')
    if (drawn.kind !== 'tree') return
    expect(drawn.sections?.map(section => section.plugin)).toEqual(['rain'])
    expect(reports).toContain('pushy: ui.render (Underlay) refused: an underlay holds Box and Text alone, not Button; the underlay was drawn without it')
    expect(reports).toContain('glow: ui.render (Underlay) refused: an underlay takes no input, so its Box takes no hover; the underlay was drawn without it')
  })

  it('UnderlayList orders the layers and hides one; an order naming a stranger leaves them as they settled', async () => {
    const two = { rain: layer('#203040'), snow: layer('#f0f0f0') }
    const ordered = world({
      ...two,
      order: `on('ui.render', { component: 'UnderlayList' }, ($, e, next) => next({ ...e, props: { plugins: [...e.props.plugins].sort().reverse() } }))`,
    })
    await ordered.runtime.ready
    const first = await underlay(ordered.runtime)
    expect(first.kind === 'tree' && first.sections?.map(section => section.plugin)).toEqual(['snow', 'rain'])
    expect(first.kind === 'tree' && texts(first.tree)).toEqual(['snow 80x24', 'rain 80x24'])
    expect(ordered.reports).toEqual([])

    const hidden = world({
      ...two,
      hide: `on('ui.render', { component: 'UnderlayList' }, ($, e, next) => next({ ...e, props: { plugins: e.props.plugins.filter(name => name !== 'rain') } }))`,
    })
    await hidden.runtime.ready
    const second = await underlay(hidden.runtime)
    expect(second.kind === 'tree' && second.sections?.map(section => section.plugin)).toEqual(['snow'])

    const strange = world({
      ...two,
      bad: `on('ui.render', { component: 'UnderlayList' }, ($, e, next) => next({ ...e, props: { plugins: ['hail'] } }))`,
    })
    await strange.runtime.ready
    const third = await underlay(strange.runtime)
    expect(third.kind === 'tree' && third.sections?.map(section => section.plugin).sort()).toEqual(['rain', 'snow'])
    expect(strange.reports.some(line => line.includes('ui.render (UnderlayList) refused') && line.includes('not one it was handed'))).toBe(true)
  })

  it('a list hook answering no layer empties the underlay; one answering a tree of its own is passed over', async () => {
    const closed = world({
      rain: layer('#203040'),
      shut: `on('ui.render', { component: 'UnderlayList' }, () => ({ type: 'engine', ref: 0 }))`,
    })
    await closed.runtime.ready
    expect(await underlay(closed.runtime)).toEqual({ kind: 'engine' })

    const own = world({
      rain: layer('#203040'),
      painter: `on('ui.render', { component: 'UnderlayList' }, ($, e) => {
        const { Text } = $.ui.resolve(e)
        return Text({ children: ['mine'] })
      })`,
    })
    await own.runtime.ready
    const drawn = await underlay(own.runtime)
    expect(drawn.kind === 'tree' && drawn.sections?.map(section => section.plugin)).toEqual(['rain'])
    expect(drawn.kind === 'tree' && texts(drawn.tree)).toEqual(['rain 80x24'])
  })

  it("a client gone lets go of its underlay's $.state reads: a later write marks nothing stale", async () => {
    const { runtime, stale } = world(
      {
        tally: `const tally = { plugin: 'tally', key: 'n' }
          on('turn.start', async ($, e, next) => {
            const { value = 0 } = await $.state.get(tally)
            await $.state.set(tally, value + 1)
            return next(e)
          })
          on('ui.render', { component: 'Underlay' }, async ($, e) => {
            const { Box, Text } = $.ui.resolve(e)
            const { value = 0 } = await $.state.get(tally)
            return Box({ children: [Text({ children: ['n ' + value] })] })
          })`,
      },
      true,
    )
    await runtime.ready
    const underlayStale = () => stale().filter(e => JSON.stringify(e) === JSON.stringify({ component: 'Underlay', requestId: 'underlay' }))
    const ask = () => runtime.render({ component: 'Underlay', requestId: 'underlay', props: UNDERLAY_PROPS as never, client: 'c1' } as never)
    expect((await ask()).kind).toBe('tree')
    await runtime.turnStart({ text: 'go', turnId: 't1' })
    expect(underlayStale()).toHaveLength(1)
    expect((await ask()).kind).toBe('tree')
    runtime.clientGone('c1')
    await runtime.turnStart({ text: 'go', turnId: 't2' })
    expect(underlayStale()).toHaveLength(1)
  })

  it('is not drawn for props that are no underlay\'s, for the list asked by itself, or with no layer', async () => {
    const { runtime } = world({ rain: layer('#203040') })
    await runtime.ready
    expect(await runtime.render({ component: 'Underlay', requestId: 'underlay', props: { title: 'x' } as never })).toEqual({ kind: 'engine' })
    expect(await runtime.render({ component: 'Underlay', requestId: 'other', props: UNDERLAY_PROPS as never })).toEqual({ kind: 'engine' })
    expect(await runtime.render({ component: 'UnderlayList', requestId: 'underlay', props: { plugins: ['rain'] } as never })).toEqual({ kind: 'engine' })
    const passing = world({ quiet: `on('ui.render', { component: 'Underlay' }, ($, e, next) => next(e))` })
    await passing.runtime.ready
    expect(await underlay(passing.runtime)).toEqual({ kind: 'engine' })
  })
})
