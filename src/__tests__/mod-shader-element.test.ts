/**
 * A theme's `Shader` (F-25): the shader language compiled to its checked
 * form or refused with its line; the element drawn in a `Backdrop` alone,
 * playing a file of its own plugin's, its values those the file declares,
 * and another plugin's hook changing only the values of a Shader it was
 * handed. Through a runtime that compiles the plugins for real.
 */
import { afterEach, describe, expect, it } from 'vitest'
import ts from 'typescript'
import { MOD_API_SPECIFIER, builtModuleOf, compileModModule } from '../mods/modCompiler'
import { ModRuntime, type ModModuleRef, type ModWorkerHandle } from '../mods/ModRuntime'
import { installModWorkerHost } from '../mods/ModWorkerHost'
import { DESKTOP_ELEMENTS, shaderStampProblem, stampRenderRoot } from '../mods/modRender'
import { shaderPlacementProblem, validateRenderTree } from '../mods/modRenderValidate'
import { SHADER_LANGUAGE_SUFFIX, SHADER_MAX_VALUES, isShaderProgramForm, quantizeShaderValue } from '../mods/shader/shaderForm'
import { compileShaderFile } from '../mods/shader/shaderProgram'
import { ShaderCompileError } from '../mods/shader/shaderValues'

const LANGUAGE = `${MOD_API_SPECIFIER}${SHADER_LANGUAGE_SUFFIX}`
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#123"/></svg>'

const SKY = `import { picture, shader, sin, time, vec3, vec4, values } from '${LANGUAGE}'
const v = values({ x: [0, 1], clicks: [0, 9] })
const sky = picture(p => {
  const glow = 0.2 + 0.1 * sin(time + p.uv.x * 6) + v.x * 0.1
  return vec4(vec3(0.3, 0.5, 1) * glow, glow)
})
export default shader({ fps: 30, passes: [sky] })
`

function compile(source: string) {
  return compileShaderFile(ts, source, '/p/sky.ts', LANGUAGE)
}

function refusalOf(source: string): ShaderCompileError {
  try {
    compile(source)
  } catch (error) {
    if (error instanceof ShaderCompileError) return error
    throw error
  }
  throw new Error('the file was not refused')
}

const body = (code: string) => `import { buffer, first, picture, shader, turn, vec4, values, shapes, table } from '${LANGUAGE}'
${code}
`

describe('the shader language', () => {
  it('compiles a file to its checked form', () => {
    const form = compile(SKY)
    expect(isShaderProgramForm(form)).toBe(true)
    expect(form.values).toEqual([
      { name: 'x', low: 0, high: 1 },
      { name: 'clicks', low: 0, high: 9 },
    ])
    expect(form.passes).toEqual([{ kind: 'picture' }])
    expect(form.moves).toBe(true)
    expect(form.readsScene).toBe(false)
    expect(form.picture).toContain('#version 300 es')
    expect(form.picture).toContain('u_values[0]')
  })

  it('a picture that reads neither the clock nor the pointers does not move', () => {
    const form = compile(body('export default shader({ passes: [picture(p => vec4(p.uv, 0, 1))] })'))
    expect(form.moves).toBe(false)
  })

  it('reading only first and turn does not move: both repeat the same in every frame', () => {
    const form = compile(body('export default shader({ passes: [picture(p => vec4(turn, first ? 1 : 0, 0, 1))] })'))
    expect(form.moves).toBe(false)
  })

  it('two buffers feeding each other move; a still chain into the picture does not', () => {
    const cyclic = compile(body(`const a = buffer({}, p => b.sample(p.uv))
const b = buffer({}, p => a.sample(p.uv))
export default shader({ passes: [a, b, picture(p => a.sample(p.uv))] })`))
    expect(cyclic.moves).toBe(true)
    const still = compile(body(`const a = buffer({}, p => vec4(1))
export default shader({ passes: [a, picture(p => a.sample(p.uv))] })`))
    expect(still.moves).toBe(false)
  })

  it.each([
    ['a while loop', 'while (true) {}\nexport default shader({ passes: [] })', 2, /while and do loops are refused/],
    ['a string value', 'const s = "x"', 2, /strings are not values/],
    ['another import', `import { readFile } from 'node:fs'`, 2, /imports "[^"]+" alone/],
    ['shapes', 'const s = shapes({ count: 3, cover: 1 }, () => ({ at: 0 }), () => vec4(1))', 2, /shapes\(…\) is not played/],
    ['table', 'const t = table([1, 2])', 2, /table\(…\) is not played/],
    ['a loop past 64 turns', 'const a = picture(p => { let c = 0; for (let i = 0; i < 65; i++) c += 1; return vec4(c) })\nexport default shader({ passes: [a] })', 2, /more than 64 turns/],
    ['recursion', 'function f(x: number): number { return f(x) }\nconst a = picture(p => vec4(f(1)))\nexport default shader({ passes: [a] })', 2, /recursion is refused/],
    ['a top-level write', 'let k = 1\nconst a = picture(p => { k = 2; return vec4(k) })\nexport default shader({ passes: [a] })', 3, /top level, which is never written/],
    ['two pictures', 'const a = picture(p => vec4(1))\nconst b = picture(p => vec4(0))\nexport default shader({ passes: [a, b] })', null, /two pictures/],
    ['no default export', 'const a = picture(p => vec4(1))', 1, /no default export/],
  ])('refuses %s, naming the line', (_name, code, line, message) => {
    const error = refusalOf(body(code))
    expect(error.message).toMatch(message)
    if (line !== null) expect(error.line).toBe(line)
  })

  it(`refuses more than ${SHADER_MAX_VALUES} values`, () => {
    const names = Array.from({ length: SHADER_MAX_VALUES + 1 }, (_, i) => `v${i}: [0, 1]`).join(', ')
    expect(refusalOf(body(`const v = values({ ${names} })`)).message).toMatch(/9 values; 8 at most/)
  })

  it('refuses loops nested past the budget of turns a pixel', () => {
    const nested = body(`const p = picture(px => {
  let s = 0
  for (let i = 0; i < 64; i++) { for (let j = 0; j < 64; j++) { for (let k = 0; k < 2; k++) { s += 1 } } }
  return vec4(s * 0)
})
export default shader({ passes: [p] })`)
    expect(refusalOf(nested).message).toMatch(/8192 turns a pixel; 4096 at most/)
  })

  it('rounds a value to 10 bits of its range, held inside it', () => {
    const range = { name: 'x', low: 0, high: 1 }
    expect(quantizeShaderValue(2, range)).toBe(1)
    expect(quantizeShaderValue(-1, range)).toBe(0)
    expect(quantizeShaderValue(0.5, range)).toBeCloseTo(Math.round(0.5 * 1023) / 1023, 6)
  })
})

describe('the Shader element', () => {
  const shaderNode = (extra: Record<string, unknown> = {}) => ({
    type: 'Shader',
    props: { module: './sky.ts', values: { x: 0.5 } },
    children: [{ type: 'Svg', props: { source: SVG, alt: 'a sky' } }],
    ...extra,
  })

  it('is in the desktop table and validates its props and its one Svg', () => {
    expect(DESKTOP_ELEMENTS).toContain('Shader')
    expect(validateRenderTree(shaderNode()).ok).toBe(true)
    expect(validateRenderTree({ ...shaderNode(), children: [] })).toEqual({ ok: false, reason: 'Shader holds one Svg, the scene it plays over' })
    expect(validateRenderTree({ ...shaderNode(), props: { module: './sky.ts', values: { x: Number.NaN } } })).toEqual({
      ok: false,
      reason: "Shader's value x is not a finite number",
    })
    expect(validateRenderTree({ ...shaderNode(), props: { module: '' } })).toEqual({ ok: false, reason: 'Shader has no module' })
  })

  it('stands in a Backdrop alone, once, at the root or in a Box', () => {
    expect(shaderPlacementProblem(shaderNode(), false)).toBe('a Shader draws in a Backdrop alone')
    expect(shaderPlacementProblem(shaderNode(), true)).toBeNull()
    expect(shaderPlacementProblem({ type: 'Box', children: [shaderNode()] }, true)).toBeNull()
    expect(shaderPlacementProblem({ type: 'Box', children: [shaderNode(), shaderNode()] }, true)).toBe('a Backdrop draws one Shader at most')
  })

  it("is stamped with the plugin whose hook drew it; another's stamp must have been handed", () => {
    expect(stampRenderRoot(shaderNode(), 'tide', new Map())).toMatchObject({ shader: { plugin: 'tide' } })
    const handed = shaderNode({ shader: { plugin: 'tide' } })
    const kept = { ...handed, props: { module: './sky.ts', values: { x: 1 } } }
    expect(shaderStampProblem(kept, 'reef', [handed])).toBeNull()
    expect(shaderStampProblem({ ...handed, props: { module: './mine.ts' } }, 'reef', [handed])).toMatch(/keeps its module/)
    expect(shaderStampProblem(handed, 'reef', [])).toMatch(/keeps its module/)
  })
})

// ── through a runtime ──

const open: MessagePort[] = []
const runtimes: ModRuntime[] = []
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.dispose()
  for (const port of open.splice(0)) port.close()
})

const rootOf = (plugin: string) => `/dev-mods/s1/${plugin}`

function world(plugins: Record<string, Record<string, string>>) {
  const files: Record<string, string> = {}
  for (const [plugin, own] of Object.entries(plugins)) {
    for (const [path, text] of Object.entries(own)) files[`${rootOf(plugin)}/${path}`] = text
  }
  const reports: string[] = []
  const refs: ModModuleRef[] = Object.keys(plugins).map(plugin => ({
    plugin,
    path: `${rootOf(plugin)}/hooks/register.tsx`,
    root: rootOf(plugin),
    provenance: `${plugin}@dev`,
    devFolder: true,
  }))
  const readFile = async (path: string) => {
    const text = files[path]
    if (text === undefined) throw new Error(`ENOENT ${path}`)
    return text
  }
  const runtime = new ModRuntime({
    modules: refs,
    readModule: readFile,
    compile: (module, source) =>
      compileModModule({ entry: module.path, entrySource: source, root: module.root ?? '/', fs: { readFile } }).then(builtModuleOf),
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
    session: { id: () => 's1', cwd: () => '/work' },
    report: line => reports.push(line),
  })
  runtimes.push(runtime)
  return { runtime, reports }
}

const SETS_SCENE = `on('session.start', async ($, e, next) => { await $.theme.set({ backdrop: { scene: 'sky' } }); return next(e) })`
const drawsShader = (module: string, values = '{ x: 0.5 }') => `export function register(on) {
  ${SETS_SCENE}
  on('ui.render', { component: 'Backdrop' }, ($, e) => {
    const { Shader, Svg } = $.ui.resolve(e)
    return <Shader module="${module}" values={${values}}><Svg source={${JSON.stringify(SVG)}} alt="a sky" /></Shader>
  })
}
`
const BACKDROP = { component: 'Backdrop' as const, requestId: 'backdrop', props: { scene: 'sky', plugin: 'tide', glass: false as const } }

describe('a Shader through the runtime', () => {
  it("plays its own plugin's file: the Backdrop's outcome carries the compiled form", async () => {
    const { runtime, reports } = world({ tide: { 'hooks/register.tsx': drawsShader('../shaders/sky.ts'), 'shaders/sky.ts': SKY } })
    await runtime.ready
    const drawn = await runtime.render(BACKDROP)
    expect(drawn).toMatchObject({ kind: 'tree', tree: { type: 'Shader', shader: { plugin: 'tide' }, props: { module: '../shaders/sky.ts' } } })
    expect(drawn.kind === 'tree' && isShaderProgramForm(drawn.shaderProgram)).toBe(true)
    expect(reports.filter(line => line.includes('Shader'))).toEqual([])
  })

  it('a file outside the plugin, or none, leaves the Svg: the mod loads and says why', async () => {
    const { runtime, reports } = world({
      tide: { 'hooks/register.tsx': drawsShader('../../reef/shaders/sky.ts') },
      reef: { 'hooks/register.tsx': 'export function register(on) {}', 'shaders/sky.ts': SKY },
    })
    await runtime.ready
    const drawn = await runtime.render(BACKDROP)
    expect(drawn).toMatchObject({ kind: 'tree', tree: { type: 'Shader' } })
    expect(drawn.kind === 'tree' && drawn.shaderProgram).toBeFalsy()
    expect(reports.some(line => /^tide: Shader \.\.\/\.\.\/reef\/shaders\/sky\.ts plays nothing, its Svg shows — .*names no file of the plugin/.test(line))).toBe(true)

    const missing = world({ tide: { 'hooks/register.tsx': drawsShader('./gone.ts') } })
    await missing.runtime.ready
    const left = await missing.runtime.render(BACKDROP)
    expect(left.kind === 'tree' && left.shaderProgram).toBeFalsy()
    expect(missing.reports.some(line => /^tide: Shader \.\/gone\.ts plays nothing, its Svg shows — .*could not be read/.test(line))).toBe(true)
  })

  it('a file the compiler refuses leaves the Svg, naming its line', async () => {
    const { runtime, reports } = world({
      tide: { 'hooks/register.tsx': drawsShader('./sky.ts'), 'hooks/sky.ts': `import { picture } from '${LANGUAGE}'\nwhile (true) {}\n` },
    })
    await runtime.ready
    const drawn = await runtime.render(BACKDROP)
    expect(drawn.kind === 'tree' && drawn.shaderProgram).toBeFalsy()
    expect(reports.some(line => line.includes('hooks/sky.ts:2: while and do loops are refused'))).toBe(true)
  })

  it('a refused file is reported once, however often the backdrop is drawn', async () => {
    const { runtime, reports } = world({
      tide: { 'hooks/register.tsx': drawsShader('./sky.ts'), 'hooks/sky.ts': `import { picture } from '${LANGUAGE}'\nwhile (true) {}\n` },
    })
    await runtime.ready
    await runtime.render(BACKDROP)
    await runtime.render(BACKDROP)
    expect(reports.filter(line => line.includes('plays nothing, its Svg shows'))).toHaveLength(1)
  })

  it('a Shader outside a Backdrop is refused, and the engine draws its own', async () => {
    const { runtime, reports } = world({
      tide: {
        'hooks/register.tsx': `export function register(on) {
          on('ui.render', { component: 'UserMessage' }, ($, e) => {
            const { Shader, Svg } = $.ui.resolve(e)
            return <Shader module="./sky.ts"><Svg source={${JSON.stringify(SVG)}} alt="a sky" /></Shader>
          })
        }`,
        'hooks/sky.ts': SKY,
      },
    })
    await runtime.ready
    const drawn = await runtime.render({
      component: 'UserMessage',
      requestId: 'm1',
      props: { text: 'hello', origin: { kind: 'unclassified' }, isExpanded: false },
    })
    expect(drawn.kind).toBe('engine')
    expect(reports.some(line => line.startsWith('tide: ui.render (UserMessage) refused: a Shader draws in a Backdrop alone'))).toBe(true)
  })

  it('a value the file does not declare is refused', async () => {
    const { runtime, reports } = world({ tide: { 'hooks/register.tsx': drawsShader('./sky.ts', '{ x: 0.5, depth: 2 }'), 'hooks/sky.ts': SKY } })
    await runtime.ready
    expect(await runtime.render(BACKDROP)).toEqual({ kind: 'engine' })
    expect(reports.some(line => line.includes("refused: Shader's value depth is not one ./sky.ts declares"))).toBe(true)
  })

  it("another plugin's hook may change the values of the Shader it is handed, not its module", async () => {
    // reef, listed first, runs first; it hears tide's scene through its matcher's '*'.
    const wraps = (change: string) => `export function register(on) {
      on('ui.render', { component: 'Backdrop', plugin: '*' }, async ($, e, next) => {
        const drawn = await next(e)
        return { ...drawn, props: { ...drawn.props, ${change} } }
      })
    }`
    const values = world({ reef: { 'hooks/register.tsx': wraps('values: { x: 1 }') }, tide: { 'hooks/register.tsx': drawsShader('./sky.ts'), 'hooks/sky.ts': SKY } })
    await values.runtime.ready
    const kept = await values.runtime.render(BACKDROP)
    expect(kept).toMatchObject({ kind: 'tree', tree: { type: 'Shader', shader: { plugin: 'tide' }, props: { values: { x: 1 } } } })
    expect(kept.kind === 'tree' && isShaderProgramForm(kept.shaderProgram)).toBe(true)

    const module = world({
      reef: { 'hooks/register.tsx': wraps("module: './mine.ts'"), 'hooks/mine.ts': SKY },
      tide: { 'hooks/register.tsx': drawsShader('./sky.ts'), 'hooks/sky.ts': SKY },
    })
    await module.runtime.ready
    const stood = await module.runtime.render(BACKDROP)
    expect(stood).toMatchObject({ kind: 'tree', tree: { type: 'Shader', props: { module: './sky.ts' } } })
    expect(module.reports.some(line => line.includes('keeps its module; a hook changes only its values'))).toBe(true)
  })
})

describe('the compile and its cache', () => {
  it('counts the Shader files among its inputs and lists a missing one', async () => {
    const root = rootOf('tide')
    const files: Record<string, string> = { [`${root}/hooks/register.tsx`]: drawsShader('./sky.ts') + drawsShader('./gone.ts').replace('register', 'other'), [`${root}/hooks/sky.ts`]: SKY }
    const built = await compileModModule({
      entry: `${root}/hooks/register.tsx`,
      root,
      fs: { readFile: async path => files[path] ?? Promise.reject(new Error('ENOENT')) },
    })
    expect(built.files).toContain(`${root}/hooks/sky.ts`)
    expect(built.missing).toContain(`${root}/hooks/gone.ts`)
    expect(built.uses.shaders?.map(entry => [entry.module, entry.program !== undefined])).toEqual([
      ['./sky.ts', true],
      ['./gone.ts', false],
    ])
  })

  it('keeps the Shader file among its inputs after a compile the earlier one could not answer', async () => {
    const root = rootOf('tide')
    const entry = `${root}/hooks/register.tsx`
    const files: Record<string, string> = { [entry]: drawsShader('./sky.ts'), [`${root}/hooks/sky.ts`]: SKY }
    const fs = { readFile: async (path: string) => files[path] ?? Promise.reject(new Error('ENOENT')) }
    const first = await compileModModule({ entry, root, fs })
    files[entry] = `${drawsShader('./sky.ts')}
// edited
`
    const second = await compileModModule({ entry, root, fs, previous: first })
    expect(second.fromCache).toBe(false)
    expect(second.files).toContain(`${root}/hooks/sky.ts`)

    // An edit to the Shader file alone is then compiled again, not answered from before.
    files[`${root}/hooks/sky.ts`] = SKY.replace('0.3, 0.5, 1', '1, 0.5, 0.3')
    const third = await compileModModule({ entry, root, fs, previous: second })
    expect(third.fromCache).toBe(false)
  })
})
