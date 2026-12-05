/**
 * `$.wasm.compile` (F-25): the binary reader, the scan's rows, the admission of
 * the files a module names, the worker's restricted `WebAssembly`, and whole
 * calls through a real `ModRuntime` and worker host.
 */
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import ts from 'typescript'
import { ModRuntime, type ModModuleRef, type ModWorkerHandle } from '../mods/ModRuntime'
import { installModWorkerHost, type HooksModule } from '../mods/ModWorkerHost'
import { declaredUsesOf, scanModuleUses } from '../mods/modScan'
import { MOD_WASM_MAX_BYTES, WasmBinaryError, readWasmBinary } from '../mods/modWasmBinary'
import { ModWasmRefusal, admitWasmSources, type ModWasmFs } from '../mods/modWasm'
import { createWorkerWasm, restrictedWebAssembly, takeWebAssembly } from '../mods/workerWasm'
import { toBase64 } from '../mods/modBytes'
import { compileModModule, verifyCompiledModule } from '../mods/modCompiler'

/** `(func (export "add") (param i32 i32) (result i32))`, importing `env.tick`. */
const ADD = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x0a, 0x02, 0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7f, 0x60, 0x00, 0x00,
  0x02, 0x0c, 0x01, 0x03, 0x65, 0x6e, 0x76, 0x04, 0x74, 0x69, 0x63, 0x6b, 0x00, 0x01,
  0x03, 0x02, 0x01, 0x00,
  0x07, 0x07, 0x01, 0x03, 0x61, 0x64, 0x64, 0x00, 0x01,
  0x0a, 0x09, 0x01, 0x07, 0x00, 0x20, 0x00, 0x20, 0x01, 0x6a, 0x0b,
])
/** `ADD` with `i32.sub` in place of `i32.add`. */
const SUB = ADD.map((b, i) => (i === ADD.length - 2 ? 0x6b : b))
/** A module defining a memory flagged shared. */
const SHARED = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x05, 0x04, 0x01, 0x03, 0x01, 0x01])
/** A module importing a memory flagged shared. */
const SHARED_IMPORT = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x02, 0x0e, 0x01, 0x03, 0x65, 0x6e, 0x76, 0x03, 0x6d, 0x65, 0x6d, 0x02, 0x03, 0x01, 0x01, 0x00,
])

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

describe('the binary reader', () => {
  it('lists imports and exports', () => {
    expect(readWasmBinary(ADD)).toEqual({
      imports: [{ module: 'env', name: 'tick', kind: 'function' }],
      exports: [{ name: 'add', kind: 'function' }],
    })
    expect(new WebAssembly.Module(ADD)).toBeInstanceOf(WebAssembly.Module)
  })

  it('refuses bytes that are no module, a truncated section and a shared memory', () => {
    expect(() => readWasmBinary(new TextEncoder().encode('not wasm'))).toThrow(WasmBinaryError)
    expect(() => readWasmBinary(ADD.slice(0, 30))).toThrow(/runs past/)
    expect(() => readWasmBinary(SHARED)).toThrow(/defines a shared memory/)
    expect(() => readWasmBinary(SHARED_IMPORT)).toThrow(/imports a shared memory/)
    try {
      readWasmBinary(SHARED)
    } catch (error) {
      expect((error as Error).name).toBe('CompileError')
    }
  })
})

describe('the scan', () => {
  it('records a literal, a path built at run time and bytes, each with its file', () => {
    const uses = scanModuleUses(ts, [
      {
        path: '/p/hooks/register.js',
        text: `export function register(on) {
          on('session.start', async ($, e, next) => {
            await $.wasm.compile('./add.wasm')
            await $.wasm.compile(\`./\${e.name}.wasm\`)
            await $.wasm.compile('./' + e.name)
            await $.wasm.compile(new Uint8Array(8))
            return next(e)
          })
        }`,
      },
    ])
    expect(uses.calls).toContain('wasm.compile')
    expect(uses.wasm).toEqual([
      { file: '/p/hooks/register.js', path: './add.wasm' },
      { file: '/p/hooks/register.js', computed: true },
      { file: '/p/hooks/register.js', computed: true },
      { file: '/p/hooks/register.js' },
    ])
  })

  it('keeps its rows out of what plugin.register reports as declared', () => {
    const uses = scanModuleUses(ts, [{ path: '/p/hooks/register.js', text: "export function register(on) { on('prompt.submit', async ($, e, next) => { await $.wasm.compile('./a.wasm'); return next(e) }) }" }])
    expect(uses.wasm).toHaveLength(1)
    expect(declaredUsesOf(uses)).not.toHaveProperty('wasm')
    expect(declaredUsesOf({ ...uses, wasm: undefined })).toEqual({ ...uses, wasm: undefined })
  })

  it('lets only a module that calls $.wasm.compile name WebAssembly', () => {
    const where = (line: number) => ({ line })
    const source = 'export function register(on) { on("x", () => WebAssembly.instantiate) }\n'
    expect(() => verifyCompiledModule(ts, source, where)).toThrow(/WebAssembly is not available/)
    expect(() => verifyCompiledModule(ts, source, where, { compilesWasm: true })).not.toThrow()
  })

  it('a compiled module that does not call it is refused for naming WebAssembly', async () => {
    const files: Record<string, string> = {
      '/p/hooks/register.js': 'export function register(on) { on("session.start", ($, e, next) => { WebAssembly.validate(new Uint8Array(0)); return next(e) }) }',
    }
    const fs = { readFile: async (path: string) => files[path] ?? Promise.reject(new Error('ENOENT')) }
    await expect(compileModModule({ entry: '/p/hooks/register.js', root: '/p', fs, loadTypeScript: async () => ts })).rejects.toThrow(
      /WebAssembly is not available/,
    )
    files['/p/hooks/register.js'] = files['/p/hooks/register.js']!.replace('WebAssembly.validate', 'await $.wasm.compile("./a.wasm"); WebAssembly.validate').replace('($, e, next) =>', 'async ($, e, next) =>')
    await expect(compileModModule({ entry: '/p/hooks/register.js', root: '/p', fs, loadTypeScript: async () => ts })).resolves.toBeTruthy()
  })
})

/** A disk of files and links: `realpath` follows a link to its target. */
function wasmDisk(files: Record<string, Uint8Array>, links: Record<string, string> = {}, sizes: Record<string, number> = {}) {
  const reads: string[] = []
  const fs: ModWasmFs = {
    stat: async path => {
      const real = links[path] ?? path
      if (!(real in files)) throw new Error(`ENOENT: ${path}`)
      return { size: sizes[real] ?? files[real]!.length }
    },
    readFileBytes: async path => {
      reads.push(path)
      const real = links[path] ?? path
      if (!(real in files)) throw new Error(`ENOENT: ${path}`)
      return files[real]!.slice()
    },
    realpath: async path => links[path] ?? path,
  }
  return { fs, reads, files }
}

describe('admission', () => {
  const module = '/plugins/calc/hooks/register.js'
  const root = '/plugins/calc'

  it('lists each file with its size, SHA-256, imports and exports, and bytes as a row without a file', async () => {
    const { fs } = wasmDisk({ '/plugins/calc/hooks/add.wasm': ADD, '/plugins/calc/lib/add.wasm': ADD })
    const table = await admitWasmSources({
      module,
      root,
      fs,
      uses: [
        { file: module, path: './add.wasm' },
        { file: module, path: './add.wasm' },
        { file: '/plugins/calc/lib/util.js', path: '../hooks/add.wasm' },
        { file: module },
      ],
    })
    expect(table.rows).toEqual([
      {
        module: 'hooks/register.js',
        file: {
          path: 'hooks/add.wasm',
          size: ADD.length,
          sha256: sha256(ADD),
          imports: [{ module: 'env', name: 'tick', kind: 'function' }],
          exports: [{ name: 'add', kind: 'function' }],
        },
      },
      { module: 'hooks/register.js', file: null },
    ])
    expect(table.byLiteral.get('./add.wasm')?.absolute).toBe('/plugins/calc/hooks/add.wasm')
    expect(table.byLiteral.get('../hooks/add.wasm')?.path).toBe('hooks/add.wasm')
  })

  const refusal = async (uses: Parameters<typeof admitWasmSources>[0]['uses'], disk = wasmDisk({ '/plugins/calc/hooks/add.wasm': ADD })) => {
    const error = await admitWasmSources({ module, root, fs: disk.fs, uses }).then(
      () => null,
      (e: unknown) => e,
    )
    expect(error).toBeInstanceOf(ModWasmRefusal)
    return (error as Error).message
  }

  it('refuses a path outside the plugin, as spelled or through a link, and reads nothing there', async () => {
    const disk = wasmDisk({ '/plugins/other/x.wasm': ADD, '/plugins/calc/hooks/add.wasm': ADD }, { '/plugins/calc/hooks/escape.wasm': '/plugins/other/x.wasm' })
    expect(await refusal([{ file: module, path: '../../other/x.wasm' }], disk)).toMatch(/outside the plugin's folder/)
    expect(await refusal([{ file: module, path: './escape.wasm' }], disk)).toMatch(/leads outside the plugin's folder/)
    expect(disk.reads).toEqual([])
  })

  it('refuses an oversized file before reading it', async () => {
    const disk = wasmDisk({ '/plugins/calc/hooks/big.wasm': ADD }, {}, { '/plugins/calc/hooks/big.wasm': MOD_WASM_MAX_BYTES + 1 })
    expect(await refusal([{ file: module, path: './big.wasm' }], disk)).toMatch(/over the 64\.0 MiB limit/)
    expect(disk.reads).toEqual([])
  })

  it('refuses a path built at run time, an absolute path, one not .wasm, a shared memory and an ambiguous literal', async () => {
    expect(await refusal([{ file: module, computed: true }])).toMatch(/built at run time/)
    expect(await refusal([{ file: module, path: '/plugins/calc/hooks/add.wasm' }])).toMatch(/not a path relative/)
    expect(await refusal([{ file: module, path: './add.js' }])).toMatch(/does not name a \.wasm file/)
    expect(await refusal([{ file: module, path: './s.wasm' }], wasmDisk({ '/plugins/calc/hooks/s.wasm': SHARED }))).toMatch(/shared memory/)
    const two = wasmDisk({ '/plugins/calc/hooks/add.wasm': ADD, '/plugins/calc/lib/add.wasm': ADD })
    expect(
      await refusal(
        [
          { file: module, path: './add.wasm' },
          { file: '/plugins/calc/lib/util.js', path: './add.wasm' },
        ],
        two,
      ),
    ).toMatch(/names lib\/add\.wasm here and hooks\/add\.wasm elsewhere/)
  })
})

describe('the worker’s WebAssembly', () => {
  it('takeWebAssembly leaves the global undefined', () => {
    const scope: { WebAssembly?: unknown } = { WebAssembly }
    expect(takeWebAssembly(scope)).toBe(WebAssembly)
    expect(scope.WebAssembly).toBeUndefined()
    expect('WebAssembly' in scope).toBe(false)
  })

  it('a worker not enabled has no WebAssembly and refuses the call', async () => {
    const scope: Record<string, unknown> = {}
    const wasm = createWorkerWasm(WebAssembly, scope)
    expect(scope.WebAssembly).toBeUndefined()
    await expect(wasm.compile(ADD, async () => ({ base64: toBase64(ADD) }))).rejects.toMatchObject({ name: 'NotAllowedError' })
  })

  it('compiles only what the call answers, and the restricted API instantiates it', async () => {
    const scope: Record<string, unknown> = {}
    const wasm = createWorkerWasm(WebAssembly, scope)
    wasm.enable()
    const api = scope.WebAssembly as typeof WebAssembly
    const sent: unknown[] = []
    const module = await wasm.compile(ADD.buffer, async args => {
      sent.push(args[0])
      return { base64: toBase64(ADD) }
    })
    expect(sent).toEqual([{ base64: toBase64(ADD) }])
    const instance = await api.instantiate(module, { env: { tick() {} } })
    expect((instance.exports.add as (a: number, b: number) => number)(2, 3)).toBe(5)
    expect(new api.Instance(module, { env: { tick() {} } })).toBeInstanceOf(api.Instance)
    expect(module instanceof api.Module).toBe(true)
    expect(api.Module.exports(module)).toEqual([{ name: 'add', kind: 'function' }])
    expect(Object.isFrozen(api)).toBe(true)
  })

  it('refuses every other way to compile, a shared memory, and oversized bytes', async () => {
    const api = restrictedWebAssembly(WebAssembly)
    expect(() => new api.Module(ADD)).toThrow(/compile through \$\.wasm\.compile/)
    await expect(api.instantiate(ADD as unknown as WebAssembly.Module)).rejects.toThrow(/compile through \$\.wasm\.compile/)
    await expect(api.compile(ADD)).rejects.toThrow(/compile through \$\.wasm\.compile/)
    expect((api as unknown as Record<string, unknown>).compileStreaming).toBeUndefined()
    expect((api as unknown as Record<string, unknown>).instantiateStreaming).toBeUndefined()
    expect(() => new api.Memory({ initial: 1, maximum: 1, shared: true })).toThrow(/nothing a plugin compiles shares memory/)
    expect(new api.Memory({ initial: 1 }).buffer.byteLength).toBe(65536)
    expect(api.validate(ADD)).toBe(true)
    expect(api.validate(SHARED)).toBe(false)
    // The constructors reachable from a module or a memory are the restricted ones.
    const module = new WebAssembly.Module(ADD)
    const Reached = Object.getPrototypeOf(module).constructor as new (bytes: Uint8Array) => unknown
    expect(() => new Reached(ADD)).toThrow(/compile through \$\.wasm\.compile/)
    const MemoryReached = Object.getPrototypeOf(new api.Memory({ initial: 1 })).constructor as new (d: object) => unknown
    expect(() => new MemoryReached({ initial: 1, maximum: 1, shared: true })).toThrow(/nothing a plugin compiles shares memory/)

    const scope: Record<string, unknown> = {}
    const wasm = createWorkerWasm(WebAssembly, scope)
    wasm.enable()
    await expect(wasm.compile(new Uint8Array(MOD_WASM_MAX_BYTES + 1), async () => null)).rejects.toThrow(RangeError)
    await expect(wasm.compile(SHARED, async () => ({ base64: toBase64(SHARED) }))).rejects.toBeInstanceOf(WebAssembly.CompileError)
    await expect(wasm.compile({ base64: toBase64(ADD) }, async () => ({ base64: toBase64(ADD) }))).rejects.toThrow(TypeError)
  })
})

// ── whole calls through a ModRuntime ──

const open: MessagePort[] = []
const runtimes: ModRuntime[] = []
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.dispose()
  for (const port of open.splice(0)) port.close()
})

/** Evaluates a module's text with `WebAssembly` bound to what its worker's
 *  scope carries once the load began: the restricted API, or nothing. */
/** Lets the stat calls a load starts without awaiting them finish. */
const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0))

function scopedLoader(scope: Record<string, unknown>): (source: string) => Promise<HooksModule> {
  return async source => {
    const body = source.replace('export function register', 'function register') + '\nreturn { register }'
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    return new Function('WebAssembly', body)(scope.WebAssembly) as HooksModule
  }
}

function world(modules: Record<string, string>, disk: ReturnType<typeof wasmDisk>, times?: Record<string, number>) {
  const reports: string[] = []
  const workers: Array<{ plugin: string; wasm: boolean }> = []
  const refs: ModModuleRef[] = Object.keys(modules).map(plugin => ({ plugin, path: `/plugins/${plugin}/hooks/register.js` }))
  const runtime = new ModRuntime({
    modules: refs,
    readModule: async path => modules[path.split('/')[2]!]!,
    scan: async (ref, source) => scanModuleUses(ts, [{ path: ref.path, text: source }]),
    wasmFs: disk.fs,
    ...(times ? { statModule: async (path: string) => times[path] ?? 1 } : {}),
    openWorker: async (plugin, options): Promise<ModWorkerHandle> => {
      workers.push({ plugin, wasm: options?.wasm === true })
      const channel = new MessageChannel()
      open.push(channel.port1, channel.port2)
      const scope: Record<string, unknown> = {}
      installModWorkerHost(channel.port2, { wasm: createWorkerWasm(options?.wasm ? WebAssembly : undefined, scope), loadModule: scopedLoader(scope) })
      let settle!: (closed: { reason: 'closed' | 'crashed' }) => void
      const closed = new Promise<{ reason: 'closed' | 'crashed' }>(resolve => {
        settle = resolve
      })
      return { port: channel.port1, closed, close: () => settle({ reason: 'closed' }) }
    },
    session: { id: () => 's', cwd: () => '/work' },
    report: line => reports.push(line),
  })
  runtimes.push(runtime)
  const logged = (plugin: string): unknown[] =>
    reports.filter(line => line.startsWith(`${plugin}: {`)).map(line => JSON.parse(line.slice(plugin.length + 2)))
  return { runtime, reports, workers, logged }
}

const CALC = `
export function register(on) {
  on('prompt.submit', async ($, e, next) => {
    const out = {}
    try {
      const module = await $.wasm.compile('./add.wasm')
      const { exports } = await WebAssembly.instantiate(module, { env: { tick() {} } })
      out.sum = exports.add(20, 22)
    } catch (error) {
      out.error = error.name + ': ' + error.message
    }
    await $.ui.log(JSON.stringify(out))
    return next(e)
  })
}
`

const PLAIN = `
export function register(on) {
  on('prompt.submit', async ($, e, next) => {
    await $.ui.log(JSON.stringify({ hasWasm: typeof WebAssembly !== 'undefined' }))
    return next(e)
  })
}
`

describe('$.wasm.compile through the runtime', () => {
  it('a module that calls it on its own file instantiates the result; one that does not has no WebAssembly', async () => {
    const disk = wasmDisk({ '/plugins/calc/hooks/add.wasm': ADD })
    const { runtime, workers, logged } = world({ calc: CALC, plain: PLAIN }, disk)
    await runtime.ready
    await runtime.promptSubmit('go')
    expect(logged('calc')).toEqual([{ sum: 42 }])
    expect(logged('plain')).toEqual([{ hasWasm: false }])
    expect(workers).toEqual([
      { plugin: 'calc', wasm: true },
      { plugin: 'plain', wasm: false },
    ])
    const state = runtime.status().find(s => s.plugin === 'calc')
    expect(state?.wasm).toEqual([
      {
        module: 'hooks/register.js',
        file: { path: 'hooks/add.wasm', size: ADD.length, sha256: sha256(ADD), imports: [{ module: 'env', name: 'tick', kind: 'function' }], exports: [{ name: 'add', kind: 'function' }] },
      },
    ])
  })

  it('a module naming a file outside its plugin is refused at load', async () => {
    const disk = wasmDisk({ '/plugins/other/add.wasm': ADD })
    const { runtime } = world({ calc: CALC.replace('./add.wasm', '../../other/add.wasm') }, disk)
    await runtime.ready
    const state = runtime.status().find(s => s.plugin === 'calc')
    expect(state?.state).toBe('refused')
    expect(state?.reason).toMatch(/outside the plugin's folder/)
    expect(disk.reads).toEqual([])
  })

  it('an oversized file is refused at load', async () => {
    const disk = wasmDisk({ '/plugins/calc/hooks/add.wasm': ADD }, {}, { '/plugins/calc/hooks/add.wasm': MOD_WASM_MAX_BYTES + 1 })
    const { runtime } = world({ calc: CALC }, disk)
    await runtime.ready
    expect(runtime.status()[0]?.reason).toMatch(/over the 64\.0 MiB limit/)
  })

  it('a file changed since admission does not compile, and a string the scan never saw is refused', async () => {
    const disk = wasmDisk({ '/plugins/calc/hooks/add.wasm': ADD })
    const sneaky = CALC.replace("$.wasm.compile('./add.wasm')", "$.wasm.compile(['./add', 'wasm'].join('.'))")
    const { runtime, logged } = world({ calc: CALC, sneak: sneaky }, disk)
    await runtime.ready
    disk.files['/plugins/calc/hooks/add.wasm'] = SUB
    await runtime.promptSubmit('go')
    expect(logged('calc')).toEqual([{ error: expect.stringMatching(/^NotAllowedError: .*changed since the module was admitted/) }])
    expect(logged('sneak')).toEqual([{ error: expect.stringMatching(/^NotAllowedError: .*not a path this module was admitted with/) }])
  })

  it('saving a .wasm file the module names reloads it, and the new bytes compile', async () => {
    const file = '/plugins/calc/hooks/add.wasm'
    const disk = wasmDisk({ [file]: ADD })
    const times: Record<string, number> = {}
    const { runtime, logged } = world({ calc: CALC }, disk, times)
    await runtime.ready
    await settle()
    disk.files[file] = SUB
    times[file] = 2
    expect((await runtime.afterTurn()).reloaded).toEqual(['/plugins/calc/hooks/register.js'])
    await runtime.promptSubmit('go')
    expect(logged('calc')).toEqual([{ sum: -2 }])
    expect(runtime.status()[0]?.wasm?.[0]?.file?.sha256).toBe(sha256(SUB))
  })

  it('a module refused for its .wasm file loads once the file is fixed', async () => {
    const file = '/plugins/calc/hooks/add.wasm'
    const sizes: Record<string, number> = { [file]: MOD_WASM_MAX_BYTES + 1 }
    const disk = wasmDisk({ [file]: ADD }, {}, sizes)
    const times: Record<string, number> = {}
    const { runtime, logged } = world({ calc: CALC }, disk, times)
    await runtime.ready
    await settle()
    expect(runtime.status()[0]?.state).toBe('refused')
    delete sizes[file]
    times[file] = 2
    expect((await runtime.afterTurn()).reloaded).toEqual(['/plugins/calc/hooks/register.js'])
    await runtime.promptSubmit('go')
    expect(logged('calc')).toEqual([{ sum: 42 }])
  })

  it('a hook on wasm.compile sees the path and the bytes, and its deny refuses the call', async () => {
    const disk = wasmDisk({ '/plugins/calc/hooks/add.wasm': ADD })
    const guard = `
      export function register(on) {
        on('wasm.compile', async ($, e, next) => {
          await $.ui.log(JSON.stringify({ path: e.path, size: e.base64.length }))
          return { deny: 'no wasm today' }
        })
      }
    `
    const { runtime, logged } = world({ guard, calc: CALC }, disk)
    await runtime.ready
    await runtime.promptSubmit('go')
    expect(logged('guard')).toEqual([{ path: 'hooks/add.wasm', size: toBase64(ADD).length }])
    expect(logged('calc')).toEqual([{ error: 'DeniedError: no wasm today' }])
  })
})
